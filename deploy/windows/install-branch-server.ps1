# Installs the POS server on a Windows PC inside a branch (no Docker needed).
# Run in PowerShell as Administrator from the repository folder:
#   powershell -ExecutionPolicy Bypass -File deploy\windows\install-branch-server.ps1
#
# Needs first: Node.js 22 LTS (nodejs.org) and PostgreSQL 16 (postgresql.org/download/windows).
$ErrorActionPreference = 'Stop'
$root = Resolve-Path "$PSScriptRoot\..\.."
Set-Location $root

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Install Node.js 22 LTS first' }
if (-not (Get-Command psql -ErrorAction SilentlyContinue)) {
  $pg = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin' -ErrorAction SilentlyContinue | Select-Object -Last 1
  if (-not $pg) { throw 'Install PostgreSQL 16 first' }
  $env:Path += ";$($pg.FullName)"
}

$branch = Read-Host 'Branch code (e.g. CMB)'
$pgPass = Read-Host 'PostgreSQL "postgres" user password (set during PostgreSQL install)'
$hq = Read-Host 'HQ server address, e.g. https://pos.yourshop.lk (leave empty to run this branch alone)'
$key = if ($hq) { Read-Host 'Sync key from HQ back office (System > Sync)' } else { '' }
$jwt = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })

$env:PGPASSWORD = $pgPass
& psql -U postgres -h localhost -tc "SELECT 1 FROM pg_database WHERE datname='pos'" | Out-String | ForEach-Object {
  if ($_ -notmatch '1') { & createdb -U postgres -h localhost pos }
}

@"
SERVER_MODE=branch
BRANCH_CODE=$branch
PORT=4000
DATABASE_URL=postgresql://postgres:$pgPass@localhost:5432/pos
JWT_SECRET=$jwt
HQ_URL=$hq
SYNC_KEY=$key
"@ | Set-Content -Encoding ascii apps\server\.env

corepack enable
pnpm install --filter @pos/shared --filter @pos/server --filter @pos/web
pnpm --filter @pos/shared build
pnpm --filter @pos/web build
pnpm --filter @pos/server build

# Start at boot, restart if it stops.
$node = (Get-Command node).Source
$action = New-ScheduledTaskAction -Execute $node -Argument 'dist\main.js' -WorkingDirectory "$root\apps\server"
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName 'POS Server' -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
Start-ScheduledTask -TaskName 'POS Server'

New-NetFirewallRule -DisplayName 'POS Server 4000' -Direction Inbound -Protocol TCP -LocalPort 4000 -Action Allow -ErrorAction SilentlyContinue | Out-Null

# Nightly backup at 23:30 into C:\POS-Backups
New-Item -ItemType Directory -Force C:\POS-Backups | Out-Null
$dump = (Get-Command pg_dump).Source
$bak = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c set PGPASSWORD=$pgPass&& `"$dump`" -U postgres -h localhost -Fc pos > C:\POS-Backups\pos-%date:~-4%%date:~4,2%%date:~7,2%.dump"
Register-ScheduledTask -TaskName 'POS Backup' -Action $bak -Trigger (New-ScheduledTaskTrigger -Daily -At 23:30) -User 'SYSTEM' -Force | Out-Null

$ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.PrefixOrigin -ne 'WellKnown' } | Select-Object -First 1).IPAddress
Write-Host "`nPOS server is running. Tills on this network use: http://${ip}:4000" -ForegroundColor Green
Write-Host 'Give this PC a fixed IP address in your router so tills always find it.'
