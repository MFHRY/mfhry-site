using Mfhry.Core;
using System.Net;

namespace Mfhry.Admin;

public sealed class ManagerForm : Form
{
    private readonly TextBox site = Input("https://mfhry.store");
    private readonly TextBox account = Input("Cloudflare Account ID");
    private readonly TextBox project = Input("mfhry-site");
    private readonly TextBox token = SecretInput("Cloudflare API Token");
    private readonly TextBox currentKey = SecretInput("当前管理员密钥");
    private readonly TextBox newKey = SecretInput("至少 32 位的新密钥");
    private readonly CheckBox remember = new() { Text = "在本机加密保存 API 令牌和新密钥（仅当前 Windows 用户可解密）", Checked = true, AutoSize = true };
    private readonly CheckBox reveal = new() { Text = "显示密钥", AutoSize = true };
    private readonly Button load = ActionButton("读取本机保存", false);
    private readonly Button generate = ActionButton("生成强密钥", false);
    private readonly Button rotate = ActionButton("校验并轮换密钥", true);
    private readonly Button copy = ActionButton("复制新密钥", false);
    private readonly Label badge = new() { Text = "等待校验", AutoSize = true };
    private readonly ProgressBar progress = new() { Dock = DockStyle.Bottom, Height = 5, Style = ProgressBarStyle.Marquee, Visible = false };
    private readonly RichTextBox log = new() { Dock = DockStyle.Fill, ReadOnly = true, BorderStyle = BorderStyle.None, BackColor = Color.FromArgb(15, 18, 16), ForeColor = Color.FromArgb(177, 190, 180), Font = new Font("Cascadia Mono", 9F) };
    private CancellationTokenSource? cancellation;

    public ManagerForm()
    {
        Text = "MFHRY 安全管理器";
        Size = new Size(900, 820);
        MinimumSize = new Size(760, 720);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(12, 15, 13);
        ForeColor = Color.FromArgb(238, 242, 237);
        Font = new Font("Segoe UI", 10F);
        AutoScaleMode = AutoScaleMode.Dpi;

        var header = new Panel { Dock = DockStyle.Top, Height = 90, BackColor = Color.FromArgb(19, 24, 20), Padding = new Padding(28, 20, 28, 20) };
        var title = new Label { Text = "MFHRY / SECURITY CONSOLE", Font = new Font("Segoe UI Semibold", 21F), AutoSize = true, ForeColor = Color.FromArgb(237, 242, 235) };
        var subtitle = new Label { Text = "Cloudflare Pages 生产环境 · 最高权限密钥轮换", Font = new Font("Segoe UI", 10F), AutoSize = true, ForeColor = Color.FromArgb(133, 149, 136), Location = new Point(29, 54) };
        badge.ForeColor = Color.FromArgb(255, 107, 92); badge.Font = new Font("Cascadia Mono", 10F); badge.Anchor = AnchorStyles.Top | AnchorStyles.Right; badge.Location = new Point(680, 33);
        header.Controls.Add(title); header.Controls.Add(subtitle); header.Controls.Add(badge);

        var body = new Panel { Dock = DockStyle.Fill, AutoScroll = true, Padding = new Padding(28, 22, 28, 18) };
        var layout = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 1, RowCount = 0, GrowStyle = TableLayoutPanelGrowStyle.AddRows };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

        layout.Controls.Add(Group("01  /  CLOUDFLARE ACCESS", "令牌只发送给 api.cloudflare.com；需要 Pages: Write 权限。"));
        var cloudGrid = new TableLayoutPanel { Dock = DockStyle.Top, ColumnCount = 2, AutoSize = true, Padding = new Padding(0, 12, 0, 12) };
        cloudGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50)); cloudGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
        cloudGrid.Controls.Add(Field("站点地址", site), 0, 0); cloudGrid.Controls.Add(Field("Pages 项目名", project), 1, 0);
        cloudGrid.Controls.Add(Field("账户 ID", account), 0, 1);
        var tokenRow = new Panel { Dock = DockStyle.Fill, Padding = new Padding(14, 0, 0, 12) }; tokenRow.Controls.Add(Field("API Token", token)); tokenRow.Controls.Add(load); load.Dock = DockStyle.Right; load.BringToFront();
        cloudGrid.Controls.Add(tokenRow, 1, 1); layout.Controls.Add(cloudGrid);

        layout.Controls.Add(Group("02  /  KEY ROTATION", "会先在线验证当前密钥，再由你确认写入。新密钥生成后不会在日志中出现。"));
        var keyGrid = new TableLayoutPanel { Dock = DockStyle.Top, ColumnCount = 2, AutoSize = true, Padding = new Padding(0, 12, 0, 12) };
        keyGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50)); keyGrid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
        keyGrid.Controls.Add(Field("当前管理员密钥", currentKey), 0, 0);
        var newRow = new Panel { Dock = DockStyle.Fill, Padding = new Padding(14, 0, 0, 12) }; newRow.Controls.Add(Field("新管理员密钥", newKey)); newRow.Controls.Add(generate); generate.Dock = DockStyle.Right; generate.BringToFront();
        keyGrid.Controls.Add(newRow, 1, 0); layout.Controls.Add(keyGrid);
        var options = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = true, Padding = new Padding(0, 0, 0, 10) };
        options.Controls.Add(remember); options.Controls.Add(reveal); layout.Controls.Add(options);
        var actions = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(0, 5, 0, 15) };
        rotate.Width = 220; copy.Width = 140; actions.Controls.Add(rotate); actions.Controls.Add(copy); layout.Controls.Add(actions);

        layout.Controls.Add(Group("03  /  OPERATION LOG", "状态和错误代码会显示在这里；令牌与密钥不会写入日志。"));
        var logHost = new Panel { Dock = DockStyle.Top, Height = 150, Padding = new Padding(0, 10, 0, 0) }; logHost.Controls.Add(log); layout.Controls.Add(logHost);
        body.Controls.Add(layout);
        Controls.Add(body); Controls.Add(progress); Controls.Add(header);

        load.Click += (_, _) => LoadSaved();
        generate.Click += (_, _) => newKey.Text = CloudflareKeyRotator.GenerateKey();
        reveal.CheckedChanged += (_, _) => { token.UseSystemPasswordChar = !reveal.Checked; currentKey.UseSystemPasswordChar = !reveal.Checked; newKey.UseSystemPasswordChar = !reveal.Checked; };
        rotate.Click += async (_, _) => await RotateAsync();
        copy.Click += (_, _) => CopyKey();
        FormClosing += OnClosing;
        LoadSaved();
    }

    private void LoadSaved()
    {
        var saved = SecureCredentialStore.Load();
        if (!string.IsNullOrEmpty(saved.Token)) token.Text = saved.Token;
        if (!string.IsNullOrEmpty(saved.AdminKey)) newKey.Text = saved.AdminKey;
        if (!string.IsNullOrEmpty(saved.AccountId)) account.Text = saved.AccountId;
        if (!string.IsNullOrEmpty(saved.ProjectName)) project.Text = saved.ProjectName;
        if (saved.SiteUrl == "https://mfhry.store") site.Text = saved.SiteUrl;
        WriteLine(saved.Token.Length > 0 ? "已读取当前 Windows 用户的 DPAPI 加密配置。" : "本机暂无已保存配置。请手动填写 Cloudflare 信息。");
    }

    private async Task RotateAsync()
    {
        if (cancellation is not null) return;
        var tokenValue = token.Text.Trim();
        var accountValue = account.Text.Trim();
        var projectValue = project.Text.Trim();
        var oldValue = currentKey.Text.Trim();
        var nextValue = newKey.Text.Trim();
        if (tokenValue.Length == 0 || accountValue.Length == 0 || projectValue.Length == 0 || oldValue.Length == 0 || nextValue.Length < 32)
        {
            WriteLine("请补全 Cloudflare 信息和密钥；新密钥至少 32 位。", true);
            return;
        }
        if (oldValue == nextValue)
        {
            WriteLine("新旧密钥不能相同。", true);
            return;
        }
        string siteValue;
        try { siteValue = CloudflareKeyRotator.NormalizeSiteUrl(site.Text); }
        catch (Exception error) { WriteLine(error.Message, true); return; }

        cancellation = new CancellationTokenSource();
        SetBusy(true);
        badge.Text = "正在校验"; badge.ForeColor = Color.FromArgb(255, 190, 85);
        try
        {
            using var handler = new HttpClientHandler { AllowAutoRedirect = false };
            using var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(30) };
            var rotator = new CloudflareKeyRotator(http);
            var ct = cancellation.Token;
            WriteLine("验证 Cloudflare 项目访问权限…");
            await rotator.EnsureProjectAccessAsync(tokenValue, accountValue, projectValue, ct);
            WriteLine("项目访问已通过。验证线上当前管理员密钥…");
            if (!await rotator.SiteAcceptsKeyAsync(siteValue, oldValue, ct))
            {
                WriteLine("当前管理员密钥验证失败；未执行任何写入。", true);
                badge.Text = "校验失败"; badge.ForeColor = Color.FromArgb(255, 107, 92);
                return;
            }
            var confirmed = MessageBox.Show(this, "当前密钥验证通过。\n\n即将更新 Cloudflare Pages 生产环境 ADMIN_KEY。\n更新期间网站管理接口会短暂拒绝旧密钥。是否继续？", "确认最高权限轮换", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
            if (confirmed != DialogResult.Yes)
            {
                WriteLine("已取消；未写入新密钥。");
                badge.Text = "已取消"; return;
            }
            badge.Text = "正在发布"; WriteLine("写入生产环境密钥…");
            await rotator.PublishKeyAsync(tokenValue, accountValue, projectValue, nextValue, ct);
            WriteLine("Cloudflare 已接受写入；等待 Pages 部署生效（最长约 5 分钟）…");
            for (var attempt = 0; attempt < 61; attempt++)
            {
                ct.ThrowIfCancellationRequested();
                if (await rotator.SiteAcceptsKeyAsync(siteValue, nextValue, ct))
                {
                    if (remember.Checked)
                    {
                        SecureCredentialStore.Save(new StoredCredentials { Token = tokenValue, AdminKey = nextValue, SiteUrl = siteValue, AccountId = accountValue, ProjectName = projectValue });
                        WriteLine("新密钥已生效，并已用 DPAPI 保存到本机。");
                    }
                    else WriteLine("新密钥已生效；按你的选择未保存到本机。");
                    WriteLine("轮换完成。请把新密钥保管在密码管理器中。", false);
                    badge.Text = "轮换完成"; badge.ForeColor = Color.FromArgb(116, 226, 151);
                    MessageBox.Show(this, "管理员密钥轮换完成，线上接口已接受新密钥。", "MFHRY Security", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return;
                }
                if (attempt < 60)
                {
                    badge.Text = $"等待部署 {attempt + 1}/60";
                    await Task.Delay(TimeSpan.FromSeconds(5), ct);
                }
            }
            WriteLine("写入已被 Cloudflare 接受，但 5 分钟内未验证到新部署。新密钥仍显示在输入框中，请复制保管并稍后重试校验。", true);
            badge.Text = "部署待确认"; badge.ForeColor = Color.FromArgb(255, 190, 85);
        }
        catch (OperationCanceledException)
        {
            WriteLine("操作已取消。如果已经显示 Cloudflare 接受写入，请保留输入框中的新密钥。", true);
            badge.Text = "已取消";
        }
        catch (Exception error)
        {
            WriteLine(error.Message, true);
            badge.Text = "操作失败"; badge.ForeColor = Color.FromArgb(255, 107, 92);
        }
        finally
        {
            cancellation.Dispose(); cancellation = null; SetBusy(false);
        }
    }

    private void SetBusy(bool busy)
    {
        progress.Visible = busy; rotate.Enabled = !busy; token.Enabled = !busy; account.Enabled = !busy; project.Enabled = !busy; currentKey.Enabled = !busy; newKey.Enabled = !busy; generate.Enabled = !busy; load.Enabled = !busy; remember.Enabled = !busy;
        copy.Enabled = newKey.Text.Length >= 32;
    }

    private void CopyKey()
    {
        if (newKey.Text.Length < 32) return;
        Clipboard.SetText(newKey.Text);
        WriteLine("新密钥已复制到剪贴板。请及时粘贴到安全位置。");
    }

    private void WriteLine(string message, bool error = false)
    {
        log.SelectionStart = log.TextLength;
        log.SelectionColor = error ? Color.FromArgb(255, 122, 107) : Color.FromArgb(177, 190, 180);
        log.AppendText($"[{DateTime.Now:HH:mm:ss}] {message}{Environment.NewLine}");
        log.SelectionStart = log.TextLength;
        log.ScrollToCaret();
    }

    private void OnClosing(object? sender, FormClosingEventArgs e)
    {
        if (cancellation is null) return;
        var result = MessageBox.Show(this, "密钥操作仍在进行。关闭可能中断部署确认，确定退出吗？", "MFHRY Security", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
        if (result == DialogResult.Yes) cancellation.Cancel();
        else e.Cancel = true;
    }

    private static TextBox Input(string placeholder)
    {
        var box = new TextBox { Dock = DockStyle.Fill, BackColor = Color.FromArgb(28, 34, 29), ForeColor = Color.FromArgb(231, 237, 231), BorderStyle = BorderStyle.FixedSingle, Font = new Font("Segoe UI", 10F), PlaceholderText = placeholder };
        box.Margin = new Padding(0, 6, 0, 0);
        return box;
    }

    private static TextBox SecretInput(string placeholder)
    {
        var box = Input(placeholder);
        box.UseSystemPasswordChar = true;
        return box;
    }

    private static Button ActionButton(string text, bool primary) => new()
    {
        Text = text, AutoSize = true, MinimumSize = new Size(130, 38), FlatStyle = FlatStyle.Flat, Margin = new Padding(0, 4, 8, 4),
        BackColor = primary ? Color.FromArgb(206, 255, 91) : Color.FromArgb(31, 39, 32),
        ForeColor = primary ? Color.FromArgb(17, 22, 16) : Color.FromArgb(193, 207, 195),
        FlatAppearance = { BorderColor = primary ? Color.FromArgb(206, 255, 91) : Color.FromArgb(53, 66, 55), BorderSize = 1 },
        Cursor = Cursors.Hand,
    };

    private static Control Group(string title, string description)
    {
        var panel = new Panel { Dock = DockStyle.Top, Height = 65, Padding = new Padding(0, 12, 0, 6) };
        var heading = new Label { Text = title, Font = new Font("Cascadia Mono", 11F), AutoSize = true, ForeColor = Color.FromArgb(206, 255, 91), Location = new Point(0, 8) };
        var note = new Label { Text = description, Font = new Font("Segoe UI", 9F), AutoSize = true, ForeColor = Color.FromArgb(126, 142, 129), Location = new Point(0, 33) };
        panel.Controls.Add(heading); panel.Controls.Add(note); return panel;
    }

    private static Control Field(string title, Control input)
    {
        var panel = new Panel { Dock = DockStyle.Top, Height = 57, Padding = new Padding(0, 0, 14, 8) };
        var label = new Label { Text = title, Dock = DockStyle.Top, Height = 20, ForeColor = Color.FromArgb(161, 177, 164), Font = new Font("Segoe UI", 9F) };
        input.Dock = DockStyle.Bottom; input.Height = 31;
        panel.Controls.Add(label); panel.Controls.Add(input); return panel;
    }
}
