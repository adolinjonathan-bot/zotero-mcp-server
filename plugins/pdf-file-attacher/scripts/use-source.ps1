<#
  Points Zotero at this working copy, and nothing else.

  Zotero's proxy-file method installs a plugin from source: a plain text file in
  the profile's extensions directory, named for the add-on ID, whose entire
  contents are the absolute path to the source tree. Repointing an existing
  install is therefore a one-line write.

  Use this rather than repair-profile.ps1 when the profile is healthy and only
  the path has moved. repair-profile.ps1 deletes extensions.json and
  addonStartup.json.lz4 to rebuild a profile whose add-on database was emptied;
  that also de-registers every other plugin, which is why it ends by telling you
  to reinstall DOI Finder and Attanger. There is no reason to pay that cost for
  a path change.

      powershell -ExecutionPolicy Bypass -File scripts\use-source.ps1
#>

$ErrorActionPreference = "Stop"

$prof    = "$env:APPDATA\Zotero\Zotero\Profiles\z02rdhae.default"
$addonID = "autoattach@adolinjonathan-bot.github.io"

# The plugin root is this script's parent directory, so the path is never
# hardcoded and this keeps working wherever the working copy is moved to.
$src = Split-Path -Parent $PSScriptRoot

# Zotero rewrites the extensions directory as it shuts down, so a write made
# while it is running is liable to be discarded without any error.
if (Get-Process zotero -ErrorAction SilentlyContinue) {
    Write-Host "Zotero is running. Quit it completely, then re-run." -ForegroundColor Red
    exit 1
}
if (-not (Test-Path $prof)) { throw "profile not found: $prof" }
if (-not (Test-Path "$src\manifest.json")) { throw "plugin source not found: $src" }
if (-not (Test-Path "$prof\extensions")) {
    New-Item -ItemType Directory -Path "$prof\extensions" | Out-Null
}

$proxy = Join-Path "$prof\extensions" $addonID
$old = if (Test-Path $proxy) { (Get-Content $proxy -Raw).Trim() } else { "" }

# ASCII and no trailing newline: the file's entire contents are the path, and a
# stray byte makes it a path that does not exist.
Set-Content -Path $proxy -Value $src -NoNewline -Encoding ascii

if ($old -and $old -ne $src) { Write-Host "was      $old" }
Write-Host "now      $src" -ForegroundColor Green
$v = (Get-Content "$src\manifest.json" -Raw | ConvertFrom-Json).version
Write-Host ""
Write-Host "Zotero will load $addonID v$v from this working copy on next start."
