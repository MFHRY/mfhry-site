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
const SEARCH_RESULTS = 45;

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

// 生成匹配关键词：拉丁词按空格拆；中文整词 + 相邻二字组合（bigram）
function queryKeywords(query: string): string[] {
  const kws: string[] = [];
  for (const w of toSearchQuery(query).split(/\s+/)) {
    if (!w) continue;
    if (/[\u4e00-\u9fff]/.test(w)) {
      if (w.length >= 2 && !kws.includes(w)) kws.push(w);
      for (let i = 0; i + 2 <= w.length; i++) {
        const bg = w.slice(i, i + 2);
        if (!kws.includes(bg)) kws.push(bg);
      }
    } else if (w.length >= 2) {
      kws.push(w.toLowerCase());
    }
  }
  return kws;
}

// 过滤掉与问题无关的结果，并按关键词命中数从高到低排序
function filterRelevant(query: string, results: SearchResult[]): SearchResult[] {
  const kws = queryKeywords(query);
  if (!kws.length) return results;
  const scored: { r: SearchResult; score: number }[] = [];
  for (const r of results) {
    const title = r.title.toLowerCase();
    const blob = (r.title + ' ' + r.snippet).toLowerCase();
    let score = 0;
    let titleHit = false;
    for (const k of kws) {
      if (blob.includes(k)) score++;
      if (title.includes(k)) titleHit = true;
    }
    if (titleHit && score >= 1) scored.push({ r, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((x) => x.r);
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

// ---------- 搜索源（多源并发竞速，单个源不可用时其余源兜底） ----------

// 源 1/2：Bing RSS（两个地区参数，从 CF 边缘可访问但会间歇限流；first 翻页）
async function bingRss(q: string, mkt: string, first: number): Promise<SearchResult[]> {
  try {
    const page = first > 1 ? '&first=' + first : '';
    const res = await fetch('https://www.bing.com/search?q=' + encodeURIComponent(q) + '&format=rss' + mkt + page, {
      headers: { 'user-agent': UA, accept: 'application/rss+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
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
    return out;
  } catch {
    return [];
  }
}

// DDG 链接还原（html/lite 版的链接多为 /l/?uddg=<urlencode> 跳转）
function ddgDecodeUrl(href: string) {
  let u = decodeEntities(href.trim());
  if (u.startsWith('//')) u = 'https:' + u;
  const m = u.match(/[?&]uddg=([^&]+)/);
  if (m) { try { u = decodeURIComponent(m[1]); } catch { /* keep */ } }
  return u;
}

// 源 3：DuckDuckGo HTML 版（s 参数翻页）
async function ddgHtml(q: string, s: number): Promise<SearchResult[]> {
  try {
    const page = s > 0 ? '&s=' + s : '';
    const res = await fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q) + page, {
      headers: { 'user-agent': UA, accept: 'text/html' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const out: SearchResult[] = [];
    const re = /<a\s([^>]*class=["'][^"']*result__a[^"']*["'][^>]*)>([\s\S]*?)<\/a>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) && out.length < SEARCH_RESULTS) {
      const href = (m[1].match(/href="([^"]+)"/) || [])[1] || '';
      const url = ddgDecodeUrl(href);
      if (!/^https?:\/\//.test(url) || /(^|\.)duckduckgo\.com/.test(url)) continue;
      const title = stripTags(m[2]);
      if (!title) continue;
      const rest = html.slice(re.lastIndex, re.lastIndex + 1500);
      const sn = rest.match(/class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/);
      const snippet = sn ? stripTags(sn[1]).slice(0, 300) : '';
      out.push({ title, url, snippet });
    }
    return out;
  } catch {
    return [];
  }
}

// 源 4：DuckDuckGo Lite 版（表格结构最简单，反爬最少；s 参数翻页）
async function ddgLite(q: string, s: number): Promise<SearchResult[]> {
  try {
    const page = s > 0 ? '&s=' + s : '';
    const res = await fetch('https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(q) + page, {
      headers: { 'user-agent': UA, accept: 'text/html' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const out: SearchResult[] = [];
    const re = /<a\s([^>]*class=["']result-link["'][^>]*)>([\s\S]*?)<\/a>/g;
    const titles: { url: string; title: string }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) && titles.length < SEARCH_RESULTS + 3) {
      const href = (m[1].match(/href="([^"]+)"/) || [])[1] || '';
      const url = ddgDecodeUrl(href);
      const title = stripTags(m[2]);
      if (title && /^https?:\/\//.test(url) && !/(^|\.)duckduckgo\.com/.test(url)) titles.push({ url, title });
    }
    const snips: string[] = [];
    const rs = /<td[^>]*class=["']result-snippet["'][^>]*>([\s\S]*?)<\/td>/g;
    let s: RegExpExecArray | null;
    while ((s = rs.exec(html))) snips.push(stripTags(s[1]).slice(0, 300));
    for (let i = 0; i < titles.length && out.length < SEARCH_RESULTS; i++) {
      out.push({ title: titles[i].title, url: titles[i].url, snippet: snips[i] || '' });
    }
    return out;
  } catch {
    return [];
  }
}

// ---------- 搜索结果 D1 缓存（命中后不重复请求搜索源，避免限流） ----------
const CACHE_TTL_OK = 6 * 3600 * 1000; // 有结果缓存 6 小时
const CACHE_TTL_EMPTY = 30 * 60 * 1000; // 空结果缓存 30 分钟

async function searchCacheGet(env: any, key: string): Promise<SearchResult[] | null> {
  if (!env?.DB) return null;
  try {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS search_cache (k TEXT PRIMARY KEY, results TEXT, created_at INTEGER)').run();
    const row: any = await env.DB.prepare('SELECT results, created_at FROM search_cache WHERE k = ?').bind(key).first();
    if (!row) return null;
    const age = Date.now() - Number(row.created_at || 0);
    const parsed = JSON.parse(row.results || '[]');
    if (Array.isArray(parsed) && (parsed.length ? age < CACHE_TTL_OK : age < CACHE_TTL_EMPTY)) return parsed;
  } catch { /* D1 不可用就直接搜 */ }
  return null;
}

async function searchCachePut(env: any, key: string, results: SearchResult[]) {
  if (!env?.DB) return;
  try {
    await env.DB.prepare('INSERT OR REPLACE INTO search_cache (k, results, created_at) VALUES (?, ?, ?)')
      .bind(key, JSON.stringify(results), Date.now())
      .run();
  } catch { /* ignore */ }
}

// 主入口：4 源并发 → 相关性过滤取最优 → 都不行就用原始结果兜底 → 写缓存
let lastSearchDebug: any = null;
async function webSearch(env: any, query: string): Promise<SearchResult[]> {
  const q = toSearchQuery(query) || query.trim().slice(0, 80);
  if (!q) return [];
  const cacheKey = 'v2:q:' + q.toLowerCase();
  const cached = await searchCacheGet(env, cacheKey);
  if (cached) return cached;

  // 4 源 × 前 2 页 = 8 路并发，合并去重后最多取 45 条
  const [b1, b2, dh1, dl1, b1p2, b2p2, dh2, dl2] = await Promise.all([
    bingRss(q, '', 1),
    bingRss(q, '&mkt=zh-CN&setlang=zh-CN', 1),
    ddgHtml(q, 0),
    ddgLite(q, 0),
    bingRss(q, '', 11),
    bingRss(q, '&mkt=zh-CN&setlang=zh-CN', 11),
    ddgHtml(q, 30),
    ddgLite(q, 30),
  ]);
  const merged: SearchResult[] = [];
  const seen = new Set<string>();
  for (const r of [...b1, ...b1p2, ...b2, ...b2p2, ...dh1, ...dh2, ...dl1, ...dl2]) {
    const k = r.url.replace(/\/+$/, '').toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(r);
  }

  // 相关性过滤后最多取 45 条
  const rel = filterRelevant(query, merged);
  let out: SearchResult[];
  if (rel.length >= 2) {
    out = rel.slice(0, SEARCH_RESULTS);
  } else {
    // 全被过滤：宁可返回空（模型会如实说没搜到），也不把垃圾结果喂给模型
    out = [];
  }
  lastSearchDebug = { b1: b1.length, b2: b2.length, dh1: dh1.length, dh2: dh2.length, dl1: dl1.length, dl2: dl2.length, merged: merged.length, rel: rel.length, out: out.length };
  await searchCachePut(env, cacheKey, out);
  return out;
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
                const results = await webSearch(env, q);
                if (results.length) {
                  sysPrompt += '\n\n' + buildSearchContext(results);
                  send('stage', { stage: 'thinking', results, count: results.length, debug: lastSearchDebug });
                } else {
                  send('stage', { stage: 'thinking', results: [], debug: lastSearchDebug });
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
