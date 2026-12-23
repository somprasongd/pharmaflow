# Runs inside Windows Sandbox only (it installs a service and adds a printer).
param([switch]$Keep, [switch]$Lan, [switch]$Move)
$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount') { throw 'Run this inside Windows Sandbox' }
$r = [ordered]@{ os = (Get-CimInstance Win32_OperatingSystem).Version; steps = @() }
function Step($name, [scriptblock]$do) {
  $t = Get-Date
  try { $d = & $do; $ok = $true } catch { $d = "$_"; $ok = $false }
  $script:r.steps += [ordered]@{ name = $name; ok = $ok; seconds = [math]::Round(((Get-Date) - $t).TotalSeconds, 1); detail = "$d" }
  Write-Host "$(if ($ok) { 'OK  ' } else { 'FAIL' }) $name  $d"
  $script:r | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 C:\out\result.json
}
function Api($path, $body) {
  if ($null -eq $body) { return Invoke-RestMethod "http://127.0.0.1:8480$path" -TimeoutSec 5 }
  Invoke-RestMethod "http://127.0.0.1:8480$path" -Method Post -Headers @{ Origin = 'http://localhost:8480' } -ContentType 'application/json' -Body $body -TimeoutSec 180
}
function Health { foreach ($i in 1..120) { try { return Api '/api/health' } catch { Start-Sleep 1 } } throw 'server did not answer' }
function Need($cond, $msg) { if (-not $cond) { throw $msg } }
function Invoke-ScExe { (& sc.exe @args) -join "`n" }
function SvcPid { [int]([regex]::Match((Invoke-ScExe queryex PharmaFlow), 'PID\s*:\s*(\d+)').Groups[1].Value) }
function Install($opts) {
  # Not -Wait: that also waits for the helper, which setup leaves running.
  $p = Start-Process C:\kit\PharmaFlowSetup.exe -ArgumentList (@('--silent', '--result', 'C:\out\setup.json') + $opts) -PassThru
  $null = $p.Handle # without this ExitCode stays empty
  if (-not $p.WaitForExit(150000)) { throw 'setup did not finish' }
  Need ($p.ExitCode -eq 0) (Get-Content C:\out\setup.json -Raw -Encoding utf8)
}

if ($Lan -or $Move) { . C:\test\lan.ps1; exit }

Step 'Visual C++ runtime in this Windows (information only)' { "vcruntime140=$(Test-Path C:\Windows\System32\vcruntime140.dll) msvcp140=$(Test-Path C:\Windows\System32\msvcp140.dll)" }
Step 'install without network' { Install @(); $h = Health; Need ($h.engine -eq 'postgres') $h.engine; $h.engine }
Step 'service account and start mode' {
  $c = Invoke-ScExe qc PharmaFlow; Need ($c -match 'LocalService' -and $c -match 'AUTO_START') $c
  $q = Invoke-ScExe qsidtype PharmaFlow; Need ($q -match 'UNRESTRICTED') $q; 'LocalService with its own SID, automatic' }
Step 'data folder is closed to normal users and to other services' {
  $a = (Get-Acl C:\ProgramData\PharmaFlow\server).Access | ForEach-Object { "$($_.IdentityReference)" } | Sort-Object -Unique
  Need (-not ($a -match 'Users|LOCAL SERVICE|Everyone')) ($a -join ', '); $a -join ', ' }
Step 'why not a virtual account (information only)' {
  Copy-Item 'C:\Program Files\PharmaFlow\pharmaflow.exe' C:\Users\Public\probe.exe
  Invoke-ScExe create PfProbe binPath= 'C:\Users\Public\probe.exe serve --data C:\Users\Public\none' obj= 'NT SERVICE\PfProbe' | Out-Null
  $st = Invoke-ScExe start PfProbe; Start-Sleep 1
  secedit /export /cfg C:\Users\Public\rights.inf /areas USER_RIGHTS | Out-Null
  $right = (Select-String -Path C:\Users\Public\rights.inf -Pattern 'SeServiceLogonRight').Line
  $ev = (Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Service Control Manager'; Id = 7038, 7041 } -MaxEvents 1 -ErrorAction SilentlyContinue).Message
  Invoke-ScExe delete PfProbe | Out-Null; "start: $($st -replace '\s+', ' ') | $right | $ev" }
Step 'recovery key is on the desktop' { $k = @(Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Filter 'PharmaFlow-*.txt'); Need ($k.Count -eq 1) $k.Count; Need ((Get-Content $k[0].FullName -Raw) -match 'AGE-SECRET-KEY-') 'no key' }
Step 'page opens in Edge' {
  $e = Get-ChildItem 'C:\Program Files*\Microsoft\Edge\Application\msedge.exe' | Select-Object -First 1
  $p = Start-Process $e.FullName -PassThru -ArgumentList '--headless', '--disable-gpu', '--no-first-run', '--user-data-dir=C:\Users\Public\edge', '--window-size=1280,900', '--virtual-time-budget=5000', '--screenshot=C:\Users\Public\page.png', 'http://localhost:8480/'
  $null = $p.WaitForExit(40000); Start-Sleep 1
  Copy-Item C:\Users\Public\page.png C:\out\page.png; "$((Get-Item C:\out\page.png).Length) bytes" }
Step 'helper is running and starts at sign-in' {
  Need (Get-Process pharmaflow | Where-Object { $_.SessionId -ne 0 }) 'no helper'
  $v = (Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Run).PharmaFlowHelper; Need ($v -match 'helper') 'no Run entry'; $v }
Step 'new shop, backup with pg_dump and test restore' { Api '/api/claim' '{}' | Out-Null; $b = Api '/api/backup?verify=1' '{}'; Need ($b.bytes -gt 0) 'empty'; "$($b.bytes) bytes" }
Step 'service restart' { Restart-Service PharmaFlow; $h = Health; Need ($h.engine -eq 'postgres') $h.engine }
Step 'service comes back after a crash' {
  $old = SvcPid; Stop-Process -Id $old -Force; Start-Sleep 3; $h = Health
  $new = SvcPid; Need ($new -ne $old -and $new -ne 0) "$old $new"; $h.engine }
Step 'drawer bytes through the Windows spooler' {
  Add-PrinterDriver -Name 'Generic / Text Only'; Add-PrinterPort -Name 'C:\Users\Public\drawer.bin'
  Add-Printer -Name 'Fake receipt' -DriverName 'Generic / Text Only' -PortName 'C:\Users\Public\drawer.bin'
  $env:PF_RAW_PRINTER = 'Fake receipt'; $env:PF_RAW_FILE = 'C:\Users\Public\drawer.bin'
  $o = & C:\kit\helper.test.exe '-test.run' TestRawBytesThroughSpooler '-test.v' | Out-String; Need ($o -match '--- PASS') $o }
Step 'uninstall keeps the data' { Install @('--uninstall'); Need (-not (Get-Service PharmaFlow -ErrorAction SilentlyContinue)) 'service left'; Need (Test-Path C:\ProgramData\PharmaFlow\server\config.json) 'data gone' }
Step 'install again finds the old shop' { Install @(); $h = Health; Need $h.claimed 'empty shop'; $h.engine }
$r.finished = $true
$r | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 C:\out\result.json
Copy-Item C:\ProgramData\PharmaFlow*\server\logs\*.log C:\out -ErrorAction SilentlyContinue
if ($Keep) { Start-Process msedge 'http://localhost:8480/' } else { shutdown /s /t 2 }
