# Runs inside Windows Sandbox (from test.ps1 -Lan). First this Windows joins itself, to see real trust in the certificate,
# the firewall and the browser policy. Then it stays open as the shop server for test/lan.mjs on the host.
function Cdp($js) {
  # Asks the page in the running Edge. No extra software is needed for this.
  $t = (Invoke-RestMethod http://127.0.0.1:9222/json) | Where-Object { $_.type -eq 'page' } | Select-Object -First 1
  $ws = New-Object Net.WebSockets.ClientWebSocket
  $null = $ws.ConnectAsync($t.webSocketDebuggerUrl, [Threading.CancellationToken]::None).Wait(5000)
  $m = @{ id = 1; method = 'Runtime.evaluate'; params = @{ expression = $js; awaitPromise = $true; returnByValue = $true } } | ConvertTo-Json -Depth 5 -Compress
  $null = $ws.SendAsync([ArraySegment[byte]][Text.Encoding]::UTF8.GetBytes($m), 'Text', $true, [Threading.CancellationToken]::None).Wait(5000)
  $all = New-Object IO.MemoryStream; $b = New-Object byte[] 65536
  do { $r1 = $ws.ReceiveAsync([ArraySegment[byte]]$b, [Threading.CancellationToken]::None); if (-not $r1.Wait(10000)) { throw 'no answer from Edge' }; $all.Write($b, 0, $r1.Result.Count) } until ($r1.Result.EndOfMessage)
  $ws.Dispose()
  ([Text.Encoding]::UTF8.GetString($all.ToArray()) | ConvertFrom-Json).result.result.value
}
$script:edge = $null
function Open-Edge($profileName, $url, $more = @()) {
  if ($script:edge) { Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 1 }
  $e = Get-ChildItem 'C:\Program Files*\Microsoft\Edge\Application\msedge.exe' | Select-Object -First 1
  $script:edge = Start-Process $e.FullName -PassThru -ArgumentList (@('--headless', '--disable-gpu', '--no-first-run', "--user-data-dir=C:\Users\Public\$profileName", '--remote-debugging-port=9222', '--remote-allow-origins=*') + $more + @($url))
  $e.VersionInfo.ProductVersion
}
$look = "JSON.stringify({url: location.origin, secure: isSecureContext, sw: !!(await navigator.serviceWorker?.getRegistration())?.active, net: document.querySelector('[data-testid=net]')?.textContent, device: document.querySelector('[data-testid=device]')?.textContent, helper: document.querySelector('[data-testid=helper]')?.textContent, body: document.body.innerText.slice(0, 80)})"
$ready = -join [char[]](0x0E1E,0x0E23,0x0E49,0x0E2D,0x0E21,0x0E1E,0x0E34,0x0E21,0x0E1E,0x0E4C) # "ready to print" in Thai
function Look { (Cdp "(async () => $look)()") | ConvertFrom-Json }
function WaitLook($until) { $l = $null; foreach ($i in 1..25) { try { $l = Look; if (& $until $l) { return $l } } catch { $l = "$_" }; Start-Sleep 1 }; throw ($l | ConvertTo-Json -Compress) }
function LanHealth { foreach ($i in 1..40) { $h = Health; if ($h.lan) { return $h }; Start-Sleep -Milliseconds 500 }; throw "lan: $($h.lanError)" }
$name = ''; $server = ''
if ($Move) {
  # A new shop computer. The old one is gone; only its backup file and the recovery key are here.
  Step 'new computer: install' { Install @('--lan', '8443'); $h = LanHealth; "own name for now: $($h.lanHost)" }
  Step 'restore the backup' {
    $f = (Get-ChildItem C:\out\move -Exclude key.txt | Select-Object -First 1).FullName; $k = [regex]::Match((Get-Content C:\out\move\key.txt -Raw), 'AGE-SECRET-KEY-\w+').Value
    $o = & curl.exe -s -H 'Origin: http://localhost:8480' --form-string "key=$k" -F "file=@$f" http://127.0.0.1:8480/api/restore
    Need ($o -match '"bills"') $o; $o }
  Step 'answers under the old name' { $h = LanHealth; $script:name = $h.lanHost; $script:server = "$($h.lanHost):8443"; $h.lanHost }
} else {
Step 'downloaded file, as a shop owner opens it (information only)' {
  Copy-Item C:\kit\PharmaFlowSetup.exe C:\Users\Public\PharmaFlowSetup.exe
  Set-Content C:\Users\Public\PharmaFlowSetup.exe -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3"
  $sig = (Get-AuthenticodeSignature C:\Users\Public\PharmaFlowSetup.exe).Status
  explorer.exe C:\Users\Public\PharmaFlowSetup.exe; Start-Sleep 9
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $w = (Get-Process | Where-Object MainWindowTitle | ForEach-Object { "$($_.Name): $($_.MainWindowTitle)" }) -join ' / '
  $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height
  [Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save('C:\out\download.png')
  $p = (Get-Process | Where-Object { $_.Name -match 'smartscreen|consent|PharmaFlowSetup' } | ForEach-Object Name) -join ','
  Get-Process PharmaFlowSetup, smartscreen -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  "signature $sig, running $p, windows $w, SmartScreen setting $((Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer').SmartScreenEnabled)" }

Step 'two servers with one name: the second is refused' { $o = & C:\kit\lan.test.exe '-test.run' TestOneServerPerName '-test.v' | Out-String; Need ($o -match '--- PASS') $o }
Step 'install the server with HTTPS for the shop' { Install @('--lan', '8443'); $h = LanHealth; $script:name = $h.lanHost; $script:server = "$($h.lanHost):8443"; Api '/api/claim' '{}' | Out-Null; $server }
Step 'firewall rule' {
  $f = (netsh advfirewall firewall show rule name=PharmaFlow verbose) -join "`n"
  Need ($f -match '8443' -and $f -match '5353' -and $f -match 'LocalSubnet' -and $f -match 'Allow') $f; ($f -replace '\s+', ' ') + ' | ' + ((netsh advfirewall show currentprofile state) -join ' ' -replace '\s+', ' ') }
Step 'before joining, Windows does not trust the server' {
  try { Invoke-WebRequest "https://$server/ca.crt" -UseBasicParsing | Out-Null } catch { $m = "$($_.Exception.Message)"; Need ($m -match 'trust|SSL|TLS') $m; return $m }; throw 'trusted too early' }
Step 'a wrong code is refused' {
  $j = Api '/api/join-code' '{}'; $bad = 'AAAA' + $j.code.Substring(4)
  try { Install @('--join', $j.server, '--code', $bad, '--dir', 'C:\Counter', '--data', 'C:\CounterData') } catch { return "$_" }; throw 'accepted' }
Step 'join as a second counter' {
  $j = Api '/api/join-code' '{}'; Need ($j.server -eq $server) $j.server
  Install @('--join', $j.server, '--code', $j.code, '--dir', 'C:\Counter', '--data', 'C:\CounterData')
  $script:joined = (Get-Content C:\out\setup.json.url -Raw).Trim(); $script:joined -replace '#.*', '#...' }
Step 'now Windows trusts it' { (Invoke-WebRequest "https://$server/api/health" -UseBasicParsing).StatusCode }
Step 'Edge opens it without a warning, enrolls, prints through its own helper' {
  $v = Open-Edge 'edge1' $script:joined
  $l = WaitLook { param($l) $l.sw -and $l.device -match 'A' -and $l.helper -eq $ready }
  "Edge $v " + ($l | ConvertTo-Json -Compress) }
# Browsers are stricter with a page from the internet than from the shop network. Let Edge believe that this server is on the
# internet. A new profile, because a page from the service worker keeps the kind of address it was first loaded from.
$v4 = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127|169)' } | Select-Object -First 1).IPAddress
$public = @("--host-resolver-rules=`"MAP $name $v4`"", "--ip-address-space-overrides=${v4}:8443=public")
Step 'page from a public address, with the browser policy' {
  $j = Api '/api/join-code' '{}'; $secret = ($j.code -replace '-', '').Substring(16)
  $null = Open-Edge 'public' ($script:joined -replace '\.\w+$', ".$secret") $public
  $l = WaitLook { param($l) $l.sw -and $l.helper -eq $ready }; "$($l.url)" }
Step 'page from a public address, without the policy: Edge blocks the helper' {
  Remove-Item 'HKLM:\SOFTWARE\Policies\Microsoft\Edge' -Recurse -Force
  $null = Open-Edge 'public' "https://$server/" $public
  $l = WaitLook { param($l) $l.sw -and $l.device -match 'B' }; Start-Sleep 6; $l = Look; Need ($l.helper -ne $ready) 'not blocked'; 'blocked' }
Step 'page from the shop network, without the policy: works' {
  $null = Open-Edge 'edge1' "https://$server/"
  $null = WaitLook { param($l) $l.helper -eq $ready } }
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Step 'uninstall the counter takes everything back' {
  $t = @(Get-ChildItem Cert:\LocalMachine\Root | Where-Object Subject -match 'PharmaFlow').Count
  # The firewall rule and the service belong to the server on this same Windows, so only look at the certificate and policy here.
  Install @('--uninstall', '--dir', 'C:\Counter', '--data', 'C:\CounterData')
  $n = @(Get-ChildItem Cert:\LocalMachine\Root | Where-Object Subject -match 'PharmaFlow').Count
  $left = @((Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Google\Chrome\*' -ErrorAction SilentlyContinue) | Out-String | Select-String $name).Count
  Need ($t -eq 1 -and $n -eq 0 -and $left -eq 0) "$t $n $left"; 'certificate and policy removed' }
Step 'server again, for the host' { Install @('--lan', '8443'); $h = LanHealth; Need $h.claimed 'empty'; "bills $($h.totals.bills)" }
}

# Serve test/lan.mjs: it writes C:\out\cmd.txt, we answer in C:\out\ans.json.
@{ server = $server; ip = @(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127|169)' } | ForEach-Object IPAddress) } | ConvertTo-Json | Set-Content -Encoding utf8 C:\out\lan.json
$r.finished = $true
$r | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 C:\out\result.json
$end = (Get-Date).AddMinutes(8)
while ((Get-Date) -lt $end) {
  Start-Sleep -Milliseconds 300
  if (-not (Test-Path C:\out\cmd.txt)) { continue }
  $c = (Get-Content C:\out\cmd.txt -Raw).Trim(); Remove-Item C:\out\cmd.txt
  try {
    $a = switch ($c) {
      'code' { Api '/api/join-code' '{}' }
      'stop' { Stop-Service PharmaFlow; 'stopped' }
      'start' { Start-Service PharmaFlow; Health }
      'health' { Health }
      'backup' {
        $null = New-Item -ItemType Directory -Force C:\out\move; $b = Api '/api/backup' '{}'
        $f = if (Test-Path $b.file) { Get-Item $b.file } else { Get-ChildItem C:\ProgramData\PharmaFlow -Recurse -Filter (Split-Path $b.file -Leaf) | Select-Object -First 1 }
        Copy-Item $f.FullName C:\out\move
        Copy-Item (Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Filter 'PharmaFlow-*.txt' | Select-Object -First 1).FullName C:\out\move\key.txt
        $b
      }
      'quit' { 'bye' }
    }
    @{ ok = $a } | ConvertTo-Json -Depth 5 | Set-Content -Encoding utf8 C:\out\ans.tmp
  } catch { @{ error = "$_" } | ConvertTo-Json | Set-Content -Encoding utf8 C:\out\ans.tmp }
  Move-Item C:\out\ans.tmp C:\out\ans.json -Force
  if ($c -eq 'quit') { break }
}
Copy-Item C:\ProgramData\PharmaFlow\server\logs\*.log C:\out -ErrorAction SilentlyContinue
shutdown /s /t 2
