# Runs make.ps1 and prints the results.
param([int]$Seconds = 240, [switch]$Lan, [string]$Move)
& "$PSScriptRoot\make.ps1" -Lan:$Lan -Move $Move
$f = "$PSScriptRoot\out\result.json"; $t = Get-Date; $r = $null
while (((Get-Date) - $t).TotalSeconds -lt $Seconds) {
  Start-Sleep 2
  if (((Get-Date) - $t).TotalSeconds -gt 60 -and (Test-Path $f) -and ((Get-Date) - (Get-Item $f).LastWriteTime).TotalSeconds -gt 100) { 'no progress'; break }
  if (Test-Path $f) { try { $r = Get-Content $f -Raw -Encoding utf8 | ConvertFrom-Json; if ($r.finished) { break } } catch {} }
}
"waited $([int]((Get-Date) - $t).TotalSeconds) s, Windows $($r.os), finished $($r.finished)"
$r.steps | ForEach-Object { "$(if ($_.ok) { 'OK  ' } else { 'FAIL' }) [$($_.seconds)s] $($_.name) :: $($_.detail)" }
