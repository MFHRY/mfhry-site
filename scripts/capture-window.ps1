param(
  [string]$Executable = '',
  [Parameter(Mandatory = $true)][string]$Output,
  [string]$ArgumentString = '',
  [int]$ProcessId = 0
)
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WindowCapture {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hdc);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr hdc);
  [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr hdc, IntPtr handle);
  [DllImport("gdi32.dll")] public static extern bool BitBlt(IntPtr hdcDest, int xDest, int yDest, int width, int height, IntPtr hdcSrc, int xSrc, int ySrc, int rop);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr handle);
  [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr hdc);
}
"@
if ($ProcessId -gt 0) {
  $process = Get-Process -Id $ProcessId
} else {
  if ($Executable.Length -eq 0) { throw 'Executable or ProcessId is required' }
  $startParams = @{ FilePath = $Executable; PassThru = $true }
  if ($ArgumentString.Length -gt 0) { $startParams.ArgumentList = $ArgumentString }
  $process = Start-Process @startParams
}
try {
  try { $null = $process.WaitForInputIdle(15000) } catch {}
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $deadline) {
    $process.Refresh()
    if ($process.MainWindowHandle -ne [IntPtr]::Zero) { break }
    Start-Sleep -Milliseconds 200
  }
  if ($process.MainWindowHandle -eq [IntPtr]::Zero) { throw 'Application window did not appear' }
  $null = [WindowCapture]::SetForegroundWindow($process.MainWindowHandle)
  Start-Sleep -Seconds 3
  $rect = New-Object WindowCapture+RECT
  $null = [WindowCapture]::GetWindowRect($process.MainWindowHandle, [ref]$rect)
  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  $bitmap = New-Object System.Drawing.Bitmap($width, $height)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $screen = [WindowCapture]::GetDC([IntPtr]::Zero)
  $target = $graphics.GetHdc()
  $memory = [WindowCapture]::CreateCompatibleDC($screen)
  $handle = $bitmap.GetHbitmap()
  $null = [WindowCapture]::SelectObject($memory, $handle)
  $null = [WindowCapture]::BitBlt($target, 0, 0, $width, $height, $screen, $rect.Left, $rect.Top, 0x00CC0020)
  $null = [WindowCapture]::DeleteObject($handle)
  $null = [WindowCapture]::DeleteDC($memory)
  $graphics.ReleaseHdc($target)
  $null = [WindowCapture]::ReleaseDC([IntPtr]::Zero, $screen)
  $bitmap.Save($Output, [System.Drawing.Imaging.ImageFormat]::Png)
  Write-Output "Captured $Output ($width x $height)"
}
finally {
  $graphics = $null; $bitmap = $null
  if ($ProcessId -eq 0 -and -not $process.HasExited) { Stop-Process -Id $process.Id -Force }
}
