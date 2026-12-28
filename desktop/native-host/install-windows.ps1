param(
  [Parameter(Mandatory = $true)]
  [string]$ExtensionId
)

$ErrorActionPreference = "Stop"

$HostName = "com.deutschstream.host"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$NodePath = (Get-Command node).Source
$HostJs = Join-Path $ScriptDir "host.js"
$LauncherBat = Join-Path $ScriptDir "host-launcher.bat"
$ManifestPath = Join-Path $ScriptDir "$HostName.json"

"@echo off`r`n`"$NodePath`" `"$HostJs`" %*`r`n" | Set-Content -Encoding ASCII $LauncherBat

$Manifest = @{
  name            = $HostName
  description     = "DeutschStream Desktop <-> Chrome Vocab Sync Host"
  path            = $LauncherBat
  type            = "stdio"
  allowed_origins = @("chrome-extension://$ExtensionId/")
} | ConvertTo-Json -Depth 4

$Manifest | Set-Content -Encoding UTF8 $ManifestPath

$RegKeys = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"
)

foreach ($Key in $RegKeys) {
  New-Item -Path $Key -Force | Out-Null
  Set-ItemProperty -Path $Key -Name "(Default)" -Value $ManifestPath
}

Write-Host "Installed DeutschStream Native Messaging host ($HostName)" -ForegroundColor Green
Write-Host "Manifest: $ManifestPath"
Write-Host "Allowed origin: chrome-extension://$ExtensionId/"
