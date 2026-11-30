param(
  [string]$Version = '1.0.0'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$release = Join-Path $root "artifacts\v$Version"
$checksums = @()
node (Join-Path $PSScriptRoot 'make-icon.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Icon generation failed' }

function Publish-Project([string]$project, [string]$output, [bool]$selfContained, [bool]$trimmed = $false, [string[]]$extra = @()) {
  if (Test-Path $output) { Remove-Item $output -Recurse -Force }
  $arguments = @('publish', (Join-Path $root $project), '-c', 'Release', '-r', 'win-x64', '-o', $output, '-p:PublishSingleFile=false', '-p:DebugType=None', '-p:DebugSymbols=false')
  if ($selfContained) { $arguments += @('--self-contained', 'true') } else { $arguments += @('--self-contained', 'false') }
  if ($trimmed) { $arguments += '-p:PublishTrimmed=true' }
  $arguments += $extra
  dotnet @arguments
  if ($LASTEXITCODE -ne 0) { throw "Publish failed: $project" }
}

$desktopOutput = Join-Path $release 'desktop'
Publish-Project 'src\Mfhry.Desktop\Mfhry.Desktop.csproj' $desktopOutput $false $false @('-p:AppHostDotNetSearch=AppRelative', '-p:AppHostRelativeDotNet=runtime')

$dotnetRoot = Join-Path $env:ProgramFiles 'dotnet'
$runtimeOutput = Join-Path $desktopOutput 'runtime'
New-Item -ItemType Directory -Path $runtimeOutput -Force | Out-Null
Copy-Item (Join-Path $dotnetRoot 'dotnet.exe') $runtimeOutput -Force
$fxr = Get-ChildItem (Join-Path $dotnetRoot 'host\fxr') -Directory | Where-Object { $_.Name -like '10.*' } | Sort-Object Name | Select-Object -Last 1
$coreRuntime = Get-ChildItem (Join-Path $dotnetRoot 'shared\Microsoft.NETCore.App') -Directory | Where-Object { $_.Name -like '10.*' } | Sort-Object Name | Select-Object -Last 1
$desktopRuntime = Get-ChildItem (Join-Path $dotnetRoot 'shared\Microsoft.WindowsDesktop.App') -Directory | Where-Object { $_.Name -like '10.*' } | Sort-Object Name | Select-Object -Last 1
if (-not $fxr -or -not $coreRuntime -or -not $desktopRuntime) { throw '.NET 10 runtime files were not found' }
New-Item -ItemType Directory -Path (Join-Path $runtimeOutput 'host\fxr') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $runtimeOutput 'shared\Microsoft.NETCore.App') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $runtimeOutput 'shared\Microsoft.WindowsDesktop.App') -Force | Out-Null
Copy-Item $fxr.FullName (Join-Path $runtimeOutput 'host\fxr') -Recurse -Force
Copy-Item $coreRuntime.FullName (Join-Path $runtimeOutput 'shared\Microsoft.NETCore.App') -Recurse -Force
Copy-Item $desktopRuntime.FullName (Join-Path $runtimeOutput 'shared\Microsoft.WindowsDesktop.App') -Recurse -Force
foreach ($license in @('LICENSE.txt', 'ThirdPartyNotices.txt')) {
  $source = Join-Path $dotnetRoot $license
  if (Test-Path $source) { Copy-Item $source $runtimeOutput -Force }
}

$adminOutput = Join-Path $release 'admin'
Publish-Project 'src\Mfhry.Admin\Mfhry.Admin.csproj' $adminOutput $true

$packages = @(
  @{ Name = 'desktop'; Output = $desktopOutput; Exe = 'MFHRY-Desktop.exe'; Zip = "MFHRY-Desktop-$Version-win-x64.zip" },
  @{ Name = 'admin'; Output = $adminOutput; Exe = 'MFHRY-Admin.exe'; Zip = "MFHRY-Admin-$Version-win-x64.zip" }
)
foreach ($item in $packages) {
  $licenseOutput = Join-Path $item.Output 'licenses'
  New-Item -ItemType Directory -Path $licenseOutput -Force | Out-Null
  Copy-Item (Join-Path $PSScriptRoot '..\licenses\*') $licenseOutput -Force
  $readme = @"
MFHRY $($item.Name) $Version

安装：将 ZIP 完整解压到普通文件夹，运行 $($item.Exe)。请勿只复制 EXE，安装包需要同目录的运行库和浏览器文件。
系统：Windows 10 / 11 x64。首次启动需要联网。
"@
  if ($item.Name -eq 'desktop') {
    $readme += @"

模式：听歌 Ctrl+1、游戏 Ctrl+2、沉浸 Ctrl+3、办公 Ctrl+4；F11 切换全屏。
沉浸模式会自动全屏并隐藏工具栏，背景按本机时间在清晨、白天、黄昏和夜晚之间切换。
账户：桌面端与网页端使用同一网站账户，但登录会话相互独立。
"@
  } else {
    $readme += @"

安全管理器：仅在你明确填写并确认后修改 Cloudflare Pages 的 ADMIN_KEY。
需要 Cloudflare API Token 具备目标账户的 Pages Write 权限。Token 和新密钥仅以当前 Windows 用户的 DPAPI 加密保存，旧密钥不保存。
"@
  }
  $readme += @"

第三方组件许可见 licenses 目录。来源与更新记录：https://github.com/mfhry/mfhry-desktop
"@
  Set-Content -Path (Join-Path $item.Output 'README.txt') -Value $readme -Encoding utf8
  $zip = Join-Path $release $item.Zip
  if (Test-Path $zip) { Remove-Item $zip -Force }
  Compress-Archive -Path (Join-Path $item.Output '*') -DestinationPath $zip -CompressionLevel Optimal
  $hash = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
  $checksums += "$hash  $($item.Zip)"
  Write-Output "$zip ($hash)"
}
Set-Content -Path (Join-Path $release 'SHA256SUMS.txt') -Value $checksums -Encoding ascii
