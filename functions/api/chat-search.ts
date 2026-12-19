// 调试用：GET /api/chat-search?q=...  返回 CF 边缘抓取 Bing 的原始诊断信息
export const onRequestGet = async ({ request }: any) => {
  const q = new URL(request.url).searchParams.get('q') || '今天北京天气';
  const url = 'https://cn.bing.com/search?q=' + encodeURIComponent(q);
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'zh-CN,zh;q=0.9',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(9000),
    });
    const html = await res.text();
    const out = {
      ok: res.ok,
      status: res.status,
      finalUrl: res.url,
      ms: Date.now() - t0,
      len: html.length,
      bAlgo: (html.match(/b_algo/g) || []).length,
      h2: (html.match(/<h2/g) || []).length,
      title: (html.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '',
      snippet: html.slice(0, 400),
    };
    return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: String(e?.message || e), ms: Date.now() - t0 }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  }
};
