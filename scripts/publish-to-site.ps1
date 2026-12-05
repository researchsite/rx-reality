# Copy the RxReality page from site/rx-reality/ into the live RawWeights site project.
# Dry run by default: it only lists what it would do. Add -Apply to copy.
#   powershell -File scripts/publish-to-site.ps1            # list
#   powershell -File scripts/publish-to-site.ps1 -Apply     # copy
# Optional: -SiteRepo "C:\path\to\rawweightfinal"
#
# Layout (the folder is self-contained; paths inside are relative, so the page works in both places):
#   site/rx-reality/index.html, rx.css, rx.js, rx-app.js  ->  rx-reality/
#   data/drugs.json (the REAL file)             ->  rx-reality/data/drugs.json
#   assets/og/rx-reality-og.png (share image)   ->  images/rx-reality-og.png  (the site's own /images folder, like its other share images)
# It refuses to publish the labelled sample file, a file older than 14 days, or a file that fails the checks below.
# It never touches the site's includes/ (nav, footer, brand.css) and does not register the page: the site's own job
# does nav, ?v=, sitemap and llms.txt (see _private/guides/publish_runbook.md, kept locally).
param([string]$SiteRepo = "C:\AI\AGentic\rawweightfinal", [switch]$Apply, [int]$MaxAgeDays = 14)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$src = Join-Path $root "site\rx-reality"
if (-not (Test-Path (Join-Path $SiteRepo "includes\brand.css"))) { throw "Not the site project: $SiteRepo" }

# The data file: the real one from data/, never the dev copy (which may be the sample).
$dataFile = Join-Path $root "data\drugs.json"
if (-not (Test-Path $dataFile)) { throw "data\drugs.json does not exist: build it first (see README, build order)" }
$json = Get-Content $dataFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($json.source -match "SAMPLE") { throw "data\drugs.json is the labelled sample: refusing to publish it" }
if (-not $json.as_of -or $json.count -ne $json.drugs.Count -or $json.count -lt 1000) { throw "data\drugs.json failed the shape check (as_of, count, at least 1000 drugs)" }
$age = ((Get-Date) - [datetime]::ParseExact($json.as_of, "yyyy-MM-dd", $null)).TotalDays
if ($age -gt $MaxAgeDays) { throw "data\drugs.json is as of $($json.as_of), $([int]$age) days old (limit $MaxAgeDays): refresh it first" }

$plan = @()   # @{ From = <full path>; To = <path relative to the site project> }
foreach ($f in @("index.html", "rx.css", "rx.js", "rx-app.js", "rx-webmcp.js", "webmcp-tools.json", "sample-prescription.svg", "sample-rejection.svg")) {
    $p = Join-Path $src $f
    if (-not (Test-Path $p)) { throw "Missing $p" }
    $plan += @{ From = $p; To = "rx-reality\$f" }
}
$plan += @{ From = $dataFile; To = "rx-reality\data\drugs.json" }
$og = Join-Path $root "assets\og\rx-reality-og.png"
if (-not (Test-Path $og)) { throw "Missing $og" }
$plan += @{ From = $og; To = "images\rx-reality-og.png" }

foreach ($p in $plan) {
    $dst = Join-Path $SiteRepo $p.To
    if ($Apply) {
        New-Item -ItemType Directory -Force (Split-Path $dst) | Out-Null
        Copy-Item $p.From $dst -Force
        Write-Host "copied  $($p.To)"
    } else {
        Write-Host "would copy  $($p.To)"
    }
}
Write-Host "data as of $($json.as_of), $($json.count) drugs"
if (-not $Apply) { Write-Host ""; Write-Host "Dry run. Add -Apply to copy." }
else { Write-Host ""; Write-Host "Next, in the site project: git add rx-reality images/rx-reality-og.png  (explicit paths, never git add -A), commit, PR into gh-pages." }
