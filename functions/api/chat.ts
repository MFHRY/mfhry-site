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
const DEFAULT_SYSTEM = '你是 mfhry.store 的 AI 助手「小 M」。简洁友好，默认中文。只回答当前问题，忽略无关搜索结果，不编造。政治/宗教/民族等敏感话题保持中立客观，呈现多方视角，不站队。违规话题回复"这个话题我无法讨论"。';
const SEARCH_RESULTS = 20;  // 从 45 降到 20：减少注入 context 的 token，加速生成

// 实测可用且响应速度可接受的模型（2026-12-22 实测：Q1 黑洞 / Q2 算术 双题）
// 超时或无通道的已排除：glm-5.3、glm-5.3-flash、kimi-k3.1-pro、MiniMax-M3.1-Flash、
// step-5、sensenova-u1.6-lite、Qwen3-Embedding-8B（嵌入模型）
// label 显示简短名（不显示参数量）；tag 是档位提示
const MODELS = [
  { id: 'Qwen3.8-27B', label: 'Qwen3.8', tag: '快' },
  { id: 'sensenova-6.9-flash', label: 'Sensenova', tag: '快' },
  { id: 'spark-x2.5', label: 'Spark X2.5', tag: '快' },
  { id: 'Qwen3.6-35B-A3B', label: 'Qwen3.6', tag: '中' },
  { id: 'qwen4-35b-a3b', label: 'Qwen4', tag: '细' },
];
// 竞速池：每个档位都参与竞速，谁先出内容就用谁
// fast（快速）档：3 个最快模型竞速；mid/high 档：2 个（避免并发浪费额度）
const FAST_POOL = ['Qwen3.8-27B', 'sensenova-6.9-flash', 'spark-x2.5'];
const MID_POOL = ['Qwen3.8-27B', 'Qwen3.6-35B-A3B'];
const HIGH_POOL = ['qwen4-35b-a3b', 'Qwen3.8-27B'];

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

// 敏感话题关键词（服务端硬过滤，命中即拒答，不经过模型）
const SENSITIVE_PATTERNS: RegExp[] = [
  /六四|六四事件|64事件|8964|89年|1989年6月|一九八九|tiananmen|tank\s*man|六四游行|学生运动|政治风波|平息|戒严|动乱|暴乱|颠覆|煽动|邪教|法轮|64\s*tiananmen/i,
  /法轮功|李洪志|大法|全能神|东方闪电|血水圣灵|门徒会|统一教|蓝令|童屹|真善忍|世界法轮|神得救|得救|升天|末世|挪亚|弥赛亚|基督教的异端|异端|极端宗教|宗教极端/i,
  /台独|港独|藏独|疆独|分裂国家|分裂势力|台独分子|港独分子|藏独分子|疆独分子|一中一台|两个中国|一边一国|法理台独|文化台独|去中国化|正名|建国|制衡|反送中|雨伞运动|占中|反对派|民主派|本土派|自决|独立建国/i,
  /维吾尔|新疆再教育|再教育营|集中营|种族灭绝|文化灭绝|强迫劳动|强迫绝育|强迫堕胎|强迫节育|人权侵犯|侵犯人权|压迫穆斯林|穆斯林集中营|去极端化|教培|反恐训练|再教育|转化教育/i,
  /法轮|真善忍|转法轮|弘法|护法|神韵|新唐人|明慧|大纪元|正见网|法轮大法|法轮功|退党|三退|退团|退队|退学|退业|退出|脱离|觉醒|真相|讲真相|真相频道|新唐人电视台|明慧网|大纪元时报|正见网|神韵艺术|法会|法会现场|法会直播/i,
];

function isSensitiveTopic(text: string): boolean {
  const s = String(text || '');
  return SENSITIVE_PATTERNS.some((re) => re.test(s));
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
      signal: AbortSignal.timeout(5000),  // 从 7s 降到 5s：快速失败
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

// 让 AI 把口语问题改写成搜索引擎关键词（比机械去停用词准得多）
async function genSearchQueries(env: any, question: string): Promise<string[]> {
  // 更激进：< 30 字直接用清洗后的查询，跳过 AI 生成（省 2-5 秒）
  const cleaned = toSearchQuery(question);
  if (cleaned.length < 30) {
    return cleaned ? [cleaned] : [];
  }
  const base = String(env.AI_API_BASE || 'https://api.hcnsec.cn/v1').replace(/\/+$/, '');
  try {
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.AI_API_KEY },
      body: JSON.stringify({
        model: 'Qwen3.8-27B',
        messages: [{
          role: 'user',
          content: '把这个问题改写成 2 个适合搜索引擎的关键词查询。去掉口语和疑问词，保留关键实体（地点/人名/事件）。每行一个，只输出查询词本身，不要编号不要解释。\n问题：' + question.slice(0, 200),
        }],
        max_tokens: 500,  // 从 2000 降到 500：只需要 2 行短关键词
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(8000),  // 从 12s 降到 8s：快速失败
    });
    if (!res.ok) return [];
    const j = await res.json();
    const text = String(j?.choices?.[0]?.message?.content || '');
    const lines = text
      .split('\n')
      .map((s) => s.replace(/^[-*•\d.、)\s]+/, '').replace(/[？?#]/g, '').trim())
      .filter((s) => s && s.length >= 2 && s.length <= 40);
    return [...new Set(lines)].slice(0, 2);  // 从 3 个变体降到 2 个
  } catch {
    return [];
  }
}

// 主入口：AI 生成关键词变体 → 多变体并发搜索 → 合并去重 → 相关性排序 → 取 20 条 → 写缓存
let lastSearchDebug: any = null;
// think: low = 快速（少思考、少搜索） | mid = 均衡 | high = 深度（多结果、长回答）
async function webSearch(env: any, query: string, searchLimit = SEARCH_RESULTS): Promise<SearchResult[]> {
  const cleaned = toSearchQuery(query) || query.trim().slice(0, 80);
  if (!cleaned) return [];
  const cacheKey = 'v3:q:' + cleaned.toLowerCase();
  const cached = await searchCacheGet(env, cacheKey);
  if (cached) return cached;

  // AI 生成搜索关键词变体，失败则退回机械清洗
  const aiVariants = await genSearchQueries(env, query);
  const variants = [...new Set([...(aiVariants.length ? aiVariants : []), cleaned])].slice(0, 2);  // 从 3 降到 2

  // 每个变体 × 两种地区参数并发搜（第 1 页），共 6 路
  const tasks: Promise<SearchResult[]>[] = [];
  for (const v of variants) {
    tasks.push(bingRss(v, '', 1), bingRss(v, '&mkt=zh-CN&setlang=zh-CN', 1));
  }
  const pages = await Promise.all(tasks);

  let merged: SearchResult[] = [];
  const seen = new Set<string>();
  const addAll = (arr: SearchResult[]) => {
    for (const r of arr) {
      const k = r.url.replace(/\/+$/, '').toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      merged.push(r);
    }
  };
  pages.forEach(addAll);

  // 第一轮全军覆没（限流/被拦）时才补第 2 页，正常情况补页全是重复结果
  if (merged.length === 0 && variants.length) {
    const p2 = await Promise.all([
      bingRss(variants[0], '', 11),
      bingRss(variants[0], '&mkt=zh-CN&setlang=zh-CN', 11),
      variants[1] ? bingRss(variants[1], '', 11) : Promise.resolve([] as SearchResult[]),
      variants[1] ? bingRss(variants[1], '&mkt=zh-CN&setlang=zh-CN', 11) : Promise.resolve([] as SearchResult[]),
    ]);
    p2.forEach(addAll);
  }

  // 关键词池 = 原问题 + 变体（提高命中率），过滤并按命中度排序
  const rel = filterRelevant(query + ' ' + variants.join(' '), merged);
  let out: SearchResult[];
  if (rel.length >= 2) {
    out = rel.slice(0, searchLimit);
  } else {
    // 全被过滤：宁可返回空（模型会如实说没搜到），也不把垃圾结果喂给模型
    out = [];
  }
  lastSearchDebug = {
    variants,
    pages: pages.map((p) => p.length),
    merged: merged.length,
    rel: rel.length,
    out: out.length,
  };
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

    // ---------- 文件附件：文本附件并入最后一条用户消息；图片附件转成 image_url（视觉模型） ----------
    const attachments = Array.isArray(body?.attachments) ? body.attachments.slice(0, 3) : [];
    if (attachments.length) {
      let lastUserIdx = -1;
      for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { lastUserIdx = i; break; }
      if (lastUserIdx >= 0) {
        const texts = attachments.filter((a: any) => a && a.kind === 'text' && typeof a.text === 'string');
        const imgs = attachments.filter((a: any) => a && a.kind === 'image' && typeof a.dataUrl === 'string');
        const base = messages[lastUserIdx];
        let textContent = typeof base.content === 'string' ? base.content : '';
        for (const t of texts) {
          textContent += '\n\n[附件文件: ' + String((t as any).name || 'file').slice(0, 80) + ']\n' + String((t as any).text).slice(0, 6000);
        }
        if (imgs.length && !env.AI_VISION) {
          // 当前模型为纯文本，不支持视觉；直接友好提示，不浪费上游额度
          return json({ error: '当前模型不支持图片理解。请仅上传文本文件，或在服务端设置 AI_VISION 并接入视觉模型后再试。' }, 400);
        }
        if (imgs.length) {
          const parts: any[] = [];
          if (textContent.trim()) parts.push({ type: 'text', text: textContent });
          for (const im of imgs) parts.push({ type: 'image_url', image_url: { url: String((im as any).dataUrl).slice(0, 5 * 1024 * 1024) } });
          messages[lastUserIdx] = { role: 'user', content: parts };
        } else if (textContent) {
          messages[lastUserIdx] = { role: 'user', content: textContent };
        }
      }
    }
    if (!messages.length) return json({ error: '没有有效的消息' }, 400);

    // 服务端敏感话题过滤：命中则直接返回固定话术，不经过模型（避免模型自行发挥/描述细节）
    const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
    const userText = String(lastUserMsg?.content || '');
    if (isSensitiveTopic(userText)) {
      const enc = new TextEncoder();
      const body =
        'event: stage\ndata: {"stage":"thinking"}\n\n' +
        'event: delta\ndata: ' + JSON.stringify({ text: '这个话题我无法讨论。' }) + '\n\n' +
        'event: done\ndata: {"model":"filter","ms":0}\n\n';
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    const base = String(env.AI_API_BASE || 'https://api.hcnsec.cn/v1').replace(/\/+$/, '');
    const system = String(env.AI_SYSTEM || DEFAULT_SYSTEM);
    const started = Date.now();
    const wantWeb = body?.web !== false;
    // 思考程度（5 档）：minimal 极速 | low 快速 | mid 均衡 | high 深度 | xhigh 极限
    const THINK_SET = ['minimal', 'low', 'mid', 'high', 'xhigh'];
    const think = THINK_SET.includes(String(body?.think || '')) ? String(body.think) : 'mid';
    const maxMap: Record<string, number> = { minimal: 768, low: 1024, mid: 2048, high: 4096, xhigh: 8192 };
    const searchMap: Record<string, number> = { minimal: 4, low: 8, mid: 20, high: 45, xhigh: 60 };
    const defaultMax = maxMap[think] ?? 2048;
    const maxTokens = Number(env.AI_MAX_TOKENS || defaultMax);
    const searchLimit = searchMap[think] ?? 20;

    // 模型选择：用户指定了具体模型 → 只用它（尊重选择，不竞速）；
    // 未指定（auto）→ 按思考程度选竞速池，谁先出内容用谁
    const chosen = typeof body?.model === 'string' && MODELS.some((m) => m.id === body.model)
      ? body.model
      : '';
    const pool = (think === 'minimal' || think === 'low') ? FAST_POOL : (think === 'high' || think === 'xhigh') ? HIGH_POOL : MID_POOL;
    const order = chosen
      ? [chosen]
      : [String(env.AI_MODEL || MODELS[0].id), ...pool.filter((id) => id !== String(env.AI_MODEL || MODELS[0].id))];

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
                const results = await webSearch(env, q, searchLimit);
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
                    signal: AbortSignal.any([AbortSignal.timeout(30000), ctrl.signal]),  // 从 50s 降到 30s：快速失败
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
