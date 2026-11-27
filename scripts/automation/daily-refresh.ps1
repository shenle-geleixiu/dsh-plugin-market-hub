<#
.SYNOPSIS
  DSH Market Hub 每日刷新：抓取上游新插件 → 重新生成目录 → 校验 → 部署到 Netlify → 提交回 GitHub。

.DESCRIPTION
  由 Windows 计划任务（任务名 DSH-Market-Hub-Daily-Refresh）每天调用一次。
  产物：dist/（动态目录）、deploy/netlify/（持久静态来源）。

.PARAMETER Origin
  Netlify 站点 origin，默认 https://dsh-market-hub.netlify.app

.PARAMETER Items
  静态快照条目数（Host 实现上限 100），默认 100

.PARAMETER SkipGit
  跳过 git pull / commit / push（只刷新并部署）

.PARAMETER SkipDeploy
  跳过 Netlify 部署（只构建并提交）

.NOTES
  Netlify token 读取顺序：$env:NETLIFY_AUTH_TOKEN → <repo>/.secrets/netlify-token.txt
  日志写入 <repo>/logs/refresh-<yyyyMMdd-HHmmss>.log（logs/ 已在 .gitignore）
#>
param(
  [string]$Origin = 'https://dsh-market-hub.netlify.app',
  [int]$Items = 100,
  [switch]$SkipBuild,
  [switch]$SkipGit,
  [switch]$SkipDeploy
)

$ErrorActionPreference = 'Stop'
# 让 git 的 warning 走 stdout，避免 PowerShell 5.1 把原生 stderr 当成异常
$env:GIT_REDIRECT_STDERR = '2>&1'
# 计划任务 / cmd launcher 下控制台代码页不是 UTF-8 时，node 的中文输出会变成乱码
try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  $OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

$script:Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$logDir = Join-Path $script:Root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$logFile = Join-Path $logDir ("refresh-" + $stamp + ".log")

function Write-Log([string]$Message) {
  $line = '[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $Message
  Write-Output $line
  Add-Content -Path $logFile -Value $line -Encoding utf8
}

function Invoke-Step([string]$Name, [scriptblock]$Action) {
  Write-Log ('==> ' + $Name)
  & $Action
  if ($LASTEXITCODE -ne 0 -and $null -ne $LASTEXITCODE) { throw ($Name + ' 失败，退出码 ' + $LASTEXITCODE) }
}

try {
  Set-Location $script:Root
  Write-Log ('开始刷新：origin=' + $Origin + ' items=' + $Items + ' root=' + $script:Root)

  # Node 的 fetch 只有显式开启才读取系统代理（国内抓 dshfind / 1024store 需要）
  $env:NODE_USE_ENV_PROXY = '1'
  # 计划任务继承的是注册表里的用户环境；如果当前进程没有代理变量，就从 WinINET 系统代理补上
  if (-not $env:HTTPS_PROXY -and -not $env:HTTP_PROXY) {
    try {
      $inet = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction Stop
      if ($inet.ProxyEnable -eq 1 -and $inet.ProxyServer) {
        $proxy = 'http://' + $inet.ProxyServer
        $env:HTTP_PROXY = $proxy
        $env:HTTPS_PROXY = $proxy
        Write-Log ('检测到系统代理，已应用：' + $proxy)
      } else {
        Write-Log '未检测到系统代理，将直连上游（可能较慢）'
      }
    } catch {
      Write-Log ('读取系统代理失败：' + $_.Exception.Message)
    }
  } else {
    Write-Log ('使用已有代理变量：' + $env:HTTPS_PROXY)
  }

  if (-not $SkipGit) {
    Invoke-Step 'git pull --rebase --autostash' { git pull --rebase --autostash 2>&1 | ForEach-Object { Write-Log $_ } }
  }

  if (-not $SkipBuild) {
    try {
      Invoke-Step 'build catalog' { node scripts/build.mjs --origin $Origin 2>&1 | ForEach-Object { Write-Log $_ } }
    } catch {
      Write-Log ('首次构建失败，稍后重试一次：' + $_.Exception.Message)
      Start-Sleep -Seconds 10
      Invoke-Step 'build catalog (retry)' { node scripts/build.mjs --origin $Origin 2>&1 | ForEach-Object { Write-Log $_ } }
    }
    Invoke-Step 'build netlify snapshot' { node scripts/build-netlify.mjs --origin $Origin --items $Items 2>&1 | ForEach-Object { Write-Log $_ } }
    Invoke-Step 'validate' { node scripts/validate.mjs 2>&1 | ForEach-Object { Write-Log $_ } }
  }

  if (-not $SkipDeploy) {
    $token = $env:NETLIFY_AUTH_TOKEN
    $tokenFile = Join-Path $script:Root '.secrets\netlify-token.txt'
    if (-not $token -and (Test-Path $tokenFile)) { $token = (Get-Content $tokenFile -Raw).Trim() }
    if (-not $token) { throw '缺少 Netlify token：请设置 NETLIFY_AUTH_TOKEN 或写入 .secrets/netlify-token.txt' }
    $env:NETLIFY_AUTH_TOKEN = $token
    Invoke-Step 'deploy netlify' { node scripts/deploy-netlify.mjs 2>&1 | ForEach-Object { Write-Log $_ } }
  }

  if (-not $SkipGit) {
    Write-Log '==> commit & push'
    git add dist deploy/netlify BUILD-REPORT.md 2>&1 | ForEach-Object { Write-Log $_ }
    $staged = @(git diff --cached --name-only 2>&1 | Where-Object { $_ -and $_ -notmatch '^warning:' })
    if ($staged.Count -eq 0) {
      Write-Log '没有变化，跳过提交'
    } else {
      Write-Log ('变更文件: ' + ($staged -join ', '))
      git commit -m ('chore: daily catalog refresh ' + (Get-Date -Format 'yyyy-MM-dd')) 2>&1 | ForEach-Object { Write-Log $_ }
      if ($LASTEXITCODE -ne 0) { throw 'git commit 失败' }
      git push 2>&1 | ForEach-Object { Write-Log $_ }
      if ($LASTEXITCODE -ne 0) { throw 'git push 失败' }
    }
  }

  Write-Log 'DONE 刷新完成'
  exit 0
} catch {
  Write-Log ('FAILED ' + $_.Exception.Message)
  exit 1
}
