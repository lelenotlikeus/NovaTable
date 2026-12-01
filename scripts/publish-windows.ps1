param([switch]$LocalOnly, [string]$SshTarget, [string]$IdentityFile)
$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$config = Get-Content (Join-Path $projectRoot "src-tauri\tauri.conf.json") | ConvertFrom-Json
$version = $config.version
$releaseBase = ([uri]$config.plugins.updater.endpoints[0]).GetLeftPart([UriPartial]::Authority)
function Assert-ForgeReleaseHost([string]$ApiBase) {
  try { $health = Invoke-RestMethod "$ApiBase/health" -TimeoutSec 10 }
  catch { throw "Cannot verify Forge at $ApiBase/health; nothing was published." }
  if ($health.status -ne "ok" -or $health.forge -ne $true) {
    throw "Forge is not ready at $ApiBase/health; nothing was published."
  }
}
if (-not $LocalOnly) {
  if (-not $SshTarget -or -not $IdentityFile) { throw "Specify -SshTarget and -IdentityFile, or use -LocalOnly to prepare the release." }
  Assert-ForgeReleaseHost "$releaseBase/api"
}
$signingKey = Join-Path $env:USERPROFILE ".tauri\novatable.key"
$signingPassword = Join-Path $env:USERPROFILE ".tauri\novatable.password"
if (-not (Test-Path $signingKey)) { throw "Missing updater signing key: $signingKey" }
if (-not (Test-Path $signingPassword)) { throw "Missing updater signing password: $signingPassword" }

$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $signingKey -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = Get-Content $signingPassword -Raw
$env:VITE_API_URL = "$releaseBase/api"
npm --prefix $projectRoot run tauri -- build --bundles nsis
if ($LASTEXITCODE -ne 0) { throw "Windows build failed; nothing was published." }

$bundle = Join-Path $projectRoot "src-tauri\target\release\bundle\nsis\NovaTable_${version}_x64-setup.exe"
$signatureFile = "$bundle.sig"
if (-not (Test-Path $bundle) -or -not (Test-Path $signatureFile)) { throw "Tauri did not create the signed Windows updater artifacts." }

$release = Join-Path $projectRoot ".release-site"
$downloads = Join-Path $release "downloads"
$updates = Join-Path $release "updates"
New-Item -ItemType Directory -Force -Path $release, $downloads, $updates | Out-Null
Copy-Item (Join-Path $projectRoot "site\*") $release -Recurse -Force
Copy-Item (Join-Path $projectRoot "public\novatable-logo.svg") $release -Force
Copy-Item (Join-Path $projectRoot "public\magic-card-back.png") $release -Force
Copy-Item (Join-Path $projectRoot "public\astral-table.webp") $release -Force
Copy-Item $bundle (Join-Path $downloads "NovaTable_${version}_x64-setup.exe") -Force
Copy-Item $bundle (Join-Path $downloads "NovaTable-latest_x64-setup.exe") -Force

$manifest = @{
  version = $version
  notes = "NovaTable $version beta update"
  pub_date = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  platforms = @{
    "windows-x86_64" = @{
      signature = (Get-Content $signatureFile -Raw).Trim()
      url = "$releaseBase/downloads/NovaTable_${version}_x64-setup.exe"
    }
  }
}
$manifestJson = $manifest | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText((Join-Path $updates "latest.json"), $manifestJson, [System.Text.UTF8Encoding]::new($false))
if ($LocalOnly) { Write-Output "Prepared NovaTable $version in $release"; exit 0 }

$sshOptions = @("-i", $IdentityFile, "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes")
$remotePublic = "${SshTarget}:/opt/novatable/public"
ssh @sshOptions $SshTarget "mkdir -p /opt/novatable/public/downloads /opt/novatable/public/updates"
if ($LASTEXITCODE -ne 0) { throw "Cannot reach release host." }
$siteFiles = @("index.html", "styles.css", "site.js", "novatable-logo.svg", "magic-card-back.png", "gameplay-preview.webp", "astral-table.webp", "novatable-social.jpg") |
  ForEach-Object { Join-Path $release $_ }
scp @sshOptions @siteFiles "$remotePublic/"
if ($LASTEXITCODE -ne 0) { throw "Site upload failed." }
scp @sshOptions (Join-Path $downloads "NovaTable_${version}_x64-setup.exe") (Join-Path $downloads "NovaTable-latest_x64-setup.exe") "$remotePublic/downloads/"
if ($LASTEXITCODE -ne 0) { throw "Installer upload failed." }
scp @sshOptions (Join-Path $updates "latest.json") "$remotePublic/updates/latest.json.tmp"
if ($LASTEXITCODE -ne 0) { throw "Updater manifest upload failed." }
ssh @sshOptions $SshTarget "mv /opt/novatable/public/updates/latest.json.tmp /opt/novatable/public/updates/latest.json"
if ($LASTEXITCODE -ne 0) { throw "Updater manifest activation failed." }
Write-Output "Published NovaTable $version to $releaseBase"
