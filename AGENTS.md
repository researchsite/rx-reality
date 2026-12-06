# AGENTS.md — RxReality

## Project

RxReality gives a patient standing at a US pharmacy counter a wholesale price anchor for a prescription
(CMS NADAC, weekly public data), a transparent "fair cash" target, a side-by-side of other forms of the same
drug, and a short script for the pharmacist and the doctor when insurance blocks the fill.

Two parts in one repo:

- **Data (Python 3.13, `uv`, httpx, typer, pytest, mypy, ruff):** `src/rxreality/` turns the latest CMS NADAC
  CSV into one compact `data/drugs.json`. Tests in `tests/`.
- **Page (plain HTML, CSS, JavaScript, no build, no framework):** `site/rx-reality/` is the deployable folder.
  It reads `data/drugs.json` in the browser. It is copied into the RawWeights site (`C:\AI\AGentic\rawweightfinal`,
  live at https://rawweights.com/rx-reality/) by `scripts/publish-to-site.ps1`.

The full brief is in `_private/brief/` (PRD, technical guide, the original div-blocks sample); `_private/` is
git-ignored, so a fresh clone does not have it. Where the brief and this file disagree, this file wins and the
reason is in `_private/10_decision_log.md`.

## Setup

```powershell
uv sync
powershell -File scripts/sync-dev-assets.ps1     # dev copies of the live site's design system (git-ignored)
```

## Verify (run before every PR)

```powershell
uv run ruff check .
uv run mypy
uv run pytest -q
node --test site/tests/rx.test.js        # the page's JavaScript; pytest also runs it when node is installed
```

Experiments write to `--out data/cache/<name>.json`, never to `data/drugs.json` (that is the committed file the
page ships).

## Rules

1. **Prices are arithmetic on one public number, never a guess.** Every price shown is computed from the NADAC
   per-unit price in `drugs.json` and the formula in `site/rx-reality/rx.js` (`calcPrices`). No model, no
   estimate, no scraped retail price. The formula constants live in one place and the page prints them.
   Applies to: all of `src/` and `site/`.
   Why: a wrong number at a pharmacy counter costs a person money or a fill; "mostly right" is not good enough.

2. **Every number carries its source date.** The page shows the CMS "As of Date" from the file, and says that
   NADAC is the average pharmacy acquisition cost, not a retail price, and that the page is not medical,
   insurance or legal advice. A sample file says it is a sample.
   Applies to: `site/rx-reality/`, `src/rxreality/` (the `as_of` field).
   Why: old or made-up numbers that look current are the worst failure for a price tool.

3. **Network goes through one module.** All HTTP in Python lives in `src/rxreality/sources/` (the CMS metastore
   and the CSV download). Tests never hit the network (mock with respx; real CSV samples are fixtures in
   `tests/fixtures/`). The page makes only same-origin requests for static files; outbound links (GoodRx, Cost Plus)
   are plain links the person clicks, never fetched.
   Applies to: all of `src/`, `tests/`, `site/`.
   Why: reproducible tests, no abuse of a public API, and nothing a person types ever leaves the browser.

4. **Limits fail loudly (fail-loud guard).** A download that fails, a CSV with missing columns, a latest snapshot
   with fewer than 1,000 drugs, or a `drugs.json` that fails validation must exit non-zero with a clear
   `Error: ...` and must never overwrite `data/drugs.json`. Never return a truncated result as if it were complete.
   Applies to: `src/rxreality/` and `.github/workflows/refresh-nadac.yml`.
   Why: a broken CMS file that silently replaced the data would put wrong prices in front of patients.

5. **Dataset text reaches the page only as text (the HTML rule).** Drug names, units and every other string from
   `drugs.json`, and everything a person types, are written to the page with `textContent`, `createTextNode` or
   the `RX.el` helper; never with `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`,
   `new Function`, `srcdoc`, or a timer given a string. A link target built from data is used only after
   `RX.safeUrl` accepts it (`http:` and `https:` only). Markup the page writes itself (a fixed icon, a fixed
   template) is allowed when no data is in it. `tests/test_site_no_html_writes.py` scans the page and fails on
   any use that is not on its short audited list.
   Applies to: everything in `site/rx-reality/`.
   Why: the original sample built its result cards with `innerHTML` and data strings; that is the exact hole this
   rule closes.

6. **Nothing a person does is stored or sent.** The search text, the quantity, the denial reason, the doctor
   note, the insurance message, the prescription photo and the optional note for the on-device model stay in memory in the tab. No `localStorage`,
   `sessionStorage`, cookie or IndexedDB for them, no request that carries them. The only thing sent to the
   on-device model is non-identifying context (drug name, reason, quantity, the person's optional note), and
   only when the person turns it on (a prescription photo and a rejection-notice photo are the two exceptions to "non-identifying": a photo
   goes to the on-device model only, and the model is told to return no names, member IDs, claim numbers or amounts). Analytics counts page views and clicks only: every input and every area that
   shows what a person typed carries `data-clarity-mask="True"`, and `tests/test_site_pages.py` fails when one
   loses it.
   Applies to: everything in `site/rx-reality/`.
   Why: a medication is health information; a privacy promise that code can break must be tested.

7. **On-device AI never touches a price and is never required.** Chrome's built-in model (`LanguageModel`) may do three things only:
   reword the doctor message; read a prescription photo the person chooses, to propose medicine names, strengths, forms and quantities; and
   read a rejection-notice photo the person chooses, to copy out which medicines were rejected and the message printed for each (the person
   asked for this on 2026-12-05, see `docs/review-findings.md` F9). It is off until the person asks. Its output is shown as text and labelled as
   read or written by the model. For a photo the person must pick the matching medicine before anything is priced, and only the whitelisted
   fields of the answer are kept: for a prescription line `drug_name`, `strength`, `form`, `quantity`, `quantity_unit`, `days_supply`,
   `directions` (`RX.parseScan`); for a rejection `medicine`, `message` (`RX.parseDenialScan`). The model is told to return no names, IDs
   or amounts. A reworded doctor message may contain no number the page did not give (`RX.aiReplyOk`). The photo is processed on the device:
   never uploaded, never stored, never shown back. The deterministic path (typing a name or a message, the template, the built-in samples) is
   always available and is the fallback. No API key, no backend, no bring-your-own-key. The explanation of a rejection comes from a fixed
   table (`RX.DENIALS`), never from the model. The tools offered to the visitor's own agent (`docs/webmcp.md`) are the page's own arithmetic
   and tables: they keep nothing, and their only request is the same-origin read of `drugs.json` (the file the page loads) when the page has not supplied it; no argument goes into that request.
   Applies to: `site/rx-reality/`.
   Why: see rule 1; and the page must work for the many people whose browser has no model.

8. **Async work can be cancelled and cannot render late.** Every fetch uses an `AbortController` or a generation
   token that Clear and a newer start both change; the result is checked against it before it is drawn.
   Applies to: `site/rx-reality/rx.js`.
   Why: a late response drawing over a newer search shows the wrong drug's price.

9. **What is copied is what is shown.** The text the Copy buttons put on the clipboard is built from the same
   values the page renders (drug name, quantity, price), not from a second copy of them.
   Applies to: `site/rx-reality/rx.js`.
   Why: a doctor message that names a different drug than the card is worse than no message.

10. **One idea, one implementation.** The price formula, the search ranking and the unit presets exist once, in
    `site/rx-reality/rx.js`. The Python side only aggregates NADAC rows (median, most common unit, and so on) and
    does not repeat the page's formulas. The page's cases are pinned in `site/tests/rx.test.js`.
    Applies to: `src/` and `site/`.
    Why: two copies drift, and the user sees the one that is wrong.

11. **Every change ships edge-case tests.** Before writing the tests, list the worst cases for the code you
    touched and add one for each: empty input, exactly-at-the-limit input, over-the-limit input, an upstream
    error (404, 403/429, malformed CSV or JSON), a blank or non-numeric price, two writers on one file. Show the
    table in the PR description (see "Before asking for review", item 8).
    Applies to: `tests/`, `site/tests/`, every PR.
    Why: tests written only from the happy path miss the boundary where a bug lives.

12. **Samples and examples are labelled and validated.** Anything shown as an example (the quick-try chips, the
    sample file used in development) is checked by a test against the same validator as the real file, and a
    page showing sample data says so in words.
    Applies to: `tests/fixtures/`, `site/rx-reality/`.
    Why: invented numbers that look real are the failure rule 2 exists to prevent.

## Site rules (CSS and layout)

S1. **RawWeights design system only.** Colours, fonts, radii and shadows come from the `--rw-*` tokens in
    `../includes/brand.css` (check that a token exists in the file before using it). No hard-coded colour in
    `rx.css`, no `#us-hero`-style id selectors; classes are prefixed `rw-rx-`. Light and dark both work because only
    tokens are used.
S2. **The page area is a `<div id="content">`, not `<main>`.** Page styles never target `body`, `footer`,
    `#rw-nav` or `#rw-footer`. Nav and footer come from the site's scripts.
S3. **Same relative paths as the live site.** The page uses `../includes/...` for the site's files and
    `RX.paths.data` (one variable in `rx.js`) for its own data; a path is never written twice.
S4. **Mobile first.** One column up to 900 px, 44 px minimum touch targets for the quantity, chip and copy buttons,
    no horizontal scroll at 360 px, WCAG AA contrast, keyboard operable with a visible focus.
S5. **Every state is designed:** loading, file missing, file invalid, no match, a drug the data does not have
    (with the reason in plain words), offline. No blank area and no raw error text.
S6. **State what is only checked by hand.** There is no browser test harness; list the behaviours checked by hand
    in the PR description.

## Quality gate (definition of done)

A coding task is done only when all of these hold. Findings come from any reviewer (a person, Claude's
`/code-review`, CodeRabbit); each has a type (bug, rule violation, test gap, maintainability) and a severity.

1. **High and Medium findings are fixed**, with a test or a reproduction that fails before the fix and passes after.
2. **Low findings are reported, not silently fixed or dropped.** List each in the final report for the human.
3. **Disagreements need evidence.** To call a finding invalid, cite the code, a test or a reproduction. Only the
   human dismisses a finding.
4. **Checks pass.** Everything under "Verify" passes in this run, and the edge cases of rule 11 are tested.
5. **The review covers the latest commit.** After fixes, review again; a review of an older commit does not count.
6. **Stop when stalled.** A High or Medium finding still open after 3 fix-and-review rounds, or the same finding
   back unchanged: stop and ask.
7. **Final report.** Each finding with type, severity, decision and evidence; the checks run and their results;
   the reviewed commit; the Low findings flagged. Anything at or above Medium unresolved, a check failed or
   skipped, or a stale review: report **NOT DONE** with the blocker.

## Before asking for review (checklist)

1. **Ticket, line by line.** Map every acceptance criterion and edge case to a test or a written decision.
2. **Every input fails cleanly.** For each file, CSV column, API response and CLI argument: missing, unreadable,
   not JSON, wrong shape or types, empty, huge, negative, blank price, non-numeric price. Each ends in `Error: ...`
   and a non-zero exit (Python) or a designed message (page); never a traceback or a half result.
3. **Ambiguity is an error, not a guess** (two CSV files, two rows that tie, two drugs with the same name).
   One documented exception: when a drug name is sold in more than one pricing unit, the build prices
   it in the most common unit (the alphabetically first on a tie) and prints how many such names there are (a tie on class or OTC flag is
   resolved the same way, deterministically, and is not counted), and `docs/drugs-schema.md` says so.
   Reason: failing on it would stop the build for the real file (12 names on 2026-12-02); decided by the owner on 2026-12-05 (`docs/review-findings.md` R2-02).
4. **One source of truth.** Search for an existing helper, constant or regex before writing a new one.
5. **Every fix has a test that fails without it.** At-the-limit cases are tested, not only over and under.
6. **Ask what else a fix touches.** Grep for other callers and other copies of the same idea.
7. **Run it on real data** and read the output: real CMS rows are where a wrong unit or a blank price shows up.
8. **Show the rule 11 table in the PR description:** one row per input read, limit applied and upstream call made;
   the case, and the test that covers it or `N/A: <reason>`. A blank cell is not allowed.
9. **State what the PR does not check** (hand checks, skipped reviewers, known limits).
