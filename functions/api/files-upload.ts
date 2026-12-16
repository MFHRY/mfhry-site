import { r2Bucket } from '../lib/r2';

// 限时公开上传：当前仅对这个窗口开放。
// 今天（2026-12-16）到明天（2026-12-17），Asia/Shanghai 时间。
// 不需要口令，每个 IP 最多 5 个文件且累计 100MB，单文件 ≤ 20MB。
// POST /api/files-upload  multipart/form-data { file }

const WINDOW_START = Date.UTC(2026, 11, 16, -8, 0, 0);        // 2026-12-16 00:00:00 +08:00
const WINDOW_END = Date.UTC(2026, 11, 18, -8, 0, 0);          // 2026-12-18 00:00:00 +08:00（明天最后一秒）
const MAX_FILES = 5;
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_FILE = 20 * 1024 * 1024;

const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const ipOf = (req: Request) =>
  req.headers.get('CF-Connecting-IP') || req.headers.get('x-forwarded-for') || 'unknown';

async function hashIp(env: any, ip: string) {
  const salt = String(env.ADMIN_KEY || 'mfhry-limited');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + '\n' + ip));
  return [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sanitizeName(name: string) {
  let n = String(name || 'file').replace(/[\\/\0\r\n]/g, '_').replace(/[^\x20-\x7E\u4E00-\u9FFF._-]/g, '_').trim();
  if (!n) n = 'file';
  n = n.slice(0, 120);
  return n;
}

export const onRequestPost = async ({ env, request }: any) => {
  const bucket = r2Bucket(env);
  if (!bucket) return json({ error: 'R2 未绑定' }, 503);

  const now = Date.now();
  if (now < WINDOW_START || now >= WINDOW_END) {
    return json({ error: '限时上传已结束（仅窗口内开放）', expired: true }, 403);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ error: '需要 multipart/form-data' }, 400);
  }
  const file = form.get('file');
  if (!(file instanceof File)) return json({ error: '没有文件' }, 400);

  const size = file.size;
  if (!size || size > MAX_FILE) return json({ error: '单文件不能超过 20MB' }, 413);

  const hash = await hashIp(env, ipOf(request));
  const prefix = 'files/limited/' + hash + '/';
  let recent: any[] = [];
  try {
    const list = await bucket.list({ prefix, limit: 50 });
    recent = list.objects || [];
  } catch (e: any) {
    return json({ error: '存储暂时不可用', detail: String(e && e.message || e) }, 503);
  }
  let count = 0, bytes = 0;
  for (const o of recent) {
    const t = o.uploaded ? new Date(o.uploaded).getTime() : 0;
    if (t >= WINDOW_START) {
      count++;
      bytes += Number(o.size || 0);
    }
  }
  if (count >= MAX_FILES) return json({ error: '每个 IP 最多上传 5 个文件' }, 429);
  if (bytes + size > MAX_BYTES) return json({ error: '每个 IP 累计不能超过 100MB' }, 429);

  const name = sanitizeName(file.name);
  const key = prefix + Math.floor(now / 1000) + '-' + crypto.randomUUID().slice(0, 8) + '-' + name;
  try {
    await bucket.put(key, await file.arrayBuffer(), {
      httpMetadata: { contentType: file.type || 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' },
    });
  } catch (e: any) {
    return json({ error: '上传失败', detail: String(e && e.message || e) }, 500);
  }

  return json({
    ok: true,
    key,
    name,
    size,
    url: '/api/r2?key=' + encodeURIComponent(key),
    windowEnd: WINDOW_END,
  });
};

export const onRequestGet = async ({ env }: any) => {
  const now = Date.now();
  const open = now >= WINDOW_START && now < WINDOW_END;
  return json({
    ok: true,
    open,
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    maxFiles: MAX_FILES,
    maxBytes: MAX_BYTES,
    maxFile: MAX_FILE,
  });
};
