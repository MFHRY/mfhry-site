export const onRequest: PagesFunction = async ({ request, next }) => {
  const response = await next();
  if (!response.headers.get('content-type')?.toLowerCase().includes('text/html')) return response;
  const script = '<script id="mfhry-device-performance" src="/device-performance.js" defer></script>';
  return new HTMLRewriter()
    .on('body', {
      element(body) {
        body.append(script, { html: true });
      },
    })
    .transform(response);
};
