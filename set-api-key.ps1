# Writes your Zotero API key into the Claude MCP config, then tests it against the
# real Zotero API. The key is read directly from you and is never echoed to screen.
#
#   Run:  powershell -ExecutionPolicy Bypass -File set-api-key.ps1

$ErrorActionPreference = "Stop"
$cfgPath = "$env:USERPROFILE\.claude.json"

Write-Host ""
Write-Host "Zotero MCP - API key setup" -ForegroundColor Cyan
Write-Host "--------------------------"
Write-Host "Create a key at https://www.zotero.org/settings/keys"
Write-Host "  - tick 'Allow library access'"
Write-Host "  - tick 'Allow write access' (needed for the 6 write tools)"
Write-Host ""

$secure = Read-Host "Paste your Zotero API key" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
$key = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr).Trim()
[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)

if ([string]::IsNullOrWhiteSpace($key)) { Write-Host "No key entered. Nothing changed." -ForegroundColor Yellow; exit 1 }
if ($key -notmatch '^[A-Za-z0-9]+$') {
    Write-Host "That doesn't look like a Zotero key (expected letters and digits only). Nothing changed." -ForegroundColor Yellow
    exit 1
}

# --- Test the key BEFORE writing it, so a bad key never lands in the config ---
Write-Host ""
Write-Host "Testing key against api.zotero.org..." -NoNewline
$cfgJson = Get-Content $cfgPath -Raw | ConvertFrom-Json
$libId = $cfgJson.mcpServers.zotero.env.ZOTERO_LIBRARY_ID
try {
    $resp = Invoke-WebRequest -Uri "https://api.zotero.org/users/$libId/collections/top?limit=1" `
        -Headers @{ "Zotero-API-Key" = $key; "Zotero-API-Version" = "3" } -UseBasicParsing -TimeoutSec 25
    Write-Host " OK (HTTP $($resp.StatusCode))" -ForegroundColor Green
} catch {
    $code = $_.Exception.Response.StatusCode.value__
    Write-Host " FAILED (HTTP $code)" -ForegroundColor Red
    if ($code -eq 403) { Write-Host "  -> Key rejected. Check it was copied fully and has 'Allow library access'." -ForegroundColor Yellow }
    else { Write-Host "  -> $($_.Exception.Message)" -ForegroundColor Yellow }
    Write-Host "Config NOT modified." -ForegroundColor Yellow
    exit 1
}

# --- Check write permission (non-fatal, just informational) ---
try {
    $keyInfo = Invoke-RestMethod -Uri "https://api.zotero.org/keys/current" `
        -Headers @{ "Zotero-API-Key" = $key; "Zotero-API-Version" = "3" } -TimeoutSec 25
    $acc = $keyInfo.access.user
    $canWrite = $acc.write -eq $true
    Write-Host ("Key permissions: library={0} write={1}" -f $acc.library, $acc.write) -ForegroundColor Gray
    if (-not $canWrite) {
        Write-Host "  Note: no write access - the 6 write tools will fail with 403." -ForegroundColor Yellow
    }
} catch { Write-Host "(couldn't read key permissions; continuing)" -ForegroundColor Gray }

# --- Write it in, with a backup ---
# Delegated to Node: PowerShell 5.1's Set-Content -Encoding utf8 writes a BOM,
# which would leave .claude.json unparseable.
Write-Host ""
$env:ZOTERO_KEY_INPUT = $key
node "$PSScriptRoot\write-key.mjs"
$writeFailed = ($LASTEXITCODE -ne 0)
$env:ZOTERO_KEY_INPUT = $null
if ($writeFailed) { Write-Host "Failed to update config." -ForegroundColor Red; exit 1 }

Write-Host ""
Write-Host "Key saved to $cfgPath" -ForegroundColor Green
Write-Host ""
Write-Host "NEXT: fully restart Claude, then ask it to search your Zotero library." -ForegroundColor Cyan
Write-Host "      (Optional full check:  npm run verify:live)"
Write-Host ""
