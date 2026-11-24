# Authenticode signing hook for `bundle.windows.signCommand` (Tauri calls it for the app
# .exe, the NSIS installer/uninstaller and the MSI, BEFORE updater signatures are made).
#
# Modes (picked by which environment variables are set; secrets come from GitHub Actions):
#   1. PFX certificate (OV from any CA, e.g. Certum/Sectigo/SSL.com exported key):
#        WINDOWS_CERT_PFX_BASE64, WINDOWS_CERT_PASSWORD
#   2. Azure Artifact Signing (formerly Trusted Signing), via trusted-signing-cli:
#        AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET,
#        AZURE_SIGNING_ENDPOINT, AZURE_SIGNING_ACCOUNT, AZURE_SIGNING_PROFILE
# Nothing is printed except the file name and the result. Never echo secrets.
param([Parameter(Mandatory = $true)][string]$File)
$ErrorActionPreference = "Stop"
$timestamp = "http://timestamp.digicert.com"

function Find-SignTool {
  $kits = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1
  if (-not $kits) { throw "signtool.exe not found (Windows SDK)" }
  return $kits.FullName
}

if ($env:AZURE_SIGNING_ACCOUNT -and $env:AZURE_CLIENT_SECRET) {
  Write-Host "Signing (Azure Artifact Signing): $(Split-Path $File -Leaf)"
  & trusted-signing-cli -e $env:AZURE_SIGNING_ENDPOINT -a $env:AZURE_SIGNING_ACCOUNT -c $env:AZURE_SIGNING_PROFILE -d "VVVion Space" $File
  if ($LASTEXITCODE -ne 0) { throw "trusted-signing-cli failed ($LASTEXITCODE)" }
}
elseif ($env:WINDOWS_CERT_PFX_BASE64) {
  Write-Host "Signing (PFX): $(Split-Path $File -Leaf)"
  $pfx = Join-Path $env:RUNNER_TEMP "vv-codesign.pfx"
  try {
    [IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:WINDOWS_CERT_PFX_BASE64))
    $signtool = Find-SignTool
    & $signtool sign /fd SHA256 /td SHA256 /tr $timestamp /d "VVVion Space" /f $pfx /p $env:WINDOWS_CERT_PASSWORD $File | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "signtool failed ($LASTEXITCODE)" }
  }
  finally {
    Remove-Item $pfx -Force -ErrorAction SilentlyContinue
  }
}
else {
  Write-Host "No code signing secrets: $(Split-Path $File -Leaf) left unsigned"
}
