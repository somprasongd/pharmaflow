# Opens a clean Windows and runs test.ps1 in it. Results: sandbox\out\result.json
# -Power runs power.ps1, -Lan runs lan.ps1, -Move FOLDER starts a new shop computer from the backup in FOLDER (test/lan.mjs does that).
# -Keep leaves it open with the shop page, to try by hand.
param([switch]$Keep, [switch]$Lan, [switch]$Power, [string]$Move)
$here = $PSScriptRoot
$root = Split-Path $here
New-Item -ItemType Directory -Force "$here\out" | Out-Null
Remove-Item "$here\out\*" -Recurse -Force
Copy-Item "$root\build\helper.test.exe", "$root\build\lan.test.exe" "$root\dist" -Force
if ($Move) { Copy-Item $Move "$here\out\move" -Recurse }
@"
<Configuration>
  <Networking>$(if ($Lan -or $Move) { 'Enable' } else { 'Disable' })</Networking>
  <MappedFolders>
    <MappedFolder><HostFolder>$root\dist</HostFolder><SandboxFolder>C:\kit</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$here</HostFolder><SandboxFolder>C:\test</SandboxFolder><ReadOnly>true</ReadOnly></MappedFolder>
    <MappedFolder><HostFolder>$here\out</HostFolder><SandboxFolder>C:\out</SandboxFolder><ReadOnly>false</ReadOnly></MappedFolder>
  </MappedFolders>
  <LogonCommand><Command>powershell -ExecutionPolicy Bypass -WindowStyle Normal -File C:\test\$(if ($Power) { 'power.ps1' } else { 'test.ps1' }) $(if ($Keep) { '-Keep' }) $(if ($Lan) { '-Lan' }) $(if ($Move) { '-Move' })</Command></LogonCommand>
</Configuration>
"@ | Set-Content -Encoding utf8 "$here\out\clean.wsb"
Start-Process "$here\out\clean.wsb"
