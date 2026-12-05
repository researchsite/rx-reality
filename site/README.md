# RxReality site

The page for RxReality: plain HTML, CSS and JavaScript, no build step, no framework. It is built here so every change goes through the normal
pull request and review flow, then it is copied into the RawWeights site as one folder (`/rx-reality/`) by `scripts/publish-to-site.ps1`.

## Layout

```
site/
  README.md              this file
  rx-reality/            THE deployable folder (self-contained; paths inside are relative)
    index.html           the page: hero + search, filters, results, price card, scripts. 
    rx.css               styles: only --rw-* design tokens, classes prefixed rw-rx- (AGENTS.md S1)
    rx.js                helpers and the one implementation of the maths, search and scripts (window.RX; also require()-able by Node tests)
    rx-app.js            the page controller: only DOM wiring, it asks RX for every number and text
    sample-prescription.svg, sample-rejection.svg  made-up pictures for the demo-mode sample buttons (labelled SAMPLE on the image)
    data/drugs.json      dev copy (git-ignored): the real data/drugs.json, or the labelled sample, put there by scripts/sync-dev-assets.ps1
  tests/rx.test.js       Node tests for rx.js (node --test site/tests/rx.test.js); pytest runs them too when node is installed
  includes/, fonts/      dev copies of the RawWeights design system, nav, footer and fonts (git-ignored; synced)
```

The page uses the **same relative paths as the live site** for the site's own files (`../includes/brand.css`, `../includes/rw-nav.js`,
`../includes/rw-footer.js`), which is why `includes/` sits next to `rx-reality/` here. The page works unchanged in both places.

## Design

RawWeights design system only: `--rw-*` tokens (check a token exists in `includes/brand.css` before using it; `tests/test_site_pages.py` does),
Space Grotesk and Inter via the site's fonts, `rw-rx-` class prefix, a `<div id="content">` page area (not `<main>`), the site's nav and footer.
No hard-coded colours, so dark mode comes for free. The visual structure (hero with search, quick-try chips, KPI strip, filter column, result
cards, detail card with the two price cells, scripts tabs) comes from the `rx-reality-div-blocks` sample, rebuilt on the tokens and without its
`innerHTML`, inline styles, id selectors and invented numbers.

## Data

`rx.js` reads `./data/drugs.json` (one variable, `RX.paths.data`) and validates it with `RX.validateDrugs` before drawing anything; the schema is in
`docs/drugs-schema.md`. A missing, invalid or empty file ends in a visible state with a retry button, never a blank page.

## Run it

```powershell
powershell -File scripts/sync-dev-assets.ps1
python -m http.server 8000 --directory site       # http://localhost:8000/rx-reality/   (a server, not file://, because the page uses fetch)
```

## Checked by hand (no browser test harness yet)

Light and dark, 360 px wide, keyboard only (Tab order, visible focus, Escape/Enter), the data file renamed once (error state and "Try again"),
an empty search, a search with no match. List these in every PR that changes the page (AGENTS.md S6).

## Publishing

`scripts/publish-to-site.ps1` (dry run, then `-Apply`) copies `index.html`, `rx.css`, `rx.js`, `rx-app.js` and the real `data/drugs.json` into the site project's
`rx-reality/` folder. The site's own job registers nav, sitemap and `llms.txt`. The Cloudflare cache may serve an old `rx.css`/`rx.js` for hours after a
deploy: compare a plain `curl` of the live file with the repo copy, and ask the site owner to purge if they differ.

## Cache version

`index.html` loads `rx.css`, `rx.js` and `rx-app.js` with the same `?v=YYYYMMDD`. Change all three together whenever one of those files changes (a test checks they match, not that you bumped them), so a browser never mixes an old and a new file.

## Tabs, demo mode and the "i" icons

The page has four tabs (Price a medicine, Scan a prescription, Insurance said no, My list). The address picks the tab and demo mode:
`#scan`, `#insurance`, `#list`, and `#demo` or `?demo` (combine: `#scan&demo`). Demo mode only shows the quick tries, the example chips and the
sample buttons, so regular visitors are never shown samples. Every medical or insurance word has a round **i** that opens a plain-English note
from `RX.GLOSSARY` (tests check each key used on the page exists). Demo pictures for presentations are in `_private/demo/` (not committed).
