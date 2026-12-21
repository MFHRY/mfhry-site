interface Env {
  DB: D1Database;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS device_performance (
  visitor_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL CHECK (tier IN ('strong', 'medium', 'weak')),
  cpu_index INTEGER NOT NULL,
  fps INTEGER NOT NULL,
  jank_ms INTEGER NOT NULL,
  cores INTEGER NOT NULL,
  memory_gb INTEGER NOT NULL,
  mobile INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`;
const json = (data: unknown, status = 200, cache = 'no-store') =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache },
  });

let schemaReady = false;
async function ensureSchema(env: Env) {
  if (!env.DB) throw new Error('D1 unavailable');
  if (!schemaReady) {
    await env.DB.prepare(SCHEMA).run();
    schemaReady = true;
  }
}

const integer = (value: unknown, min: number, max: number) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : min;
};

function tierOf(cpu: number, fps: number, cores: number, memory: number) {
  if (cpu < 25_000 || fps < 32 || (cores > 0 && cores <= 2) || (memory > 0 && memory <= 2)) return 'weak';
  if (cpu >= 75_000 && fps >= 50 && (cores >= 6 || memory >= 8)) return 'strong';
  return 'medium';
}

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    await ensureSchema(env);
    const [tiers, summary]: any[] = await Promise.all([
      env.DB.prepare('SELECT tier, COUNT(*) AS count FROM device_performance GROUP BY tier').all(),
      env.DB.prepare(`SELECT COUNT(*) AS total, AVG(cpu_index) AS cpu, AVG(fps) AS fps,
        AVG(jank_ms) AS jank, COALESCE(SUM(mobile), 0) AS mobile, MAX(updated_at) AS updated
        FROM device_performance`).first(),
    ]);
    const counts = { strong: 0, medium: 0, weak: 0 };
    for (const row of tiers.results || []) counts[row.tier as keyof typeof counts] = Number(row.count) || 0;
    const total = Number(summary?.total || 0);
    return json({
      total,
      counts,
      percentages: {
        strong: total ? counts.strong / total * 100 : 0,
        medium: total ? counts.medium / total * 100 : 0,
        weak: total ? counts.weak / total * 100 : 0,
      },
      average: {
        cpu: Number(summary?.cpu || 0),
        fps: Number(summary?.fps || 0),
        jank: Number(summary?.jank || 0),
        mobile: total ? Number(summary?.mobile || 0) / total * 100 : 0,
      },
      updatedAt: Number(summary?.updated || 0),
    }, 200, 'public, max-age=60, stale-while-revalidate=120');
  } catch {
    return json({ error: '统计暂时不可用' }, 503);
  }
};

export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  try {
    await ensureSchema(env);
    const origin = request.headers.get('origin');
    if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: '不允许跨站提交' }, 403);
    const text = await request.text();
    if (text.length > 4096) return json({ error: '请求过大' }, 413);
    const body = JSON.parse(text || '{}');
    const visitorId = String(body.visitor || '');
    if (!/^[a-f0-9]{32}$/.test(visitorId)) return json({ error: '设备编号无效' }, 400);

    const cpu = integer(body.cpu, 0, 2_000_000);
    const fps = integer(body.fps, 0, 240);
    const jank = integer(body.jank, 0, 1000);
    const cores = integer(body.cores, 0, 64);
    const memory = integer(body.memory, 0, 32);
    const mobile = body.mobile ? 1 : 0;
    if (cpu < 100 || fps < 5) return json({ error: '测试数据不完整' }, 400);
    const tier = tierOf(cpu, fps, cores, memory);
    const now = Date.now();

    await env.DB.prepare(`INSERT INTO device_performance
      (visitor_id, tier, cpu_index, fps, jank_ms, cores, memory_gb, mobile, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(visitor_id) DO UPDATE SET tier = excluded.tier, cpu_index = excluded.cpu_index,
        fps = excluded.fps, jank_ms = excluded.jank_ms, cores = excluded.cores,
        memory_gb = excluded.memory_gb, mobile = excluded.mobile, updated_at = excluded.updated_at
      WHERE device_performance.updated_at < excluded.updated_at - 21600000`)
      .bind(visitorId, tier, cpu, fps, jank, cores, memory, mobile, now, now).run();

    return json({ ok: true, tier });
  } catch {
    return json({ error: '记录失败' }, 503);
  }
};
