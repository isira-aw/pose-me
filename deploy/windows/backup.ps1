# Nightly database backup, run by the "POS Backup" scheduled task.
param(
  [Parameter(Mandatory)][string]$PgDump,
  [string]$Folder = 'C:\POS-Backups',
  [int]$KeepDays = 14
)
$ErrorActionPreference = 'Stop'
$env:PGPASSFILE = Join-Path $Folder 'pgpass.conf'
# A fixed date format: %date% differs between Windows language settings.
$file = Join-Path $Folder ("pos-{0}.dump" -f (Get-Date -Format 'yyyy-MM-dd'))
& $PgDump -U postgres -h localhost -w -Fc -f "$file.part" pos
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed with code $LASTEXITCODE" }
Move-Item -Force "$file.part" $file
# Old copies are removed only after a new one has been written.
Get-ChildItem $Folder -Filter 'pos-*.dump' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } | Remove-Item -Force
