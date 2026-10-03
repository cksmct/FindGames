# stop the silent local dashboard (the node started by tools\run-hidden.vbs or the Startup folder).
#
# Why this file exists: the dashboard runs without a window now, so "close the window" is not an option.
# It matches processes whose command line contains serve.mjs, so it never touches the collect task (collect.mjs).
#
# NOTE: keep this file ASCII-only. Windows PowerShell 5.1 reads .ps1 as ANSI when there is no BOM,
#       and this repo's own doctor rule is "no BOM" -- so Chinese comments here would become mojibake
#       and break parsing. Chinese docs live in README.
$procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*serve.mjs*' }
if (-not $procs) {
  Write-Output 'dashboard is not running (no node process with serve.mjs in its command line)'
  exit 0
}
foreach ($p in $procs) {
  try {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop
    Write-Output ("stopped dashboard pid " + $p.ProcessId)
  } catch {
    Write-Output ("failed to stop pid " + $p.ProcessId + ": " + $_.Exception.Message)
  }
}
