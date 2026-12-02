const SESSION_COOKIE = 'mfhry_session';
const SESSION_DAYS = 30;
const PBKDF2_ITERATIONS = 100_000;   /* Workers crypto.subtle 上限就是 100k，再高抛 NotSupportedError */
const encoder = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

export function json(data: any, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function sameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return b64url(new Uint8Array(digest));
}

export async function ensureAuthSchema(env: any) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS site_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    email TEXT COLLATE NOCASE UNIQUE,
    pass_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen TEXT NOT NULL
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS site_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_site_sessions_user ON site_sessions(user_id)').run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_site_sessions_expiry ON site_sessions(expires_at)').run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS auth_limits (
    rate_key TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL,
    reset_at INTEGER NOT NULL
  )`).run();
  await env.DB.prepare('DELETE FROM auth_limits WHERE reset_at < ?').bind(Date.now()).run();
  await env.DB.prepare('DELETE FROM site_sessions WHERE expires_at < ?').bind(new Date(Date.now() - 86_400_000).toISOString()).run();
}

export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' }, key, 256);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64url(salt)}$${b64url(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [algorithm, iterationsText, saltText, expected] = String(stored).split('$');
  const iterations = Number(iterationsText);
  if (algorithm !== 'pbkdf2' || !Number.isInteger(iterations) || iterations < 100_000 || iterations > 1_000_000 || !saltText || !expected) return false;
  const salt = Uint8Array.from(atob(saltText.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256);
  const actual = b64url(new Uint8Array(bits));
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < actual.length; i++) difference |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return difference === 0;
}

export const publicUser = (row: any) => row ? {
  id: row.id,
  username: row.username,
  email: row.email,
  created_at: row.created_at,
} : null;

function cookie(request: Request, token: string, maxAge: number) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export async function createSession(env: any, request: Request, userId: number) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await env.DB.prepare('INSERT INTO site_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), userId, now.toISOString(), expires.toISOString()).run();
  return cookie(request, token, SESSION_DAYS * 86_400);
}

export async function getSession(env: any, request: Request) {
  const header = request.headers.get('cookie') || '';
  const match = header.split(';').map((part) => part.trim()).find((part) => part.startsWith(SESSION_COOKIE + '='));
  const token = match?.slice(SESSION_COOKIE.length + 1);
  if (!token || token.length > 100) return null;
  const row = await env.DB.prepare(`SELECT u.id, u.username, u.email, u.created_at, s.expires_at
    FROM site_sessions s JOIN site_users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`)
    .bind(await sha256(token), new Date().toISOString()).first();
  return row ? { user: publicUser(row), tokenHash: await sha256(token) } : null;
}

export async function clearSession(env: any, request: Request) {
  const session = await getSession(env, request);
  if (session) await env.DB.prepare('DELETE FROM site_sessions WHERE token_hash = ?').bind(session.tokenHash).run();
  return cookie(request, '', 0);
}

export async function checkRateLimit(env: any, request: Request, action: string, identifier: string, limit: number, windowMs: number) {
  const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0] || 'local';
  const key = await sha256(`${action}|${identifier.toLowerCase()}|${ip}|${Math.floor(Date.now() / windowMs)}`);
  const now = Date.now();
  const row = await env.DB.prepare('SELECT attempts FROM auth_limits WHERE rate_key = ?').bind(key).first();
  if ((row?.attempts || 0) >= limit) return false;
  await env.DB.prepare(`INSERT INTO auth_limits (rate_key, attempts, reset_at) VALUES (?, 1, ?)
    ON CONFLICT(rate_key) DO UPDATE SET attempts = attempts + 1`)
    .bind(key, now + windowMs).run();
  return true;
}

export { SESSION_COOKIE };
