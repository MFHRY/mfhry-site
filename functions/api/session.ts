import { checkRateLimit, clearSession, createSession, ensureAuthSchema, getSession, hashPassword, json, publicUser, sameOrigin, verifyPassword } from '../lib/site-auth.ts';

const USERNAME = /^[\p{L}\p{N}_-]{2,24}$/u;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const now = () => new Date().toISOString();

async function readBody(request: Request) {
  const text = await request.text();
  if (text.length > 8192) throw new Error('请求太大');
  return JSON.parse(text);
}

export const onRequestGet = async (ctx: any) => {
  const { env, request } = ctx;
  if (!env.DB) return json({ error: '登录服务暂不可用' }, 503);
  try {
    await ensureAuthSchema(env);
    const session = await getSession(env, request);
    return json({ user: session?.user || null });
  } catch {
    return json({ error: '登录服务暂不可用' }, 503);
  }
};

export const onRequestPost = async (ctx: any) => {
  const { env, request } = ctx;
  if (!env.DB) return json({ error: '登录服务暂不可用' }, 503);
  if (!sameOrigin(request)) return json({ error: '请求来源不受信任' }, 403);
  let body: any;
  try {
    body = await readBody(request);
  } catch {
    return json({ error: '请求格式错误' }, 400);
  }

  let step = 'init';
  try {
    step = 'schema';
    await ensureAuthSchema(env);
    if (body.action === 'logout') {
      return json({ ok: true }, 200, { 'set-cookie': await clearSession(env, request) });
    }
    if (!['login', 'register'].includes(body.action)) return json({ error: '操作不支持' }, 400);

    const identifier = String(body.identifier || '').trim();
    const password = String(body.password || '');
    if (!identifier || identifier.length > 254 || password.length < 8 || password.length > 128) {
      return json({ error: '请输入账号和至少 8 位密码' }, 400);
    }
    step = 'ratelimit';
    if (!await checkRateLimit(env, request, body.action, identifier, body.action === 'login' ? 10 : 5, 15 * 60_000)) {
      return json({ error: '尝试次数过多，请 15 分钟后再试' }, 429);
    }

    if (body.action === 'register') {
      if (!USERNAME.test(identifier)) return json({ error: '用户名需为 2–24 位文字、数字、下划线或连字符' }, 400);
      const email = String(body.email || '').trim().toLowerCase() || null;
      if (email && (!EMAIL.test(email) || email.length > 254)) return json({ error: '邮箱格式不对' }, 400);
      const passwordClasses = Number(/\p{L}/u.test(password)) + Number(/\p{N}/u.test(password)) + Number(/[^\p{L}\p{N}]/u.test(password));
      if (passwordClasses < 2) return json({ error: '密码需包含字母、数字或符号中的至少两类' }, 400);
      step = 'dup';
      const existing = email
        ? await env.DB.prepare('SELECT id FROM site_users WHERE username = ? OR email = ?').bind(identifier, email).first()
        : await env.DB.prepare('SELECT id FROM site_users WHERE username = ?').bind(identifier).first();
      if (existing) return json({ error: '用户名或邮箱已被注册' }, 409);
      const timestamp = now();
      step = 'hash';
      const hashStart = Date.now();
      const passHash = await hashPassword(password);
      step = 'insert-hash-' + (Date.now() - hashStart) + 'ms';
      const result = await env.DB.prepare('INSERT INTO site_users (username, email, pass_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?)')
        .bind(identifier, email, passHash, timestamp, timestamp).run();
      step = 'session';
      const userId = Number(result.meta.last_row_id);
      const sessionCookie = await createSession(env, request, userId);
      step = 'select-user';
      const user = await env.DB.prepare('SELECT id, username, email, created_at FROM site_users WHERE id = ?').bind(userId).first();
      return json({ ok: true, user: publicUser(user) }, 201, { 'set-cookie': sessionCookie });
    }

    step = 'login-select';
    const row = await env.DB.prepare('SELECT id, username, email, pass_hash, created_at FROM site_users WHERE username = ? OR email = ?')
      .bind(identifier, identifier.toLowerCase()).first();
    step = 'login-verify';
    if (!row || !await verifyPassword(password, row.pass_hash)) return json({ error: '账号或密码不对' }, 401);
    step = 'login-touch';
    await env.DB.prepare('UPDATE site_users SET last_seen = ? WHERE id = ?').bind(now(), row.id).run();
    return json({ ok: true, user: publicUser(row) }, 200, { 'set-cookie': await createSession(env, request, row.id) });
  } catch (error: any) {
    console.error('session', body && body.action, error);
    try {
      await env.DB.prepare('INSERT INTO client_errors (ts, kind, msg, src, line, col, stack, page, ua, ip) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .bind(
          Date.now(),
          'auth500',
          String(error?.message || error).slice(0, 300),
          String(step).slice(0, 300),
          0, 0,
          String(error?.stack || '').slice(0, 1200),
          String(body?.action || ''),
          '',
          'server',
        ).run();
    } catch { }
    return json({ error: '操作失败，请稍后重试' }, 500);
  }
};
