// 调试用：GET /api/chat-search?q=...  测试多个搜索源在 CF 边缘的可达性
export const onRequestGet = async ({ request }: any) => {
  const q = new URL(request.url).searchParams.get('q') || '今天北京天气';
  const enc = encodeURIComponent(q);
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
  const sources: [string, string, (t: string) => number][] = [
    ['bing-rss', `https://www.bing.com/search?q=${enc}&format=rss`, (t) => (t.match(/<item>/g) || []).length],
    ['bing-cn-rss', `https://cn.bing.com/search?q=${enc}&format=rss`, (t) => (t.match(/<item>/g) || []).length],
    ['sogou', `https://www.sogou.com/web?query=${enc}`, (t) => (t.match(/<h3/g) || []).length],
    ['baidu', `https://www.baidu.com/s?wd=${enc}`, (t) => (t.match(/<h3/g) || []).length],
    ['ddg-lite', `https://lite.duckduckgo.com/lite/?q=${enc}`, (t) => (t.match(/result-link/g) || []).length],
    ['ddg-html', `https://html.duckduckgo.com/html/?q=${enc}`, (t) => (t.match(/result__a/g) || []).length],
    ['brave', `https://search.brave.com/search?q=${enc}`, (t) => (t.match(/snippet/g) || []).length],
  ];
  const out: any[] = [];
  await Promise.all(
    sources.map(async ([name, url, count]) => {
      const t0 = Date.now();
      try {
        const res = await fetch(url, {
          headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/json,application/rss+xml' },
          redirect: 'follow',
          signal: AbortSignal.timeout(8000),
        });
        const text = await res.text();
        out.push({ name, status: res.status, url: res.url, ms: Date.now() - t0, len: text.length, hits: count(text), sample: text.slice(0, 150) });
      } catch (e: any) {
        out.push({ name, error: String(e?.message || e).slice(0, 100), ms: Date.now() - t0 });
      }
    })
  );
  return new Response(JSON.stringify(out, null, 1), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
};
