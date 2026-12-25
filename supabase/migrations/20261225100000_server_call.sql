-- Единственный вход в базу для сервера игры. Вызов идёт с публичным ключом проекта,
-- а право на него даёт пароль сервера: здесь лежит только его sha256.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table private.server_keys (
  hash text primary key,
  created_at timestamptz not null default now()
);
alter table private.server_keys enable row level security;

create function public.server_call(p_key text, p_fn text, p_args jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_key is null or not exists (
    select 1 from private.server_keys where hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  case p_fn
    when 'sign_in' then return public.sign_in(p_args ->> 'p_sub', p_args ->> 'p_name', p_args ->> 'p_token_hash');
    when 'session_player' then return public.session_player(p_args ->> 'p_token_hash');
    when 'sign_out' then perform public.sign_out(p_args ->> 'p_token_hash'); return null;
    when 'claim_bonus' then return public.claim_bonus((p_args ->> 'p_player')::uuid);
    when 'open_game' then return public.open_game((p_args ->> 'p_game')::uuid, (p_args ->> 'p_stake')::bigint,
      array(select jsonb_array_elements_text(p_args -> 'p_players')::uuid));
    when 'settle_game' then return public.settle_game((p_args ->> 'p_game')::uuid, p_args -> 'p_payouts');
    when 'refund_games' then return to_jsonb(public.refund_games((p_args ->> 'p_game')::uuid));
    else raise exception 'unknown function';
  end case;
end $$;
revoke execute on function public.server_call(text, text, jsonb) from public, authenticated;
grant execute on function public.server_call(text, text, jsonb) to anon;
