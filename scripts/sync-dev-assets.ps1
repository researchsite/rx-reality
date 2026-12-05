# Refresh the git-ignored dev copies in site/ from the live site project and from this repo's data.
# Run from the repo root:  powershell -File scripts/sync-dev-assets.ps1
# Optional: -SiteRepo "C:\path\to\rawweightfinal"
param([string]$SiteRepo = "C:\AI\AGentic\rawweightfinal")

$ErrorActionPreference = "Stop"
$here = Join-Path $PSScriptRoot "..\site"
$root = Join-Path $PSScriptRoot ".."
if (-not (Test-Path (Join-Path $SiteRepo "includes\brand.css"))) { throw "Not the site project: $SiteRepo" }

# Design system, nav, footer and fonts, so the page in site/rx-reality/ uses the same ../includes paths as on the live site.
Remove-Item (Join-Path $here "includes") -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $here "fonts") -Recurse -Force -ErrorAction SilentlyContinue
Copy-Item (Join-Path $SiteRepo "includes") (Join-Path $here "includes") -Recurse
Copy-Item (Join-Path $SiteRepo "fonts") (Join-Path $here "fonts") -Recurse

# Icons and manifest the shared nav script links on every page (without them the preview server logs 404s).
New-Item -ItemType Directory -Force (Join-Path $here "images") | Out-Null
foreach ($f in @("favicon.svg", "site.webmanifest", "images\favicon-32.png", "images\favicon-16.png", "images\apple-touch-icon.png")) {
    $s = Join-Path $SiteRepo $f
    if (Test-Path $s) { Copy-Item $s (Join-Path $here $f) -Force }
}

# The data file the page reads (RX.paths.data in rx.js): the real one when it exists, else the labelled sample.
$dst = Join-Path $here "rx-reality\data"
New-Item -ItemType Directory -Force $dst | Out-Null
$real = Join-Path $root "data\drugs.json"
if (Test-Path $real) {
    Copy-Item $real (Join-Path $dst "drugs.json") -Force
    Write-Host "Copied data\drugs.json (real CMS data)."
} else {
    Copy-Item (Join-Path $root "tests\fixtures\drugs.sample.json") (Join-Path $dst "drugs.json") -Force
    Write-Host "WARNING: data\drugs.json does not exist yet, so the page shows the SAMPLE file (labelled on the page)."
}

Write-Host "Synced includes, fonts, icons and the data file. Preview: python -m http.server 8000 --directory site  ->  http://localhost:8000/rx-reality/"
