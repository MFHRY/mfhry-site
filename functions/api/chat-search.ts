// 临时诊断：GET /api/chat-search?q=天气   返回 CF 抓取 Bing RSS 的原始诊断信息
export const onRequestGet = async ({ request }: any) => {
  const q = new URL(request.url).searchParams.get('q') || '北京天气';
  const enc = encodeURIComponent(q);
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
  const sources: [string, string][] = [
    ['bing-rss-www', `https://www.bing.com/search?q=${enc}&format=rss`],
    ['bing-rss-www-mkt', `https://www.bing.com/search?q=${enc}&format=rss&mkt=zh-CN&setlang=zh-CN`],
  ];
  const out: any[] = [];
  for (const [name, url] of sources) {
    const t0 = Date.now();
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': UA, accept: 'application/rss+xml, application/xml, text/xml' },
        redirect: 'follow',
        signal: AbortSignal.timeout(9000),
      });
      const t = await res.text();
      const items = t.split(/<item>/).slice(1);
      const titles: string[] = [];
      for (const it of items) {
        const m = it.match(/<title>([\s\S]*?)<\/title>/);
        if (m) titles.push(decodeEntities(m[1]).replace(/<!\[CDATA\[|\]\]>/g, '').trim());
      }
      out.push({ name, status: res.status, url: res.url, ms: Date.now() - t0, len: t.length, n: items.length, titles: titles.slice(0, 3), sample: t.slice(0, 200) });
    } catch (e: any) {
      out.push({ name, error: String(e?.message || e).slice(0, 120), ms: Date.now() - t0 });
    }
  }
  return new Response(JSON.stringify(out, null, 1), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

  function decodeEntities(s: string) {
    return s
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
      .replace(/&#\d+;/g, (m) => { const n = Number(m.slice(2, -1)); return n ? String.fromCharCode(n) : ''; });
  }
};
