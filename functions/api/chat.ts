// AI 聊天代理：浏览器不直连 AI 服务商，所有请求经服务端中转。
// API Key 只存 Cloudflare Pages 环境变量（AI_API_KEY）里，绝不返回给前端。
//
// 环境变量：
//   AI_API_KEY     必填，接口密钥
//   AI_API_BASE    可选，默认 https://api.hcnsec.cn/v1
//   AI_MODEL       可选，默认 Qwen3.8-27B（实测最快且三题全过）
//   AI_SYSTEM      可选，系统提示词
//   AI_MAX_TOKENS  可选，默认 4096
//   AI_DAILY_LIMIT 可选，每个 IP 每天最多提问次数，默认 40
//
// POST /api/chat  { messages: [...], model?: 'Qwen3.8-27B' }
// GET  /api/chat  -> 返回可用模型列表（供前端切换）

const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const MAX_MESSAGES = 30;
const MAX_MESSAGE_LEN = 4000;
const DEFAULT_SYSTEM = '你是 mfhry.store 的 AI 助手，名叫「小 M」。回答简洁、友好、条理清晰，默认用中文，除非用户用别的语言提问。';

// 实测通过、响应速度可接受的模型（按推荐顺序）：Qwen3.8-27B 最快，qwen4-35b-a3b 次之
const MODELS = [
  { id: 'Qwen3.8-27B', label: '快速 · Qwen3.8-27B' },
  { id: 'qwen4-35b-a3b', label: '均衡 · qwen4-35b-a3b' },
  { id: 'Qwen3.6-35B-A3B', label: '详细 · Qwen3.6-35B-A3B' },
];

const ipOf = (req: Request) =>
  req.headers.get('CF-Connecting-IP') || req.headers.get('x-forwarded-for') || 'unknown';

async function hashIp(env: any, ip: string) {
  const salt = String(env.ADMIN_KEY || 'mfhry-ai-salt');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + '\n' + ip));
  return [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const onRequestPost = async ({ env, request }: any) => {
  try {
    if (!env.AI_API_KEY) return json({ error: '服务器还没配置 AI 接口（AI_API_KEY）' }, 503);

    const ip = ipOf(request);
    const ipHash = await hashIp(env, ip);
    const today = new Date().toISOString().slice(0, 10);
    const limit = Number(env.AI_DAILY_LIMIT || 40);

    // 每 IP 每日限额（D1）；表不存在或出错时静默放行，不影响正常使用
    try {
      await env.DB.prepare(
        'CREATE TABLE IF NOT EXISTS ai_usage (ip TEXT, day TEXT, count INTEGER, PRIMARY KEY (ip, day))'
      ).run();
      const row: any = await env.DB.prepare('SELECT count FROM ai_usage WHERE ip = ? AND day = ?')
        .bind(ipHash, today)
        .first();
      if ((row?.count || 0) >= limit) {
        return json({ error: '今天提问次数用完啦，明天再来～' }, 429);
      }
    } catch {
      /* D1 不可用时不拦住聊天，只是不限额 */
    }

    let body: any;
    try {
      body = await request.json();
    } catch {
      return json({ error: '请求格式不对' }, 400);
    }
    const raw = Array.isArray(body?.messages) ? body.messages : [];
    if (!raw.length) return json({ error: '没有问题' }, 400);

    const messages = raw
      .filter((m: any) => m && typeof m.content === 'string' && typeof m.role === 'string')
      .slice(-MAX_MESSAGES)
      .map((m: any) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content).slice(0, MAX_MESSAGE_LEN),
      }));
    if (!messages.length) return json({ error: '没有有效的消息' }, 400);

    const base = String(env.AI_API_BASE || 'https://api.hcnsec.cn/v1').replace(/\/+$/, '');
    const system = String(env.AI_SYSTEM || DEFAULT_SYSTEM);
    const maxTokens = Number(env.AI_MAX_TOKENS || 4096);
    const started = Date.now();

    // 三个模型并发请求（hedged request）：谁先成功返回就用谁的回答，其余取消。
    // 上游转发站偶发 522 / 连接重置，多路并发能大幅降低失败率并自动选最快。
    const makePayload = (m: string) =>
      JSON.stringify({
        model: m,
        messages: [{ role: 'system', content: system }, ...messages],
        temperature: 0.7,
        max_tokens: maxTokens,
        stream: false,
      });

    type Attempt = { model: string; ok: true; content: string } | { model: string; ok: false; err: string };

    function raceModel(model: string, controller: AbortController): Promise<Attempt> {
      const run = async (): Promise<Attempt> => {
        try {
          const upstream = await fetch(base + '/chat/completions', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: 'Bearer ' + env.AI_API_KEY,
            },
            body: makePayload(model),
            signal: AbortSignal.any([AbortSignal.timeout(45000), controller.signal]),
          });
          const text = await upstream.text();
          if (!upstream.ok) return { model, ok: false, err: 'HTTP ' + upstream.status };
          let data: any;
          try {
            data = JSON.parse(text);
          } catch {
            return { model, ok: false, err: 'bad-json' };
          }
          const content = data?.choices?.[0]?.message?.content?.trim();
          if (!content) return { model, ok: false, err: 'empty' };
          return { model, ok: true, content };
        } catch (e: any) {
          return { model, ok: false, err: String(e?.message || e) };
        }
      };
      // 每个模型最多两条并发：一条主请求，一条 3 秒后还没结果就补发的备份请求（同一模型可能由不同上游节点处理）
      return new Promise<Attempt>((resolve) => {
        let pending = 0;
        let settled = false;
        const finish = (r: Attempt) => {
          if (settled) return;
          settled = true;
          resolve(r);
        };
        const onDone = (r: Attempt) => {
          if (r.ok) finish(r);
          else if (--pending <= 0) finish(r);
        };
        const fire = () => {
          pending++;
          run().then(onDone);
        };
        fire();
        setTimeout(() => {
          if (!settled) fire();
        }, 3000);
      });
    }

    // 选定模型优先，但三个模型都并发；只要任意一个先成功就用它
    const chosen = typeof body?.model === 'string' && MODELS.some((m) => m.id === body.model)
      ? body.model
      : String(env.AI_MODEL || MODELS[0].id);
    const order = [chosen, ...MODELS.map((m) => m.id).filter((id) => id !== chosen)];
    const controller = new AbortController();
    const winner = await Promise.race(order.map((m) => raceModel(m, controller)));
    // 取消其余还在进行的请求
    controller.abort();

    if (!winner.ok) {
      // 注意：Cloudflare 会把 5xx 响应的 JSON 替换成纯文本 error code，所以用 424 携带真实错误
      return json({ error: 'AI 服务暂时不可用，请稍后再试', detail: winner.err.slice(0, 300) }, 424);
    }
    const reply = winner.content;
    const model = winner.model;

    // 计数 +1
    try {
      await env.DB.prepare(
        'INSERT INTO ai_usage (ip, day, count) VALUES (?, ?, 1) ON CONFLICT(ip, day) DO UPDATE SET count = count + 1'
      )
        .bind(ipHash, today)
        .run();
    } catch {
      /* 计数失败不影响回复 */
    }

    return json({ ok: true, reply, model, ms: Date.now() - started });
  } catch (e: any) {
    return json({ error: 'AI 出错了：' + (e?.message || '未知错误') }, 424);
  }
};

export const onRequestGet = async ({ env }: any) =>
  json({ configured: !!env.AI_API_KEY, models: MODELS, defaultModel: env.AI_MODEL || MODELS[0].id });
