using CefSharp;
using CefSharp.WinForms;
using Mfhry.Admin;
using Mfhry.Desktop;
using System.Windows.Forms;

var cefInitialized = false;
try
{
    if (args.FirstOrDefault() == "desktop")
    {
        cefInitialized = Cef.Initialize(new CefSettings { LogSeverity = LogSeverity.Disable });
        if (!cefInitialized) throw new InvalidOperationException("CefSharp initialization failed");
    }
    ApplicationConfiguration.Initialize();
    using var form = args.FirstOrDefault() == "desktop" ? (Form)new MainForm(false) : new ManagerForm();
    var timer = new System.Windows.Forms.Timer { Interval = 5000 };
    timer.Tick += (_, _) => form.Close();
    timer.Start();
    Application.Run(form);
    Console.WriteLine("UI_SMOKE_OK");
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine(error);
    return 1;
}
finally
{
    if (cefInitialized) Cef.Shutdown();
}
