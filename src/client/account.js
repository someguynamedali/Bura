// Аккаунт на сервере: вход через Google, монеты, ежедневные монеты.
export const account = { on: false, user: null };

async function request(path, method = 'GET') {
  const abort = new AbortController();
  // Бесплатный сервер просыпается около минуты, поэтому ждём долго.
  const timer = setTimeout(() => abort.abort(), 75000);
  try {
    const res = await fetch(path, { method, signal: abort.signal, cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) throw new Error(String(res.status));
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Обновляет account. Бросает исключение, если сервер не ответил. */
export async function loadAccount() {
  const data = await request('/api/me');
  account.on = data.auth;
  account.user = data.user || null;
  return account;
}
export async function takeBonus() {
  account.user = (await request('/api/bonus', 'POST')).user;
}
export async function signOut() {
  await request('/auth/logout', 'POST');
  account.user = null;
}
export const signInUrl = (room) => '/auth/google' + (room ? '?room=' + room : '');

/** Встроенные браузеры мессенджеров: Google не пускает оттуда ко входу. */
export const inAppBrowser = () => /; wv\)|FBAN|FBAV|Instagram|Telegram|WhatsApp/i.test(navigator.userAgent);
