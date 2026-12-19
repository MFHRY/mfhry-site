// AI 聊天代理（流式 + 联网搜索 + 思考过程）：浏览器不直连 AI 服务商，所有请求经服务端中转。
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
// POST /api/chat  { messages: [...], model?: 'Qwen3.8-27B', web?: boolean }
//   返回 text/event-stream：
//     event: stage     data: {"stage":"searching"} | {"stage":"thinking","results":[{title,url,snippet}]}
//     event: reasoning data: {"text":"..."}   思考过程增量
//     event: delta     data: {"text":"..."}   回答增量
//     event: done      data: {model, ms}
//     event: error     data: {error, detail}
// GET  /api/chat  -> 返回可用模型列表（供前端切换）

const MAX_MESSAGES = 10;
const MAX_MESSAGE_LEN = 4000;
const DEFAULT_SYSTEM = '你是 mfhry.store 的 AI 助手，名叫「小 M」。回答简洁、友好、条理清晰，默认用中文，除非用户用别的语言提问。严格只回答用户当前这一条问题，不要受之前对话历史或无关搜索结果干扰；如果搜索结果与问题无关，就忽略搜索结果，用自己的知识回答，并如实说不知道。不要编造信息。';
const SEARCH_RESULTS = 5;

// 实测通过、响应速度可接受的模型（按推荐顺序）：Qwen3.8-27B 最快，qwen4-35b-a3b 次之
const MODELS = [
  { id: 'Qwen3.8-27B', label: '快速 · Qwen3.8-27B' },
  { id: 'qwen4-35b-a3b', label: '均衡 · qwen4-35b-a3b' },
  { id: 'Qwen3.6-35B-A3B', label: '详细 · Qwen3.6-35B-A3B' },
];

const json = (data: any, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const ipOf = (req: Request) =>
  req.headers.get('CF-Connecting-IP') || req.headers.get('x-forwarded-for') || 'unknown';

async function hashIp(env: any, ip: string) {
  const salt = String(env.ADMIN_KEY || 'mfhry-ai-salt');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + '\n' + ip));
  return [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- 网页搜索（把搜索结果注入对话上下文，让模型能“联网”） ----------
type SearchResult = { title: string; url: string; snippet: string };

function decodeEntities(s: string) {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
    .replace(/&#\d+;/g, (m) => { const n = Number(m.slice(2, -1)); return n ? String.fromCharCode(n) : ''; });
}
function stripTags(s: string) {
  return decodeEntities(s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

// 把口语化问题精简成搜索关键词（Bing RSS 对短关键词返回的结果最准）
function toSearchQuery(text: string) {
  let s = String(text || '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[？?！!。.，,、；;：:""''「」『』【】（）()《》<>~\n\r\t]/g, ' ')
    .replace(/\b(who|is|the|of|a|an|and|or|what|when|where|why|how|do|does|did|can|could|should|would|will|please|help|me|tell|give|i|you|he|she|it|we|they|this|that|these|those|my|your|his|her|its|our|their|am|are|was|were|be|been|being|have|has|had|having|not|no|yes|ok|okay|sure|really|just|only|still|also|then|now|today|here|there|about|into|through|during|before|after|above|below|between|under|again|further|then|once|here|there|when|where|why|how|all|each|few|more|most|other|some|such|own|same|so|than|too|very|s|t|can|will|just|don|should|now|d|ll|m|o|re|ve|y|ain|aren|couldn|didn|doesn|hadn|hasn|haven|isn|ma|mightn|mustn|needn|shan|shouldn|wasn|weren|won|wouldn)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) s = String(text || '').trim();
  return s.slice(0, 60);
}

// 过滤掉与问题无关的结果（避免 Bing RSS 把天气问题搜到 UPS 运单等无关结果）
function filterRelevant(query: string, results: SearchResult[]): SearchResult[] {
  const keywords = toSearchQuery(query)
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  if (!keywords.length) return results;
  const minMatch = Math.min(2, keywords.length);
  return results.filter((r) => {
    const blob = (r.title + ' ' + r.snippet).toLowerCase();
    let matchCount = 0;
    let titleMatch = false;
    for (const k of keywords) {
      if (blob.includes(k.toLowerCase())) matchCount++;
      if (r.title.toLowerCase().includes(k.toLowerCase())) titleMatch = true;
    }
    return matchCount >= minMatch && titleMatch;
  });
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

async function bingRss(q: string): Promise<SearchResult[]> {
  const tries = 3;
  let last: any;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch('https://www.bing.com/search?q=' + encodeURIComponent(q) + '&format=rss', {
        headers: { 'user-agent': UA, accept: 'application/rss+xml, application/xml, text/xml' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) { last = 'HTTP ' + res.status; await sleep(1200); continue; }
      const xml = await res.text();
      const out: SearchResult[] = [];
      const items = xml.split(/<item>/).slice(1);
      for (const it of items) {
        const title = decodeEntities((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
        const link = decodeEntities((it.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '').trim();
        const desc = stripTags((it.match(/<description>([\s\S]*?)<\/description>/) || [])[1] || '').slice(0, 300);
        if (title && /^https?:\/\//.test(link)) out.push({ title, url: link, snippet: desc });
        if (out.length >= SEARCH_RESULTS) break;
      }
      if (out.length) return out;
      last = 'empty';
    } catch (e: any) {
      last = String(e?.message || e);
    }
    await sleep(1200);
  }
  return [];
}

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

async function webSearch(query: string): Promise<SearchResult[]> {
  // 先用精简后的关键词搜；不够就退回原句
  const keys = toSearchQuery(query);
  if (keys && keys !== query.trim()) {
    const r = filterRelevant(query, await bingRss(keys));
    if (r.length >= 3) return r;
    const r2 = filterRelevant(query, await bingRss(query.trim().slice(0, 80)));
    return r2.length ? r2 : r;
  }
  return filterRelevant(query, await bingRss(query.trim().slice(0, 80)));
}

function buildSearchContext(results: SearchResult[]) {
  const lines = results.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`);
  return (
    '以下是网页搜索结果，请参考它们回答用户的问题；如果结果与问题无关可忽略，并注明信息可能过时：\n' +
    lines.join('\n\n')
  );
}

// ---------- 上游流式竞速 ----------
type Winner = {
  ok: true;
  model: string;
  reader: ReadableStreamDefaultReader<Uint8Array>;
  /** 赢家在出第一个 content 之前积累的 reasoning 文本 */
  reasoning: string;
  /** 赢家已经产出的第一段 content */
  firstContent: string;
  /** 赢家剩余 buffer（可能还有同一 chunk 的后续内容） */
  leftover: string;
} | { ok: false; model: string; err: string };

type ParsedChunk = { reasoning?: string; content?: string; model?: string };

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
      if ((row?.count || 0) >= limit) return json({ error: '今天提问次数用完啦，明天再来～' }, 429);
    } catch { /* D1 不可用时不拦住聊天 */ }

    let body: any;
    try { body = await request.json(); } catch { return json({ error: '请求格式不对' }, 400); }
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
    const wantWeb = body?.web !== false;

    const chosen = typeof body?.model === 'string' && MODELS.some((m) => m.id === body.model)
      ? body.model
      : String(env.AI_MODEL || MODELS[0].id);
    const order = [chosen, ...MODELS.map((m) => m.id).filter((id) => id !== chosen)];

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(out) {
        const send = (event: string, data: any) => {
          out.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        };
        const controllers: Record<string, AbortController> = {};
        try {
          let sysPrompt = system;

          // 1) 联网搜索
          if (wantWeb) {
            send('stage', { stage: 'searching' });
            try {
              const lastUser = [...messages].reverse().find((m) => m.role === 'user');
              const q = (lastUser?.content || '').trim();
              if (q) {
                const results = await webSearch(q);
                if (results.length) {
                  sysPrompt += '\n\n' + buildSearchContext(results);
                  send('stage', { stage: 'thinking', results, count: results.length });
                } else {
                  send('stage', { stage: 'thinking', results: [] });
                }
              } else {
                send('stage', { stage: 'thinking' });
              }
            } catch {
              send('stage', { stage: 'thinking' });
            }
          } else {
            send('stage', { stage: 'thinking' });
          }

          // 2) 并发打开三个模型的流，谁先产出第一段正文（content delta）就用谁；
          //    思考过程（reasoning）先缓存，赢家确定后一并发送。
          const fullMessages = [{ role: 'system', content: sysPrompt }, ...messages];
          let settled = false;

          const winner: Winner = await new Promise<Winner>((resolve) => {
            const finish = (r: Winner) => { if (!settled) { settled = true; resolve(r); } };
            let failed = 0;
            for (const m of order) {
              const ctrl = new AbortController();
              controllers[m] = ctrl;
              (async () => {
                try {
                  const upstream = await fetch(base + '/chat/completions', {
                    method: 'POST',
                    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.AI_API_KEY },
                    body: JSON.stringify({ model: m, messages: fullMessages, temperature: 0.7, max_tokens: maxTokens, stream: true }),
                    signal: AbortSignal.any([AbortSignal.timeout(50000), ctrl.signal]),
                  });
                  if (!upstream.ok || !upstream.body) {
                    failed++;
                    if (failed === order.length) finish({ ok: false, model: m, err: 'HTTP ' + upstream.status });
                    return;
                  }
                  const reader = upstream.body.getReader();
                  const dec = new TextDecoder();
                  let buf = '';
                  let reasoning = '';
                  for (;;) {
                    const { done, value } = await reader.read();
                    if (done) {
                      failed++;
                      if (failed === order.length) finish({ ok: false, model: m, err: 'no-content' });
                      return;
                    }
                    buf += dec.decode(value, { stream: true });
                    let idx;
                    while ((idx = buf.indexOf('\n')) >= 0) {
                      const line = buf.slice(0, idx).trim();
                      buf = buf.slice(idx + 1);
                      if (!line.startsWith('data:')) continue;
                      const payload = line.slice(5).trim();
                      if (payload === '[DONE]') continue;
                      try {
                        const j = JSON.parse(payload);
                        const delta = j?.choices?.[0]?.delta || {};
                        if (delta.reasoning_content) reasoning += delta.reasoning_content;
                        if (delta.content) {
                          finish({ ok: true, model: m, reader, reasoning, firstContent: delta.content, leftover: buf });
                          return;
                        }
                      } catch { /* 忽略解析失败的行 */ }
                    }
                  }
                } catch (e: any) {
                  failed++;
                  if (failed === order.length) finish({ ok: false, model: m, err: String(e?.message || e) });
                }
              })();
            }
          });

          if (!winner.ok) {
            Object.values(controllers).forEach((c) => { try { c.abort(); } catch {} });
            send('error', { error: 'AI 服务暂时不可用，请稍后再试', detail: String(winner.err || '').slice(0, 200) });
            out.close();
            return;
          }
          // 取消其它模型的请求，保留赢家的
          for (const [m, c] of Object.entries(controllers)) {
            if (m !== winner.model) { try { c.abort(); } catch {} }
          }

          // 先把赢家积累的思考过程发出去，再发第一段正文
          if (winner.reasoning) send('reasoning', { text: winner.reasoning });
          let reply = winner.firstContent;
          send('delta', { text: winner.firstContent });
          let usedModel = winner.model;

          // 读取 winner 的 SSE 流并转发
          const reader = winner.reader;
          const dec = new TextDecoder();
          let buf = winner.leftover || '';
          const consume = (chunk: Uint8Array | undefined) => {
            if (chunk) buf += dec.decode(chunk, { stream: true });
          };

          const flushLines = () => {
            let idx;
            while ((idx = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, idx).trim();
              buf = buf.slice(idx + 1);
              if (!line.startsWith('data:')) continue;
              const payload = line.slice(5).trim();
              if (payload === '[DONE]') continue;
              try {
                const j = JSON.parse(payload);
                const delta = j?.choices?.[0]?.delta || {};
                if (delta.reasoning_content) send('reasoning', { text: delta.reasoning_content });
                if (delta.content) { reply += delta.content; send('delta', { text: delta.content }); }
                if (j?.model) usedModel = j.model;
              } catch { /* 忽略解析失败的行 */ }
            }
          };

          flushLines();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            consume(value);
            flushLines();
          }

          if (!reply.trim()) {
            send('error', { error: 'AI 服务暂时不可用，请稍后再试', detail: 'empty reply' });
            out.close();
            return;
          }

          // 计数 +1
          try {
            await env.DB.prepare(
              'INSERT INTO ai_usage (ip, day, count) VALUES (?, ?, 1) ON CONFLICT(ip, day) DO UPDATE SET count = count + 1'
            ).bind(ipHash, today).run();
          } catch { /* ignore */ }

          send('done', { model: usedModel, ms: Date.now() - started });
          out.close();
        } catch (e: any) {
          try { send('error', { error: 'AI 出错了：' + (e?.message || '未知错误') }); out.close(); } catch {}
        } finally {
          Object.values(controllers).forEach((c) => { try { c.abort(); } catch {} });
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-store, max-age=0',
        'x-accel-buffering': 'no',
      },
    });
  } catch (e: any) {
    return json({ error: 'AI 出错了：' + (e?.message || '未知错误') }, 424);
  }
};

export const onRequestGet = async ({ env }: any) =>
  json({ configured: !!env.AI_API_KEY, models: MODELS, defaultModel: env.AI_MODEL || MODELS[0].id });
