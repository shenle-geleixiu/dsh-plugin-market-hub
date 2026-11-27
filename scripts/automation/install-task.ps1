<#
.SYNOPSIS
  注册（或重建）Windows 计划任务 DSH-Market-Hub-Daily-Refresh。
.DESCRIPTION
  计划任务通过一个无空格的 launcher 调起 daily-refresh.ps1，避免 schtasks 对带空格路径的转义问题。
  默认每天 12:05 运行一次；机器关机错过时，下一次开机后不会自动补跑（如需补跑可调 StartWhenAvailable，
  但 schtasks 创建的简单任务不含该设置，需要的同学用任务计划程序 GUI 勾选“错过计划开始后立即运行”）。
  卸载：schtasks /delete /tn "DSH-Market-Hub-Daily-Refresh" /f
#>
param(
  [string]$TaskName = 'DSH-Market-Hub-Daily-Refresh',
  [string]$Time = '12:05'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$launcherDir = Join-Path $env:LOCALAPPDATA 'DSHMarketHub'
New-Item -ItemType Directory -Force -Path $launcherDir | Out-Null
$launcher = Join-Path $launcherDir 'run-refresh.cmd'
$script = Join-Path $root 'scripts\automation\daily-refresh.ps1'
$content = '@echo off' + [char]13 + [char]10 +
  'chcp 65001 > nul' + [char]13 + [char]10 +
  'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $script + '"' + [char]13 + [char]10
[IO.File]::WriteAllText($launcher, $content, [Text.Encoding]::ASCII)
Write-Output ('launcher: ' + $launcher)
schtasks /create /tn $TaskName /tr $launcher /sc DAILY /st $Time /f /rl LIMITED | Out-String | ForEach-Object { Write-Output $_ }
schtasks /query /tn $TaskName /fo LIST | Out-String | ForEach-Object { Write-Output $_ }
