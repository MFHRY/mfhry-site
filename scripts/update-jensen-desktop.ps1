# Stand with Jensen 自动更新已停用；保留脚本仅用于记录禁用状态。
$log = 'E:\新建文件夹 (5)\tmp\jensen-desktop.log'
try {
  Add-Content -Path $log -Value ("{0} Jensen desktop auto-update disabled." -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
} catch {
  # 日志目录不可用时静默退出，避免计划任务报错。
}
