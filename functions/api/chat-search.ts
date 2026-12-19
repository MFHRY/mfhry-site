// 临时诊断：GET /api/chat-search?q=天气   返回 CF 抓取 Bing RSS 的状态与首条标题
export const onRequestGet = async ({ request }: any) => {
  const q = new URL(request.url).searchParams.get('q') || '北京天气';
  const enc = encodeURIComponent(q);
  const out: any[] = [];
  for (const [name, url] of [
    ['bing-rss-www', `https://www.bing.com/search?q=${enc}&format=rss`],
    ['bing-rss-www-mkt', `https://www.bing.com/search?q=${enc}&format=rss&mkt=zh-CN&setlang=zh-CN`],
    ['bing-rss-cn', `https://cn.bing.com/search?q=${enc}&format=rss`],
  ] as [string, string][]) {
    const t0 = Date.now();
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36', accept: 'application/rss+xml, application/xml, text/xml' },
        redirect: 'follow',
        signal: AbortSignal.timeout(9000),
      });
      const t = await res.text();
      const channelTitle = (t.match(/<channel>[\s\S]*?<title>([\s\S]*?)<\/title>/) || [])[1] || '';
      const items = t.split(/<item>/).slice(1);
      const firstTitle = items[0] ? (items[0].match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '' : '';
      out.push({ name, status: res.status, url: res.url, ms: Date.now() - t0, len: t.length, channelTitle, firstTitle, n: items.length, sample: t.slice(0, 200) });
    } catch (e: any) {
      out.push({ name, error: String(e?.message || e).slice(0, 120), ms: Date.now() - t0 });
    }
  }
  return new Response(JSON.stringify(out, null, 1), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
};
