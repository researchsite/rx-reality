# RxReality

A wholesale price anchor for prescriptions. When a pharmacy counter quotes an inflated cash price, or insurance blocks the fill
(prior authorization, not covered, high copay, brand only), RxReality shows what pharmacies actually pay (weekly public CMS NADAC data),
a transparent "fair cash" target, other forms of the same drug side by side, and a short script for the pharmacist and the doctor.

- **Prices are plain arithmetic**: `wholesale = NADAC per unit x quantity`, `fair cash = wholesale x 1.15 + $6`. No AI touches a price.
- **Private by construction**: no accounts, no backend, no API keys. What you type stays in the browser tab.
- **Optional**: Chrome's built-in on-device model may reword the doctor message, only when the person turns it on.
- NADAC is the national average pharmacy acquisition cost, **not** a retail price. This is pricing information, not medical, insurance or legal advice.

Live (when published): https://rawweights.com/rx-reality/

## How it fits together

```
data.medicaid.gov (CMS NADAC, weekly CSV)
        |  src/rxreality/  (Python 3.13, typed, tested; fails loudly)
        v
data/drugs.json  (compact, committed, < 500 KB gzipped)
        |  scripts/publish-to-site.ps1
        v
site/rx-reality/  ->  RawWeights site (static page: index.html, rx.css, rx.js, rx-app.js, data/drugs.json)
```

One repo, two parts: the **data pipeline** (`src/`, `tests/`) and the **page** (`site/rx-reality/`, `site/tests/`).
The original brief proposed two repositories and a cross-repo token; this project keeps one and publishes with a script, the way the
HN Radar pages reach RawWeights (see `_private/10_decision_log.md`, kept locally).

## Setup

Needs `uv`, Node 20+, `git`, `gh`. Python 3.13 is installed by `uv`.

```powershell
uv sync
powershell -File scripts/sync-dev-assets.ps1     # dev copies of the RawWeights design system (git-ignored)
python -m http.server 8000 --directory site      # then open http://localhost:8000/rx-reality/
```

Until the data pipeline exists, the page shows a clearly labelled **sample** file (`tests/fixtures/drugs.sample.json`).

## Verify (before every PR)

```powershell
uv run ruff check .
uv run mypy
uv run pytest -q
node --test site/tests/rx.test.js
```

## Commands

| Command | What it does |
|---|---|
| `uv run rxreality --help` | lists the commands (the data commands arrive with the build issues below) |

## Build order

Each line is one GitHub issue, one branch, one PR (`feat/<N>-<slug>`). The text of every ticket is in `_private/05_backlog_issues.md`.

1. **Repo and CI**: this scaffold, pushed; `tests` workflow green.
2. **ETL `build-nadac`**: discover the CSV via the CMS metastore, parse, aggregate, validate, write `data/drugs.json` (fail-loud guard under 1,000 drugs).
3. **Page: search and price card**: ranked search, unit-aware quantity presets, wholesale and fair-cash lines, designed states.
4. **Page: formulations and brand-vs-generic**: sibling forms list, savings callout.
5. **Page: store handoff and counter scripts**: GoodRx and Cost Plus links, the four "insurance blocked it" scripts, Copy buttons.
6. **Page: optional on-device Chrome AI**: reword the doctor message only.
7. **Publish**: `scripts/publish-to-site.ps1` into the RawWeights site, then the site's own job registers the page.
8. **Weekly refresh workflow**: enable `.github/workflows/refresh-nadac.yml` (it opens a PR; it never pushes to `main`).

## Weekly refresh

CMS publishes NADAC weekly. The `refresh-nadac` workflow builds `data/drugs.json` and opens a pull request; after merging it, publish by hand:

```powershell
powershell -File scripts/publish-to-site.ps1            # dry run: lists what it would copy, refuses a sample or stale file
powershell -File scripts/publish-to-site.ps1 -Apply
```

## Repository rules

`AGENTS.md` holds the rules every contributor (human or agent) follows: deterministic prices, dataset text only as text, nothing about a person stored or sent,
fail-loud data guard, edge-case tests, and the quality gate for pull requests. `CLAUDE.md` points Claude Code at it.

## Data source and licence

Data: CMS National Average Drug Acquisition Cost, public domain US government data (data.medicaid.gov). Code: MIT, see `LICENSE`.
Outbound links (GoodRx, Cost Plus Drugs) are plain links the person clicks; this project is not affiliated with either.
