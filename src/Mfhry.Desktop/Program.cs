using System.Text;
using CefSharp;
using CefSharp.WinForms;

namespace Mfhry.Desktop;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        Trace("start " + string.Join(' ', args));
        var subprocessExitCode = CefSharp.BrowserSubprocess.SelfHost.Main(args);
        Trace($"selfhost={subprocessExitCode}");
        if (subprocessExitCode >= 0) return;
        var debug = args.Contains("--debug", StringComparer.OrdinalIgnoreCase);
        using var instanceMutex = new Mutex(false, @"Local\MFHRY.Desktop.v1");
        var instanceAcquired = false;
        try
        {
            instanceAcquired = instanceMutex.WaitOne(TimeSpan.Zero);
        }
        catch (AbandonedMutexException)
        {
            instanceAcquired = true;
        }
        if (!instanceAcquired)
        {
            MessageBox.Show("MFHRY Desktop 已经在运行。", "MFHRY Desktop", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        try
        {
            // 独立的 CEF 配置目录；默认的 %LOCALAPPDATA%\CEF\User Data 会被其他 CEF 应用占用单例锁。
            var localData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MFHRY", "Desktop", "CefProfile");
            string dataFolder;
            try
            {
                Directory.CreateDirectory(Path.Combine(localData, "Cache"));
                dataFolder = localData;
            }
            catch (UnauthorizedAccessException)
            {
                dataFolder = Path.Combine(Path.GetTempPath(), "MFHRY", "Desktop", "CefProfile");
                Directory.CreateDirectory(Path.Combine(dataFolder, "Cache"));
            }
            Trace($"profile={dataFolder}");
            var baseDirectory = AppContext.BaseDirectory;
            var browserSubprocess = Path.Combine(baseDirectory, "CefSharp.BrowserSubprocess.exe");
            var settings = new CefSettings
            {
                RootCachePath = dataFolder,
                CachePath = Path.Combine(dataFolder, "Cache"),
                BrowserSubprocessPath = browserSubprocess,
                LocalesDirPath = Path.Combine(baseDirectory, "locales"),
                ResourcesDirPath = baseDirectory,
                LogSeverity = debug ? LogSeverity.Info : LogSeverity.Disable,
                LogFile = Path.Combine(dataFolder, "cef.log")
            };
            if (debug) settings.RemoteDebuggingPort = 9222;
            // CefSharp 子进程的 runtimeconfig 是 net6.0 + rollForward Major，靠 DOTNET_ROOT 找到包内私有运行时；
            // 用户机器上不一定装了全局 .NET，因此显式指向 runtime 目录。
            var privateRuntime = Path.Combine(baseDirectory, "runtime");
            if (Directory.Exists(Path.Combine(privateRuntime, "shared")))
            {
                Environment.SetEnvironmentVariable("DOTNET_ROOT", privateRuntime);
                Environment.SetEnvironmentVariable("DOTNET_ROOT_X64", privateRuntime);
            }
            var initialized = Cef.Initialize(settings);
            Trace($"cef-initialize={initialized}");
            if (!initialized)
            {
                MessageBox.Show("无法启动内置 Chromium 浏览器，请重新解压完整的 MFHRY 安装包。", "MFHRY Desktop", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }

            try
            {
                ApplicationConfiguration.Initialize();
                Application.SetColorMode(SystemColorMode.Dark);
                Application.Run(new MainForm(debug));
            }
            finally
            {
                Cef.Shutdown();
            }
            Trace("exit");
        }
        catch (Exception ex)
        {
            Trace("fatal " + ex);
            MessageBox.Show("MFHRY Desktop 启动失败：" + ex.Message, "MFHRY Desktop", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            instanceMutex.ReleaseMutex();
        }
    }

    private static void Trace(string message)
    {
        var localFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MFHRY", "Desktop");
        var line = $"{DateTime.Now:HH:mm:ss.fff} {message}{Environment.NewLine}";
        string? localError = null;
        try
        {
            Directory.CreateDirectory(localFolder);
            File.AppendAllText(Path.Combine(localFolder, "desktop.log"), line, Encoding.UTF8);
            return;
        }
        catch (Exception ex)
        {
            localError = ex.GetType().Name + ": " + ex.Message;
        }
        try
        {
            File.AppendAllText(Path.Combine(AppContext.BaseDirectory, "desktop.log"), $"{line}local={localFolder} localError={localError}{Environment.NewLine}", Encoding.UTF8);
        }
        catch
        {
        }
    }
}
