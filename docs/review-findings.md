# Review findings log

One place to track what reviewers found, what was decided and where it stands. Add a new round at the top of "Rounds" each time; never delete a row (change its status instead).

**Status values:** `Fixed` (a change and a test), `Partly` (some of it fixed, the rest has its own open row), `Declined` (not changed, with evidence), `Open` (not decided or not done yet).
**Severity** is the reviewer's word (critical, major, minor, trivial). The quality gate in `AGENTS.md` applies: major and above must be fixed or declined with evidence by a person.

## Scoreboard (update after every round)

| Reviewer | Rounds | Found | Valid and fixed | Valid, partly fixed | Valid, fixed a different way | Rejected as wrong | Still to do |
|---|---|---|---|---|---|---|---|
| **CodeRabbit CLI** (R1, whole branch `feat/agent-tools-scan-prices`) | 1 | **25** | **23** | **1** (F17) | **1** (F9: the rule was out of date) | **0** | 1 follow-up (L15) and 2 decisions for the owner (F2, F9) |
| Built-in `/code-review` (earlier, 13 rounds over the ETL, the page, the scans and the tabs) | 13 | about 119 | about 76 | not tracked | not tracked | 0 | about 41 reports of Low items, mostly repeats; the 16 distinct ones still open are L1 to L16 below |

How reliable these numbers are: the CodeRabbit row is exact (every finding has its own row in R1). The built-in row is **reconstructed from my round summaries, not logged finding by finding**, so treat it as an estimate (plus or minus a few). Nothing was rejected as wrong in either: where I disagreed (F9) the finding was right and the rule was stale.

**Next round:** run CodeRabbit on every branch of the stack (commands in `_private/PUBLISH_CHECKLIST.md`), paste the output, and each finding becomes a row here: R2, R3 and so on. The totals above are then recomputed.

## Rounds

### R1: CodeRabbit CLI, branch `feat/agent-tools-scan-prices` against `main`, 2026-12-05

25 findings (13 major, 9 minor, 3 trivial). Fixed in commit `e527b41`. Decision made by Claude; **a person should confirm F9 (a rule changed) and F2 (a stricter rule for a missing unit).**

| ID | Sev | Where | Finding | Decision | What changed | Test |
|---|---|---|---|---|---|---|
| F1 | minor | `docs/webmcp.md` | Wrong Chrome version for `document.modelContext` (it moved from `navigator.modelContext`) | Fixed (hedged) | I cannot check the Chrome release notes from here, so the docs no longer name a version; they say the entry point moved between builds, the page registers on whichever exists, and point to developer.chrome.com | `docs/webmcp.md` read; `rx-webmcp.js` already uses `document.modelContext \|\| navigator.modelContext` |
| F2 | major | `rx.js` `unitKind` | An omitted `quantity_unit` was treated as a count, so "30" priced 30 pieces | Fixed | `unitKind('')` is `unknown` and never fits; the scan prompt now asks the model to write `count` for a plain number such as `#90`; the agent tool documents it; an unknown unit came back as `needs_quantity` / the card asks. REVISED on the owner's request (2026-12-05): a missing unit now gets a default that is flagged ASSUMED on the page and `quantity_assumed: true` for an agent; only a small number for a gram or mL medicine still asks | `F2 unitKind and scanQuantity ...`, `F2 rx_price_prescription ...` |
| F3 | major | `rx-app.js` scan card | A fallback candidate list preselected its first option and priced it; "Add everything" could save it | Fixed | Several matches, or a match that needed the strength/form dropped, start on "Choose the matching medicine..." and nothing is priced, added or opened until a choice is made | `test_a_scan_card_prices_nothing_until...`, browser run |
| F4 | trivial | `rx.js` `rx_search_medicines` | Sorted the same query twice; total came from a different filter | Fixed | One ranked and filtered set; `total_matches` is its length | `F4 rx_search_medicines ...` |
| F5 | major | `rx.js` `matchScan` | A match that dropped the prescription's form still said `exact: true` | Fixed | `exact` needs the strength and, when given, the form to be in the query that matched; `tablet`/`capsule` match `TAB`/`CAP` in the file so real data still matches | `F5 matchScan ...`, `F5 rx_price_prescription ...` |
| F6 | minor | `rx.js` | Line price and subtotal rounded differently (2.675) | Fixed | One `toCents`/`centsText`; `money`, list rows, totals and agent numbers all use it | `F6 one rounding ...` (two tests) |
| F7 | major | `src/rxreality/build.py` | A truncated CSV row (missing last cell) was read as a blank generic price; with 1,000 good drugs the build could replace `data/drugs.json` | Fixed | Any row with a missing or extra cell is a `BuildError` naming the line; an explicit blank cell is still accepted | `test_a_row_missing_only_its_last_cell...`, `...extra_cell...`, `...truncated_row_cannot_pass_the_drug_guard...` |
| F8 | minor | `AGENTS.md` rule 7 vs `parseScan` | Rule said six fields; the parser keeps seven (`quantity_unit` was added) | Fixed | Rule 7 now lists the fields of a prescription line and of a rejection; the unit is needed so a tube is never priced as a gram | rule text; `parseScan ...` tests |
| F9 | major | `rx-app.js` rejection-notice scan | Rule 7 allowed only two model tasks; the rejection photo is a third | **Declined as written; the rule was the stale part** | The person asked for this feature ("Insurance rejected provide scan option also here", 2026-12-05). Rule 7 now names three tasks, keeps every other limit (on-device, never uploaded or stored, person confirms, table does the explaining, only `medicine` and `message` kept). Removing the feature was the other option: **please confirm** | rule 7 text; `parseDenialScan ...`, `the built-in sample rejection notice ...` |
| F10 | minor | `rx-webmcp.js` | `RxReality.call` could throw instead of rejecting | Fixed (stronger) | `call` builds its promise around `execute`; every tool also catches sync throws and rejections and answers `{error}`, so a hostile argument can neither throw nor reject | `F10 every tool answers with an object ...` |
| F11 | major | `rx.js` `resolveMedicine` | "warfarin 5" matched the only row `WARFARIN 15 MG` and was priced | Fixed | A partial name is accepted as unique only if its numbers appear as whole numbers in the row; the discovery search stays broad | `F11 resolveMedicine ...`, `F11 rx_price ...` |
| F12 | major | `rx-app.js` | `skipped` lines were dropped silently ("2 medicines") | Fixed | The card list says how many lines could not be read and to check the photo (prescription and rejection notice); `parseDenialScan` also reports `skipped` | `F12 parseDenialScan ...`, `test_lines_the_scan_could_not_read...`, browser run |
| F13 | major | `rx.js` `rx_price_prescription` | A blank line was dropped; the result looked complete | Fixed | Every input line is answered with its number (`unreadable` for a bad one), over-limit lines are counted, and the totals say `partial: true` | `F13 rx_price_prescription ...` |
| F14 | major | `rx.js` `explainDenial` | "Reject 65 and 70" lost the product-exclusion explanation | Fixed | The coverage-outranks rule applies only to overlapping WORDS; an explicit code 70 keeps its card | `F14 explainDenial ...` |
| F15 | minor | `rx-app.js` bulk add | An unmatched line was not counted in the summary | Fixed | An unmatched card counts as "needs attention" | `test_bulk_add_reports ...`, browser run |
| F16 | major | `rx-app.js` | "What to say at the pharmacy" opened the price card with no quantity (default or an old one) | Fixed | It stays on the scan card until a medicine is chosen and a quantity typed, then passes that quantity | `test_the_price_card_of_a_scan_is_not_opened...`, browser run |
| F17 | trivial | `rx-app.js` | List note hard-coded `$6` | Partly | The dynamic note uses `RX.DISPENSING_FEE`. The static page text and the glossary still say "$6" (see L15) | `test_the_page_uses_the_shared_dispensing_fee_constant...` |
| F18 | minor | `rx-app.js` | Sample button showed an error when the model failed | Fixed | A failing model on a sample run (not a cancel) shows the printed sample answer; real photos still show the error | `test_a_sample_run_falls_back...`, browser run |
| F19 | minor | `rx-app.js` | A clipboard answer for replaced text marked the wrong button / selected the wrong text | Fixed | The callback is ignored when the text on screen has changed | `test_a_clipboard_answer_for_replaced_text_is_ignored` |
| F20 | minor | `rx-app.js` | Two lines for one medicine were both reported as "added" | Fixed | Added and updated are counted separately, with a note that the later quantity replaced the earlier | `test_bulk_add_reports ...`, browser run |
| F21 | major | `rx-app.js` | Agent readiness resolved before the draw; a failed draw left it resolved | Fixed | Resolved after a successful draw; a failed draw rejects it and makes a fresh one, like a failed load | `test_the_agent_is_told_ready_only_after_the_page_drew_the_data` |
| F22 | major | `rx.js` `aiReplyOk` | A reworded doctor message could still state a price ("wants 450"); keywords are not a guarantee | Fixed (stronger) | A reply may contain no number the page did not give: only the medicine name's digits, the quantity asked about and the person's own note; no spelled-out numbers either. The keyword filter stays as a second layer. This is a boundary the page can check, not a word list | `F22 aiReplyOk ...` (two tests) |
| F23 | major | `rx.js` agent answers | Sample-data answers did not say "sample" in words | Fixed | Every data-backed tool answer carries `sample_data: true` and a `SAMPLE DATA` sentence at the start of its message | `F23 agent answers about SAMPLE data ...` |
| F24 | trivial | `site/tests/rx.test.js` | Test used its own copy of the class and unit term maps | Fixed | The maps live in `rx.js` (`RX.KIND_TERM`, `RX.UNIT_TERM`); the page reads them; the test reads the same | `F24 the term of every class and unit ...` |
| F25 | minor | `rx-webmcp.js` | A duplicate `registerTool` rejects (a promise) and logged an unhandled rejection | Fixed | The returned promise gets a handler | `test_the_webmcp_file_never_throws_out_of_call...` |

### R2: CodeRabbit (second pasted batch of about 30), 2026-12-05

The batch was pasted by the person and fixed on `fix/r2-page` (commit 2ff29f2), `fix/r2-etl` (ea9c874) and `feat/assumed-unit`. Each fix has a test named `R2-NN` in `site/tests/rx.test.js` or a named test in `tests/`. The finding text of the rows without an `R2-NN` test lives in that commit message, not here.

| ID | Area | Decision | Test |
|---|---|---|---|
| R2-02 | one drug name sold in more than one unit stopped the real build (12 names on 2026-12-02) | Decided by the owner on 2026-12-05: price it in the most common unit, the alphabetically first on a tie, print how many names; documented in `docs/drugs-schema.md` and AGENTS.md checklist item 3 | `test_build.py` mixed-unit tests |
| R2-03 | copied list from the sample file | Fixed: it says it is a sample, through the agent too | R2-03 (two tests) |
| R2-04 | Cost Plus shipping or fee quoted on the page | Fixed: no fixed figure | `test_site_pages.py` R2-04 |
| R2-05 | "patient not covered" and "drug not covered" together | Fixed: both explanations kept | R2-05 |
| R2-06 | reworded doctor message could swap the clinical request | Fixed: the request is fixed text, the reply is dropped if it changes it | R2-06 (four tests) |
| R2-08 | "3 refills remaining" read as no refills | Fixed | R2-08 |
| R2-09 | a combination row priced as the single medicine | Fixed: it is asked about, never priced | R2-09 (two tests) |
| R2-11 | prior authorization wording | Fixed: the plan decides | R2-11 |
| R2-14 | unreadable and over-limit lines not told apart | Fixed | R2-14 |
| R2-19 | a device count fitted any product | Fixed | R2-19 |
| R2-23 | formula text written twice | Fixed: filled from the constants | R2-23 |
| R2-24 | MCG row satisfied a mg strength | Fixed | R2-24 |
| R2-30 | half-cent rounding on the binary product | Fixed | R2-30 |
| ETL | strict CSV quoting, lock around the stale check and write, no redirects | Fixed (`fix/r2-etl`) | `test_build.py`, `test_cms_source.py` |
| R2-31 | t8: the refresh concurrency group was not pinned | Fixed (`feat/t8-weekly-refresh`) | `test_workflows.py` |
| rest (IDs 01, 07, 10, 12, 13, 15 to 18, 20 to 22, 25 to 29) | the other R2 findings | Fixed in commits 2ff29f2 and ea9c874, **but the per-finding text, severity and test were not recorded, so these are not individually verified** (CodeRabbit flagged this) | none recorded |

Also in this round, from the person: a unitless prescription number now gets a default flagged **ASSUMED** (revises F2: a small bare number for a gram or mL medicine still asks), and WebMCP tools now answer a question such as "What does acyclovir cost?" and read `drugs.json` when the page has not searched (`fix/webmcp-natural-queries`, tests WM1 to WM5).

Honest limit: the CLI reviews of this round were rate-limited, so the stacked branches got their CodeRabbit review on the pull request instead (PR #7).

### R3: CodeRabbit on pull request 7 (`fix/webmcp-natural-queries` against `main`, reviewed commit e56a442), 2026-12-05

25 inline findings: 14 Major, 9 Minor, 1 Trivial, 1 security (Minor). **All 25 valid, all fixed or covered, none rejected.** Tests are named `R3 ...` in `site/tests/rx.test.js`, or are in `tests/`.

| # | Where | Severity | Finding | Decision and change |
|---|---|---|---|---|
| 1 | `docs/webmcp.md:11` | Minor | Docs promised per-tool repair that the bridge does not do | Fixed: the doc states the rule (the nav sets `data-rw-nav-init`: then `rx-webmcp.js` registers none; otherwise all ten) |
| 2 | `docs/webmcp.md:21` | Minor | "No requests" contradicted the `drugs.json` fallback | Fixed: the fallback is stated as the one same-origin read, with no argument in it, in the doc (3 places) and AGENTS.md rule 7 |
| 3 | `docs/webmcp.md:128` | Minor | Example said the plan wants the doctor's approval | Fixed: the plan decides, the doctor's office sends the request |
| 4 | `rx-app.js:288` | Major | An assumed amount carried to another medicine without its warning | Fixed: another medicine gets its own default; test pin `test_an_assumed_amount_follows_the_card_not_the_medicine` |
| 5 | `rx-app.js:453` | Minor | An older Copy failure could replace a newer success | Fixed: one counter per Copy button (`copyPress`) |
| 6 | `rx-app.js:594` | Major | "See price" on a list row dropped the ASSUMED flag | Fixed: carried through; typing a number still clears it |
| 7 | `rx-app.js:734` | Major | A scanned notice's script used whichever medicine was open | Fixed: the button looks up the notice's own medicine, the person picks the row, then the script uses that reason |
| 8 | `rx-app.js:885` | Major | One exact scan match was priced before the person confirmed it | Fixed: every scan card starts on the prompt (rule 7 as written) |
| 9 | `rx.js:385` | Major | A reply could add a second clinical request | Fixed: the words around the fixed request must be friendly words, the visitor's own note or the medicine name; test `R3 aiReplyOk: a second request ...` |
| 10 | `rx.js:684` | Major | A first-word match priced a combination as the single medicine | Fixed: every other scanned word must be a salt, a form, or a word of the row; test `R3 matchScan` |
| 11 | `rx.js:705` | Major | "pen" matched inside "penicillin" | Fixed: whole word |
| 12 | `rx.js:722` | Major | A dose count priced an inhaler as many inhalers | Fixed: `doses` is no longer a count, so it asks |
| 13 | `rx.js:906` | Major | Only the first five dropped words were checked | Fixed: the full list decides (`droppedAll`) |
| 14 | `rx.js:932` | Major | A relaxed match skipped the strength check ("warfarin 5" priced the 15 mg row) | Fixed: kept words must still agree with the row |
| 15 | `rx.js:933` | Major | "lisinopril 20 mg" priced the 10 mg row | Fixed: a dropped number is an amount only when a count word follows ("90 tablets"); "20 mg" is offered, never picked |
| 16 | `rx.js:963` | Minor | Three messages showed prices without the NADAC date | Fixed (rule 2): ambiguous candidates, other forms, prescription lines |
| 17 | `rx.js:1059` | Major | The open card's ASSUMED amount reached an agent without its warning | Fixed: `quantity_assumed` and the note come through; an amount the agent supplies has none |
| 18 | `rx.js:1141` | Major | Documented `needs_quantity` for a missing unit, code priced it | Decision: the code is right (the owner asked for a flagged default). Schema, description, `docs/webmcp.md`, manifest and the F2 row now say so |
| 19 | `rx.test.js:427` | Minor | Price tests never reached the price guard | Fixed: new test uses the exact request, so only the price can fail |
| 20 | `rx.test.js:1714` | Trivial | No test of which file the no-page fallback requests | Fixed: stubs `fetch`, asserts the URL, and a retry after a failure |
| 21 | `build.py:82` | Major | `"1"2` read as 12 | Already fixed on `fix/r2-etl` (`strict=True`); merged here |
| 22 | `build.py:83` | Major | Duplicate header: the last column wins | Fixed: `the CSV repeats a column`; test with a conflicting price column and an untouched output |
| 23 | `build.py:250` | Major | Stale check not serialized with the write | Already fixed on `fix/r2-etl` (a lock); merged here |
| 24 | `cms.py:40` | Minor (security) | A client built with `follow_redirects=True` skips the https check | Already fixed on `fix/r2-etl` (`follow_redirects=False`) |
| 25 | `test_site_pages.py:127` | Minor | The cache-version test counted URLs, not versions per asset | Fixed: a per-asset test; the version moved to `2026120523` |

The pull request also holds `fix/r2-etl` and `feat/t8-weekly-refresh`, merged in. Not checked by a person in a browser: the scan card start state, the list "See price" warning, the notice script button. Listed for the hand checks.

### R4: CodeRabbit on pull request 7, second pass (reviewed commit 108d4b2), 2026-12-05

CodeRabbit confirmed 12 of the R3 fixes as addressed and raised 7 new findings (1 Major, 6 Minor). **All 7 valid, all fixed.** Tests are named `R4 ...` or are in `tests/test_build.py`.

| Where | Severity | Finding | Change |
|---|---|---|---|
| `build.py:261` | Major | Stale-lock cleanup could delete another builder's new lock | First tried a second guard file (`_break_stale`); R5 showed that races too, so it is replaced (see R5) |
| `AGENTS.md:175` | Minor | Checklist said class/OTC ties are counted; they are not | Rule text now says only mixed-unit names are counted |
| `docs/review-findings.md:73` | Minor | AGENTS.md cited an R2-02 row that did not exist | Row R2-02 added to the R2 table |
| `rx-app.js:688` | Minor | A scanned reason did not refresh the scripts when that medicine was already open | `select` of the open medicine redraws the tabs and scripts |
| `rx.js:693` | Minor | `BITARTRATE-ACETAMINOPHEN` on the row vs two words on the prescription | Both sides split on space, hyphen and slash |
| `rx.js:960` | Minor | "warfarin 15 mg 5 tablets" returned no medicine | A number followed by a count word is not checked as a strength; it is reported in `ignored_words` |
| `rx.js:1093` | Minor | The ASSUMED flag stayed when the agent repeated the same number | Inherited means no `quantity` argument was given |

### R5: CodeRabbit on pull request 7, third pass (reviewed commit 6d6f341), 2026-12-05

New findings: 6 Major, 1 Minor, plus 2 notes on the log. The rows already marked "addressed" by the reviewers are not repeated. **All valid, all fixed.**

| Where | Severity | Finding | Change and test |
|---|---|---|---|
| `build.py` (guard) | Major | The `.break` guard file can itself be replaced between check and unlink, so two cleaners can still delete a live lock | Design change: the lock is now an OS file lock (`flock` / `msvcrt.locking`) released by the kernel when its holder dies. No stale cleanup, nothing to race, the file is never deleted. Tests: held lock gives a clear error and then works, a leftover file does not block, four threads never overlap |
| `build.py:290` | Major | Guard-creation errors were swallowed and retried forever | Any lock error that is not "someone else holds it" ends at once as `Error: could not lock ...`; waiting is bounded by `LOCK_WAIT_SECONDS`. Test: a `PermissionError` is reported after one call |
| `rx.js:698` | Major | A scan of "Hydrocodone Bitartrate" was exact for the combination with acetaminophen | The row's own ingredients must all be on the prescription (salts and forms excepted). Test `R5 a scan of one half of a combination` |
| `rx.js:960` | Major | "warfarin 5 tablets" resolved to the 15 mg row | Counts are removed by position before any row is chosen; the query stays ambiguous. Test `R5 "warfarin 5 tablets"` |
| `rx.js:963` | Major | A repeated number lost its position: "5 tablets 5 mg" priced 15 mg | Same change: each token is looked at in place. Test `R5 a repeated number` |
| `rx-app.js:285` | Minor | Picking the open medicine wiped a finished rewrite | The same medicine changes nothing unless a scanned notice brings a new reason |
| `rx-app.js:688` (R4 follow-up) | Minor | The reason was global, so one notice's reason could reach another medicine's script | The reason waits (`pendingReason`) and applies only when the notice's own medicine is picked. Test `test_a_scanned_reason_waits_...` |
| `docs/review-findings.md` | Minor | R2 "rest" row claimed Fixed without per-finding evidence; R4 rows had no test for the redraw | The R2 row now says it is not individually verified; the redraw is pinned by the new page test |

### R6: CodeRabbit on pull request 7, fourth pass (reviewed commit 6bca89a), 2026-12-05

3 new findings (1 Major, 2 Minor). The `CodeRabbit` check finished green. **All valid, all fixed.** Tests are named `R6 ...`.

| Where | Severity | Finding | Change and test |
|---|---|---|---|
| `rx.js:712` | Major | "Metoprolol extended release" was exact for the plain tartrate row | A release kind (extended, delayed, dissolving) must match both ways between the scan and the row; XL and ER count as the same kind. Test `R6 a release qualifier` |
| `rx.js:978` | Minor | `humulin 50 unit`: "50 unit" dropped as a count, then the 500-unit vial was priced | `unit(s)` is no longer a count word (it is a strength unit as often as a count). Test `R6 "unit" is a strength unit` |
| `review-findings.md:140` | Minor | A notice's reason matched on the first word, so amlodipine reached a combination row | The reason now waits for a row that passes the same `ingredientVerified` check as a scan. Test `R6 a notice for amlodipine` |

### R7: CodeRabbit on pull request 8 (`fix/default-qty-cream`, commit cc5ae5d), 2026-12-05

1 finding (outside the diff). **Valid, fixed.**

| Where | Finding | Change and test |
|---|---|---|
| `rx.js:1122` | The `rx_price` description told agents the gram default is 15; it is 1 | The text is built from `UNIT_PRESETS` (30 / 1 / 30), so it cannot drift again; the manifest is regenerated. Test `R7 the rx_price description ...` |

### R1 follow-up: SEO (requested by the person, not a review finding)

Title, description, canonical, robots, Open Graph (with a 1200 x 630 share image), Twitter card, JSON-LD (`WebApplication`, `FAQPage`, `BreadcrumbList`) and a visible FAQ whose text equals the structured data. Tested in `tests/test_seo.py`. Not done here (the site repo, not this one): `sitemap.xml`, `llms.txt`, the page's entry in the site's own search index, and `webmcp:*` page typing in `rw-nav.js`.

## Open items carried from earlier review rounds (Low, not decided or not done)

These were reported in earlier PR texts as Low findings. They are listed here so they are tracked, not forgotten.

| ID | Where | Item | Status |
|---|---|---|---|
| L1 | `rx.js` `siblings` | "Other forms" and the GoodRx slug use the first word of the name, so unrelated products can share it (SODIUM ..., VITAMIN ...). The ticket specifies first-word matching; the page says so | Open (needs a decision) |
| L2 | `rx.js` | Search re-ranks the whole list on every keystroke (about 6,000 rows today: fast; not cached) | Open |
| L3 | `build.py` | A median under 0.000005 rounds to 0 and aborts the whole build without naming the drug | Open |
| L4 | `build.py` | The temp file is created with mode 0600 (git does not track it, so harmless today) | Open |
| L5 | `build.py` | One malformed `As of Date` in an OLD week stops the build; the message has no row number for that case | Open |
| L6 | `validate.py` / `rx.js` | The Python and JS validators differ on year `0000` and on a minimum drug count | Open |
| L7 | `build.py` | Every row's date is parsed (1.4 million); not cached (about 10 s per build) | Open |
| L8 | `__init__.py` | `--out` defaults to a path relative to the current folder | Open |
| L9 | `build.py` | Same-date partial files are caught only by the 1,000-drug floor and the 5% skipped-row guard; no "count dropped by X%" guard (needs a threshold) | Open (needs a decision) |
| L10 | `rx.js` | A strength in mg is not converted to mcg (0.5 mg will not find a 500 MCG row) | Open |
| L11 | `rx.js` `DENIALS` | The reject-code table is a starting set, not every NCPDP code | Open |
| L12 | `rx-app.js` | Going back to a non-page anchor (`#content`) leaves the visible tab and demo mode unchanged | Open (by design, reviewer disagreed) |
| L13 | `rx-app.js` | No DOM test harness: the controller is covered by browser runs and text-pinning tests, not unit tests | Open |
| L14 | `.github/workflows/refresh-nadac.yml` | A PR opened with the default `GITHUB_TOKEN` does not start the `tests` check by itself | Open (documented in the PR) |
| L15 | `index.html`, `rx.js` glossary | The text "+ $6" is written in the static page and in two glossary entries, not derived from `RX.DISPENSING_FEE` | Open |
| L16 | whole repo | No independent reviewer ran on the last commits of the page branches (the `/code-review` skill was replaced by the CodeRabbit CLI, which the person ran separately for R1) | Open |

## How to add a round

1. Add a heading `### R<n>: <tool>, <branch> against <base>, <date>` above the previous round.
2. One row per finding: copy the reviewer's location and summary, add your decision, the change and the test that fails without it.
3. For a disagreement write the evidence (a line, a test or a reproduction). Only the person dismisses a finding.
4. Move anything left over into the "Open items" table with its own ID.
