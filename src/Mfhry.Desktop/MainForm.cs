using CefSharp;
using CefSharp.Handler;
using CefSharp.WinForms;
using WinFormsLifeSpanHandler = CefSharp.WinForms.Handler.LifeSpanHandler;
using System.Diagnostics;

namespace Mfhry.Desktop;

public sealed class MainForm : Form
{
    private const string Home = "https://mfhry.store/";
    private readonly ChromiumWebBrowser browser = new(Home) { Dock = DockStyle.Fill };
    private readonly TextBox address = new() { BorderStyle = BorderStyle.None };
    private readonly Label status = new() { Dock = DockStyle.Bottom, Height = 26 };
    private readonly Button back = NavButton("←", "后退");
    private readonly Button forward = NavButton("→", "前进");
    private readonly Button reload = NavButton("↻", "刷新");
    private readonly Button modeButton = NavButton("听歌", "切换视觉模式");
    private ContextMenuStrip modeMenu = null!;
    private string currentMode = "music";
    private bool initialized;
    private bool fullScreen;
    private FormBorderStyle savedBorderStyle;
    private FormWindowState savedWindowState;
    private Rectangle savedBounds;

    public MainForm(bool debug)
    {
        Text = "MFHRY Desktop";
        Size = new Size(1440, 940);
        MinimumSize = new Size(900, 600);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(12, 14, 13);
        ForeColor = Color.FromArgb(239, 241, 235);
        Font = new Font("Segoe UI", 10F);
        AutoScaleMode = AutoScaleMode.Dpi;
        KeyPreview = true;

        var top = new Panel { Dock = DockStyle.Top, Height = 58, Padding = new Padding(10, 9, 10, 9), BackColor = Color.FromArgb(19, 23, 20) };
        back.Location = new Point(10, 10); back.Size = new Size(38, 36);
        forward.Location = new Point(52, 10); forward.Size = new Size(38, 36);
        reload.Location = new Point(94, 10); reload.Size = new Size(38, 36);
        var home = NavButton("M", "首页"); home.Location = new Point(138, 10); home.Size = new Size(38, 36); home.Click += (_, _) => ActivateMode("office");
        var music = NavButton("♫", "音乐"); music.Location = new Point(182, 10); music.Size = new Size(38, 36); music.Click += (_, _) => ActivateMode("music");
        var games = NavButton("◆", "小游戏"); games.Location = new Point(224, 10); games.Size = new Size(38, 36); games.Click += (_, _) => ActivateMode("game");
        var account = NavButton("◎", "账户登录"); account.Location = new Point(268, 10); account.Size = new Size(38, 36); account.Click += (_, _) => { SetMode("office"); Navigate(Home + "login"); };
        var full = NavButton("⛶", "全屏 F11"); full.Location = new Point(312, 10); full.Size = new Size(38, 36); full.Click += (_, _) => ToggleFullScreen();
        modeButton.Location = new Point(356, 10); modeButton.Size = new Size(74, 36); modeButton.Font = new Font("Segoe UI", 9F);

        var addressPanel = new Panel { Location = new Point(440, 9), Anchor = AnchorStyles.Left | AnchorStyles.Right | AnchorStyles.Top, Height = 38, BackColor = Color.FromArgb(31, 36, 32) };
        address.Dock = DockStyle.Fill; address.BackColor = addressPanel.BackColor; address.ForeColor = Color.FromArgb(207, 215, 207); address.Font = new Font("Segoe UI", 10F); address.Multiline = false;
        address.KeyDown += (_, e) => { if (e.KeyCode == Keys.Enter) { e.Handled = true; e.SuppressKeyPress = true; Navigate(address.Text); } };
        addressPanel.Controls.Add(address);
        var bar = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 1 }; bar.Controls.Add(addressPanel, 0, 0);
        top.Controls.AddRange([back, forward, reload, home, music, games, account, full, modeButton, bar]);
        modeMenu = CreateModeMenu();
        modeButton.Click += (_, _) => modeMenu.Show(modeButton, new Point(0, modeButton.Height));
        status.Text = "正在启动 MFHRY…"; status.TextAlign = ContentAlignment.MiddleLeft; status.Padding = new Padding(12, 0, 0, 0); status.BackColor = Color.FromArgb(19, 23, 20); status.ForeColor = Color.FromArgb(146, 158, 149);
        Controls.Add(browser); Controls.Add(status); Controls.Add(top);
        back.Click += (_, _) => { if (initialized && browser.CanGoBack) browser.Back(); };
        forward.Click += (_, _) => { if (initialized && browser.CanGoForward) browser.Forward(); };
        reload.Click += (_, _) => { if (initialized) browser.Reload(); };
        KeyDown += (_, e) =>
        {
            if (e.KeyCode == Keys.F11) { e.Handled = true; ToggleFullScreen(); return; }
            if (!e.Control) return;
            var mode = e.KeyCode switch { Keys.D1 => "music", Keys.D2 => "game", Keys.D3 => "immersive", Keys.D4 => "office", _ => null };
            if (mode is not null) { e.Handled = true; e.SuppressKeyPress = true; ActivateMode(mode); }
        };

        browser.LifeSpanHandler = new ExternalPopupHandler(OpenTrustedUrl);
        browser.DownloadHandler = new DownloadStatusHandler(message => status.Text = message);
        browser.IsBrowserInitializedChanged += (_, _) =>
        {
            initialized = browser.IsBrowserInitialized;
            status.Text = initialized ? "正在连接 mfhry.store…" : "浏览器进程已停止";
            if (initialized && debug) browser.ShowDevTools();
        };
        browser.AddressChanged += (_, e) => address.Text = e.Address;
        browser.LoadingStateChanged += (_, e) =>
        {
            if (!e.IsLoading)
            {
                back.Enabled = browser.CanGoBack;
                forward.Enabled = browser.CanGoForward;
            }
        };
        browser.FrameLoadEnd += async (_, e) =>
        {
            if (!e.Frame.IsMain) return;
            var isMusicPage = Uri.TryCreate(e.Url, UriKind.Absolute, out var pageUri)
                && pageUri.AbsolutePath.StartsWith("/music", StringComparison.OrdinalIgnoreCase);
            if (!isMusicPage) await AtmosphereEffects.ApplyAsync(browser);
            if (e.HttpStatusCode is >= 200 and < 400)
                status.Text = "已连接 · MFHRY Desktop";
        };
        browser.LoadError += (_, e) =>
        {
            if (e.Frame.IsMain) status.Text = $"页面加载失败（{e.ErrorCode}），请检查网络";
        };
        FormClosed += (_, _) => { modeMenu.Dispose(); browser.Dispose(); };
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        var mode = keyData switch
        {
            Keys.Control | Keys.D1 => "music",
            Keys.Control | Keys.D2 => "game",
            Keys.Control | Keys.D3 => "immersive",
            Keys.Control | Keys.D4 => "office",
            _ => null
        };
        if (mode is not null)
        {
            ActivateMode(mode);
            return true;
        }
        if (keyData == Keys.F11)
        {
            ToggleFullScreen();
            return true;
        }
        return base.ProcessCmdKey(ref msg, keyData);
    }

    private static Button NavButton(string text, string tooltip) => new()
    {
        Text = text,
        FlatStyle = FlatStyle.Flat,
        FlatAppearance = { BorderSize = 0, MouseOverBackColor = Color.FromArgb(42, 51, 43), MouseDownBackColor = Color.FromArgb(57, 71, 59) },
        BackColor = Color.Transparent,
        ForeColor = Color.FromArgb(204, 216, 205),
        Font = new Font("Segoe UI", 13F, text.Length > 2 ? FontStyle.Regular : FontStyle.Bold),
        Cursor = Cursors.Hand,
        AccessibleName = tooltip,
        TabStop = false,
    };

    private ContextMenuStrip CreateModeMenu()
    {
        var menu = new ContextMenuStrip { Renderer = new ModeMenuRenderer(), ShowImageMargin = false, Font = new Font("Segoe UI", 10F) };
        var modes = new[] { ("music", "听歌模式  Ctrl+1"), ("game", "游戏模式  Ctrl+2"), ("immersive", "沉浸模式  Ctrl+3"), ("office", "办公模式  Ctrl+4") };
        foreach (var (mode, label) in modes)
        {
            var item = new ToolStripMenuItem(label) { Tag = mode, Checked = mode == currentMode };
            item.Click += (_, _) => ActivateMode((string)item.Tag!);
            menu.Items.Add(item);
        }
        return menu;
    }

    private void SetMode(string mode)
    {
        var previousMode = currentMode;
        currentMode = mode;
        modeButton.Text = mode switch { "music" => "听歌", "game" => "游戏", "immersive" => "沉浸", _ => "办公" };
        foreach (var item in modeMenu.Items.OfType<ToolStripMenuItem>()) item.Checked = (string?)item.Tag == mode;
        if (mode == "immersive" && !fullScreen) ToggleFullScreen();
        else if (mode != "immersive" && previousMode == "immersive" && fullScreen) ToggleFullScreen();
        status.Text = mode switch { "music" => "听歌模式 · 背景随本机时间自动切换", "game" => "游戏模式 · 背景随本机时间自动切换", "immersive" => "沉浸模式 · 全屏背景随本机时间切换", _ => "办公模式 · 背景随本机时间自动切换" };
    }

    private void ActivateMode(string mode)
    {
        SetMode(mode);
        var target = mode switch
        {
            "music" => Home + "music",
            "game" => Home + "games",
            "immersive" => Home + "music",
            _ => Home
        };
        Navigate(target);
    }

    private void Navigate(string target)
    {
        if (!initialized) return;
        if (!Uri.TryCreate(target, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
        {
            status.Text = "地址无效";
            return;
        }
        browser.LoadUrl(uri.AbsoluteUri);
    }

    private void ToggleFullScreen()
    {
        if (!fullScreen)
        {
            savedBorderStyle = FormBorderStyle; savedWindowState = WindowState; savedBounds = Bounds;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Maximized;
            Controls.OfType<Panel>().Where(panel => panel.Dock == DockStyle.Top).Single().Visible = false;
            status.Visible = false;
            fullScreen = true;
        }
        else
        {
            Controls.OfType<Panel>().Where(panel => panel.Dock == DockStyle.Top).Single().Visible = true;
            status.Visible = true;
            FormBorderStyle = savedBorderStyle; WindowState = savedWindowState; Bounds = savedBounds;
            fullScreen = false;
        }
    }

    private static void OpenTrustedUrl(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")) return;
        Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
    }

    private sealed class ModeMenuRenderer : ToolStripRenderer
    {
        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
        {
            using var brush = new SolidBrush(Color.FromArgb(24, 30, 26));
            e.Graphics.FillRectangle(brush, e.AffectedBounds);
        }

        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            if (!e.Item.Selected) return;
            using var brush = new SolidBrush(Color.FromArgb(55, 70, 49));
            e.Graphics.FillRectangle(brush, new Rectangle(Point.Empty, e.Item.Size));
        }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            e.TextColor = e.Item.Selected ? Color.FromArgb(222, 255, 157) : Color.FromArgb(217, 228, 218);
            base.OnRenderItemText(e);
        }
    }

    private sealed class ExternalPopupHandler(Action<string> openExternal) : WinFormsLifeSpanHandler(null)
    {
        protected override bool OnBeforePopup(CefSharp.IWebBrowser chromiumWebBrowser, CefSharp.IBrowser browser, CefSharp.IFrame frame, string targetUrl, string targetFrameName, CefSharp.WindowOpenDisposition targetDisposition, bool userGesture, CefSharp.IPopupFeatures popupFeatures, CefSharp.IWindowInfo windowInfo, CefSharp.IBrowserSettings browserSettings, ref bool noJavascriptAccess, out CefSharp.IWebBrowser newBrowser)
        {
            noJavascriptAccess = true;
            newBrowser = null!;
            if (Uri.TryCreate(targetUrl, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https") openExternal(uri.AbsoluteUri);
            return true;
        }
    }

    private sealed class DownloadStatusHandler(Action<string> report) : DownloadHandler
    {
        protected override void OnDownloadUpdated(IWebBrowser chromiumWebBrowser, IBrowser browser, DownloadItem downloadItem, IDownloadItemCallback callback)
        {
            if (downloadItem.IsComplete) report("下载完成：" + downloadItem.SuggestedFileName);
            else if (downloadItem.IsCancelled || downloadItem.IsInterrupted) report("下载未完成：" + downloadItem.SuggestedFileName);
            else if (downloadItem.IsInProgress && downloadItem.TotalBytes > 0)
                report($"正在下载 {downloadItem.SuggestedFileName} · {downloadItem.ReceivedBytes * 100 / downloadItem.TotalBytes}%");
        }
    }
}
