-- Аккаунты и игровые монеты. Обращается сюда только сервер игры секретным ключом
-- (роль service_role): у браузера доступа к таблицам и функциям нет.

create table public.players (
  id uuid primary key default gen_random_uuid(),
  google_sub text not null unique,
  name text not null,
  coins bigint not null default 1000 check (coins >= 0), -- ВРЕМЕННО: стартовая сумма
  bonus_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.sessions (
  token_hash text primary key,
  player_id uuid not null references public.players on delete cascade,
  expires_at timestamptz not null
);
create index sessions_player on public.sessions (player_id);

create table public.games (
  id uuid primary key,
  stake bigint not null check (stake > 0),
  status text not null default 'open' check (status in ('open', 'paid', 'refunded')),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create index games_open on public.games (id) where status = 'open';

create table public.game_players (
  game_id uuid not null references public.games on delete cascade,
  player_id uuid not null references public.players on delete cascade,
  payout bigint check (payout >= 0),
  primary key (game_id, player_id)
);
create index game_players_player on public.game_players (player_id);

alter table public.players enable row level security;
alter table public.sessions enable row level security;
alter table public.games enable row level security;
alter table public.game_players enable row level security;
revoke all on public.players, public.sessions, public.games, public.game_players from public, anon, authenticated;
grant select, insert, update, delete on public.players, public.sessions, public.games, public.game_players to service_role;

create function public.player_json(p public.players) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'coins', p.coins,
    'bonus', p.bonus_at is null or p.bonus_at <= now() - interval '24 hours');
$$;

create function public.sign_in(p_sub text, p_name text, p_token_hash text) returns jsonb
language plpgsql set search_path = '' as $$
declare v public.players;
begin
  insert into public.players (google_sub, name) values (p_sub, p_name)
    on conflict (google_sub) do update set name = excluded.name
    returning * into v;
  delete from public.sessions where player_id = v.id and expires_at < now();
  insert into public.sessions (token_hash, player_id, expires_at) values (p_token_hash, v.id, now() + interval '180 days');
  return public.player_json(v);
end $$;

create function public.session_player(p_token_hash text) returns jsonb
language sql stable set search_path = '' as $$
  select public.player_json(p) from public.sessions s join public.players p on p.id = s.player_id
  where s.token_hash = p_token_hash and s.expires_at > now();
$$;

create function public.sign_out(p_token_hash text) returns void
language sql set search_path = '' as $$
  delete from public.sessions where token_hash = p_token_hash;
$$;

-- ВРЕМЕННО: 200 монет раз в сутки, чтобы проигравший всё мог играть дальше.
create function public.claim_bonus(p_player uuid) returns jsonb
language plpgsql set search_path = '' as $$
declare v public.players;
begin
  update public.players set coins = coins + 200, bonus_at = now()
    where id = p_player and (bonus_at is null or bonus_at <= now() - interval '24 hours');
  select * into v from public.players where id = p_player;
  return public.player_json(v);
end $$;

create function public.balances(p_players uuid[]) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(id, coins), '{}') from public.players where id = any(p_players);
$$;

-- Списывает ставку со всех сразу или ни с кого. Повтор с тем же id ничего не меняет.
create function public.open_game(p_game uuid, p_stake bigint, p_players uuid[]) returns jsonb
language plpgsql set search_path = '' as $$
declare v_count int; v_broke uuid[];
begin
  perform 1 from public.players where id = any(p_players) order by id for update;
  if not exists (select 1 from public.games where id = p_game) then
    select count(*), array_agg(id) filter (where coins < p_stake) into v_count, v_broke
      from public.players where id = any(p_players);
    if v_count < 2 or v_count <> cardinality(p_players) then raise exception 'wrong players'; end if;
    if v_broke is not null then return jsonb_build_object('broke', v_broke); end if;
    insert into public.games (id, stake) values (p_game, p_stake);
    insert into public.game_players (game_id, player_id) select p_game, unnest(p_players);
    update public.players set coins = coins - p_stake where id = any(p_players);
  end if;
  return jsonb_build_object('coins', public.balances(p_players));
end $$;

-- Раздаёт банк ровно один раз. Сумма выплат обязана совпасть с банком.
create function public.settle_game(p_game uuid, p_payouts jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v public.games; v_players uuid[];
begin
  select * into v from public.games where id = p_game for update;
  if not found then return '{}'; end if;
  select array_agg(player_id) into v_players from public.game_players where game_id = p_game;
  if v.status = 'open' then
    if (select count(*) <> cardinality(v_players) or sum(value::bigint) <> v.stake * cardinality(v_players)
          or not bool_and(key::uuid = any(v_players)) from jsonb_each_text(p_payouts)) then
      raise exception 'wrong payouts';
    end if;
    perform 1 from public.players where id = any(v_players) order by id for update;
    update public.game_players g set payout = (p_payouts ->> g.player_id::text)::bigint where g.game_id = p_game;
    update public.players p set coins = p.coins + g.payout from public.game_players g
      where g.game_id = p_game and g.player_id = p.id;
    update public.games set status = 'paid', closed_at = now() where id = p_game;
  end if;
  return public.balances(v_players);
end $$;

-- Возвращает ставки партии, а без аргумента — всех партий, прерванных перезапуском сервера.
create function public.refund_games(p_game uuid default null) returns int
language plpgsql set search_path = '' as $$
declare v_games uuid[];
begin
  select array_agg(id) into v_games from (
    select id from public.games where status = 'open' and (p_game is null or id = p_game) order by id for update) x;
  if v_games is null then return 0; end if;
  perform 1 from public.players where id in (select player_id from public.game_players where game_id = any(v_games)) order by id for update;
  update public.game_players gp set payout = g.stake from public.games g where g.id = gp.game_id and g.id = any(v_games);
  update public.players p set coins = p.coins + s.total from (
    select player_id, sum(payout) total from public.game_players where game_id = any(v_games) group by player_id) s
    where s.player_id = p.id;
  update public.games set status = 'refunded', closed_at = now() where id = any(v_games);
  return cardinality(v_games);
end $$;

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('player_json', 'sign_in', 'session_player', 'sign_out', 'claim_bonus', 'balances', 'open_game', 'settle_game', 'refund_games')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
