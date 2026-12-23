# Runs inside Windows Sandbox only. The kernel restarts Windows in the middle of saving bills:
# no program is asked to stop, so PostgreSQL and our service die at once. Then Windows starts again by itself.
# What the server had confirmed is written to C:\out, which is a folder of the host and survives.
# This is not the same as pulling the plug: Windows still writes its file cache to the disk. For the disk itself see test/plug.sh.
# (A blue screen would be better, but Windows Sandbox is gone after one.)
param([switch]$Sell)
$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount') { throw 'Run this inside Windows Sandbox' }
function Api($path, $body) {
  if ($null -eq $body) { return Invoke-RestMethod "http://127.0.0.1:8480$path" -TimeoutSec 5 }
  Invoke-RestMethod "http://127.0.0.1:8480$path" -Method Post -Headers @{ Origin = 'http://localhost:8480' } -ContentType 'application/json' -Body $body -TimeoutSec 60
}
$stateFile = 'C:\out\power-state.json'
if ($Sell) {
  $s = Get-Content $stateFile -Raw | ConvertFrom-Json
  $f = [IO.StreamWriter]::new('C:\out\acked.txt', $true); $f.AutoFlush = $true
  $n = [int]$s.next
  while ($true) {
    $n++; $id = [guid]::NewGuid()
    $b = '{"deviceId":"' + $s.dev + '","deviceCode":"' + $s.code + '","bills":[{"id":"' + $id + '","billNo":"' + $s.code + '-' + '{0:D6}' -f $n + '","pay":"cash","total":200,"soldAt":"2026-12-23T10:00:00Z","lines":[{"productId":1,"lotId":1,"qty":1,"price":200}]}]}'
    $r = Api '/api/sync' $b
    if ($r.acked.Count -eq 1) { $f.WriteLine("$n $id") }
  }
}
$rounds = 6 # the last two with synchronous_commit off, to show that this test does notice lost bills
function Save { $script:s | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 C:\out\power.tmp; Copy-Item C:\out\power.tmp $stateFile -Force }
if (-not (Test-Path $stateFile)) {
  $p = Start-Process C:\kit\PharmaFlowSetup.exe -ArgumentList '--silent', '--result', 'C:\out\setup.json' -PassThru; $null = $p.Handle; $null = $p.WaitForExit(150000)
  if ($p.ExitCode -ne 0) { throw (Get-Content C:\out\setup.json -Raw) }
  Api '/api/claim' '{}' | Out-Null
  $d = Api '/api/enroll' '{}'
  $script:s = [pscustomobject]@{ dev = $d.deviceId; code = $d.code; next = 0; round = 0; results = @(); finished = $false }
  New-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run' -Name PfPower -Value 'powershell -ExecutionPolicy Bypass -File C:\test\power.ps1' -Force | Out-Null
  '' | Set-Content C:\out\acked.txt -NoNewline
} else {
  $script:s = Get-Content $stateFile -Raw | ConvertFrom-Json
  $mark = "C:\Users\Public\round-$($s.round)" # sign-in scripts may run twice after a restart
  if (Test-Path $mark) { exit }; New-Item $mark | Out-Null
  $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
  $h = $null; $t = Get-Date
  while (-not $h -and ((Get-Date) - $t).TotalSeconds -lt 90) { try { $h = Api '/api/health' } catch { Start-Sleep -Milliseconds 300 } }
  $acked = @(Get-Content C:\out\acked.txt | Where-Object { $_ })
  $ready = [math]::Round(((Get-Date) - $boot).TotalSeconds)
  $s.results += [pscustomobject]@{ round = $s.round; mode = $s.mode; up = [bool]$h; confirmed = $acked.Count; inServer = $h.totals.bills; stockOk = ($h.totals.stock -eq $h.totals.moves); secondsAfterBoot = $ready; recovered = [bool](Get-ChildItem C:\ProgramData\PharmaFlow\server\pg*\log\*.log | Select-String 'not properly shut down' | Select-Object -Last 1) }
  $lost = $acked.Count - $h.totals.bills
  # Continue from what is really there, so that each round is judged alone.
  if ($lost -gt 0) { $keep = $acked | Select-Object -First $h.totals.bills; $keep | Set-Content C:\out\acked.txt } elseif ($lost -lt 0) { 1..(-$lost) | ForEach-Object { 'extra' } | Add-Content C:\out\acked.txt }
  $s.next = [int]$s.next + 100000 # bill numbers never repeat
}
if ($s.round -ge $rounds) { $s.finished = $true; Save; Copy-Item C:\ProgramData\PharmaFlow\server\logs\*.log C:\out -ErrorAction SilentlyContinue; shutdown /s /t 2; exit }
$s.round = [int]$s.round + 1
$mode = if ($s.round -gt $rounds - 2) { 'control: synchronous_commit off' } else { 'normal' }
$s | Add-Member -NotePropertyName mode -NotePropertyValue $mode -Force
if ($s.round -eq $rounds - 1) {
  Get-ChildItem C:\ProgramData\PharmaFlow\server\pg*\postgresql.conf | ForEach-Object { Add-Content $_.FullName "`nsynchronous_commit = off`nwal_writer_delay = 10s`n" }
  Restart-Service PharmaFlow; foreach ($i in 1..60) { try { $null = Api '/api/health'; break } catch { Start-Sleep 1 } }
}
Save
Start-Process powershell -ArgumentList '-ExecutionPolicy', 'Bypass', '-File', 'C:\test\power.ps1', '-Sell' -WindowStyle Hidden
Start-Sleep -Milliseconds (4000 + (Get-Random -Maximum 3000))
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Crash {
  [DllImport("ntdll")] static extern int RtlAdjustPrivilege(int p, bool on, bool thread, out bool was);
  [DllImport("ntdll")] static extern int NtShutdownSystem(int action);
  public static int Now() { bool w; RtlAdjustPrivilege(19, true, false, out w); return NtShutdownSystem(1); }
}
'@
$c = [Crash]::Now(); "NtShutdownSystem $c" | Set-Content C:\out\power-error.txt
