using CefSharp.WinForms;

namespace Mfhry.Desktop;

internal static class AtmosphereEffects
{
    private const string Script = """
(() => {
  if (!window.__mfhryAtmosphere) {
    const root = document.documentElement;
    const body = document.body;
    const original = {
      background: body.style.background,
      color: body.style.backgroundColor,
      size: body.style.backgroundSize,
      attachment: body.style.backgroundAttachment,
      position: body.style.backgroundPosition,
      repeat: body.style.backgroundRepeat,
      transition: body.style.transition
    };
    const palettes = {
      dawn: ['#17131d', 'radial-gradient(ellipse at 18% 12%, rgba(255,164,112,.24), transparent 48%), radial-gradient(ellipse at 82% 78%, rgba(112,96,196,.20), transparent 52%), linear-gradient(145deg,#17131d,#101722)'],
      day: ['#0e1821', 'radial-gradient(ellipse at 20% 8%, rgba(89,178,255,.20), transparent 50%), radial-gradient(ellipse at 85% 82%, rgba(76,190,173,.13), transparent 48%), linear-gradient(145deg,#0e1821,#101b20)'],
      dusk: ['#1b1218', 'radial-gradient(ellipse at 14% 16%, rgba(255,126,89,.22), transparent 48%), radial-gradient(ellipse at 80% 72%, rgba(139,83,202,.22), transparent 52%), linear-gradient(145deg,#1b1218,#11131f)'],
      night: ['#080b13', 'radial-gradient(ellipse at 22% 10%, rgba(64,103,181,.16), transparent 50%), radial-gradient(ellipse at 84% 86%, rgba(46,119,124,.10), transparent 48%), linear-gradient(145deg,#080b13,#0b1019)']
    };
    let timer;
    const update = () => {
      const hour = new Date().getHours();
      const period = hour >= 5 && hour < 8 ? 'dawn' : (hour >= 8 && hour < 17 ? 'day' : (hour >= 17 && hour < 21 ? 'dusk' : 'night'));
      const [color, image] = palettes[period];
      root.dataset.mfhryAtmosphere = period;
      body.style.backgroundColor = color;
      body.style.backgroundImage = image;
      body.style.backgroundSize = 'cover';
      body.style.backgroundAttachment = 'fixed';
      body.style.backgroundPosition = 'center';
      body.style.backgroundRepeat = 'no-repeat';
      body.style.transition = 'background-color 1800ms ease';
    };
    const destroy = () => {
      clearInterval(timer);
      Object.assign(body.style, original);
      delete root.dataset.mfhryAtmosphere;
      delete window.__mfhryAtmosphere;
    };
    update();
    timer = setInterval(update, 60_000);
    addEventListener('focus', update);
    window.__mfhryAtmosphere = { update, destroy, getPeriod: () => root.dataset.mfhryAtmosphere };
  }
  window.__mfhryAtmosphere.update();
})();
""";

    public static Task ApplyAsync(ChromiumWebBrowser browser)
    {
        if (browser.IsDisposed || !browser.IsBrowserInitialized) return Task.CompletedTask;
        try
        {
            browser.GetBrowser().MainFrame.ExecuteJavaScriptAsync(Script, "about:blank", 1);
        }
        catch
        {
        }
        return Task.CompletedTask;
    }
}
