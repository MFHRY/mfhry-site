import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequestGet, onRequestPost } from '../functions/api/session.ts';

class MockD1 {
  users = [];
  sessions = new Map();
  limits = new Map();
  nextId = 1;

  prepare(sql) {
    const params = [];
    const db = this;
    const statement = {
      bind(...values) { params.push(...values); return statement; },
      async run() {
        if (sql.startsWith('INSERT INTO site_users')) {
          const id = db.nextId++;
          db.users.push({ id, username: params[0], email: params[1], pass_hash: params[2], created_at: params[3], last_seen: params[4] });
          return { meta: { last_row_id: id } };
        }
        if (sql.startsWith('INSERT INTO site_sessions')) {
          db.sessions.set(params[0], { token_hash: params[0], user_id: params[1], created_at: params[2], expires_at: params[3] });
          return {};
        }
        if (sql.startsWith('DELETE FROM site_sessions WHERE token_hash')) { db.sessions.delete(params[0]); return {}; }
        if (sql.startsWith('DELETE FROM site_sessions WHERE expires_at')) {
          for (const [key, value] of db.sessions) if (value.expires_at < params[0]) db.sessions.delete(key);
          return {};
        }
        if (sql.startsWith('INSERT INTO auth_limits')) {
          const current = db.limits.get(params[0]);
          db.limits.set(params[0], { attempts: current ? current.attempts + 1 : 1, reset_at: params[1] });
          return {};
        }
        if (sql.startsWith('DELETE FROM auth_limits')) {
          for (const [key, value] of db.limits) if (value.reset_at < params[0]) db.limits.delete(key);
          return {};
        }
        if (sql.startsWith('UPDATE site_users')) {
          const user = db.users.find((item) => item.id === params[1]);
          if (user) user.last_seen = params[0];
          return {};
        }
        return {};
      },
      async first() {
        if (sql.includes('FROM site_sessions s JOIN site_users u')) {
          const session = db.sessions.get(params[0]);
          if (!session || session.expires_at <= params[1]) return null;
          const user = db.users.find((item) => item.id === session.user_id);
          return user ? { ...user, expires_at: session.expires_at } : null;
        }
        if (sql.includes('SELECT attempts FROM auth_limits')) return db.limits.get(params[0]) || null;
        if (sql.includes('SELECT id FROM site_users WHERE username = ? OR email = ?')) {
          return db.users.find((item) => item.username.toLowerCase() === params[0].toLowerCase() || item.email === params[1]) || null;
        }
        if (sql.includes('SELECT id FROM site_users WHERE username = ?')) {
          return db.users.find((item) => item.username.toLowerCase() === params[0].toLowerCase()) || null;
        }
        if (sql.includes('FROM site_users WHERE username = ? OR email = ?')) {
          return db.users.find((item) => item.username.toLowerCase() === params[0].toLowerCase() || item.email === params[1]) || null;
        }
        if (sql.includes('FROM site_users WHERE id = ?')) return db.users.find((item) => item.id === params[0]) || null;
        return null;
      },
    };
    return statement;
  }
}

function setup() {
  const env = { DB: new MockD1() };
  const request = (body, options = {}) => new Request('https://mfhry.store/api/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://mfhry.store', 'cf-connecting-ip': `test-${Math.random()}`, ...options.headers },
    body: JSON.stringify(body),
  });
  return { env, request };
}
const cookie = (response) => response.headers.get('set-cookie')?.split(';')[0];

test('registration accepts letters plus digits and creates a secure session', async () => {
  const { env, request } = setup();
  const response = await onRequestPost({ env, request: request({ action: 'register', identifier: 'player1', password: 'abcdefg1' }) });
  const data = await response.json();
  assert.equal(response.status, 201);
  assert.equal(data.user.username, 'player1');
  assert.ok(cookie(response).startsWith('mfhry_session='));
  assert.match(response.headers.get('set-cookie'), /HttpOnly/);
  assert.match(response.headers.get('set-cookie'), /SameSite=Lax/);
  assert.ok(env.DB.users[0].pass_hash.startsWith('pbkdf2$120000$'));
  assert.notEqual(env.DB.users[0].pass_hash, 'abcdefg1');
});

test('two users may register without email and duplicate usernames are rejected', async () => {
  const { env, request } = setup();
  assert.equal((await onRequestPost({ env, request: request({ action: 'register', identifier: 'first', password: 'abcdefg1' }) })).status, 201);
  assert.equal((await onRequestPost({ env, request: request({ action: 'register', identifier: 'second', password: 'abcdefg2' }) })).status, 201);
  assert.equal((await onRequestPost({ env, request: request({ action: 'register', identifier: 'FIRST', password: 'abcdefg3' }) })).status, 409);
  assert.equal((await onRequestPost({ env, request: request({ action: 'register', identifier: 'third', password: 'abcdefgh' }) })).status, 400);
});

test('login, session retrieval and logout work end to end', async () => {
  const { env, request } = setup();
  await onRequestPost({ env, request: request({ action: 'register', identifier: 'player2', email: 'PLAYER@example.com', password: 'abcdefg1' }) });
  assert.equal((await onRequestPost({ env, request: request({ action: 'login', identifier: 'player2', password: 'wrong-pass' }) })).status, 401);
  const login = await onRequestPost({ env, request: request({ action: 'login', identifier: 'player@example.com', password: 'abcdefg1' }) });
  assert.equal(login.status, 200);
  const token = cookie(login);
  const sessionCount = env.DB.sessions.size;
  const session = await onRequestGet({ env, request: new Request('https://mfhry.store/api/session', { headers: { cookie: token } }) });
  assert.equal((await session.json()).user.username, 'player2');
  const logout = await onRequestPost({ env, request: new Request('https://mfhry.store/api/session', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://mfhry.store', cookie: token }, body: JSON.stringify({ action: 'logout' }) }) });
  assert.equal(logout.status, 200);
  assert.equal(env.DB.sessions.size, sessionCount - 1);
});

test('expired sessions are rejected', async () => {
  const { env, request } = setup();
  const registration = await onRequestPost({ env, request: request({ action: 'register', identifier: 'player3', password: 'abcdefg1' }) });
  const token = cookie(registration);
  for (const session of env.DB.sessions.values()) session.expires_at = new Date(Date.now() - 1000).toISOString();
  const response = await onRequestGet({ env, request: new Request('https://mfhry.store/api/session', { headers: { cookie: token } }) });
  assert.equal((await response.json()).user, null);
});

test('failed logins are throttled', async () => {
  const { env, request } = setup();
  let last;
  for (let index = 0; index < 11; index++) last = await onRequestPost({ env, request: request({ action: 'login', identifier: 'missing', password: 'abcdefg1' }, { headers: { 'cf-connecting-ip': 'throttle-test' } }) });
  assert.equal(last.status, 429);
});

test('cross-origin mutation is rejected', async () => {
  const { env, request } = setup();
  const response = await onRequestPost({ env, request: request({ action: 'register', identifier: 'player4', password: 'abcdefg1' }, { headers: { origin: 'https://example.com' } }) });
  assert.equal(response.status, 403);
  assert.equal(env.DB.users.length, 0);
});
