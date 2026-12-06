# RxReality for your own agent (WebMCP)

The page at `https://rawweights.com/rx-reality/` offers ten tools to an AI agent that **the visitor brings**. The agent can look up medicines, price a quantity, price a whole prescription it has read, explain an insurance rejection, write the counter scripts, and drive the page. The tools run in the visitor's browser tab: nothing a person or an agent types is stored or sent by the page. The one request a tool can make is a same-origin read of the public price file (`drugs.json`, the file the page itself loads) when the page is not there to supply it; no tool argument is part of that request.

Why: the page is built for a person standing at a pharmacy counter, but many people already talk to an assistant. This lets the assistant use the same numbers the page shows (CMS NADAC, weekly), instead of guessing a price.

## How an agent connects

| Way | For | How |
|---|---|---|
| **`document.modelContext`** (WebMCP, a Chrome origin trial; earlier builds exposed it as `navigator.modelContext`, and the page registers on whichever exists) | A browser agent | The site's nav script (`rw-nav.js`) registers its shell tools (`search_rawweights`, `get_navigation`, `get_footer_links`, `get_page_sections`) and, from `window.RW_PAGE_TOOLS`, the ten tools below. When the nav script has not run (it sets `data-rw-nav-init="1"` on `#rw-nav` when it has), `rx-webmcp.js` registers all ten itself when the page finishes loading; when the nav script has run, `rx-webmcp.js` registers none and leaves it to the nav. Nothing to configure. |
| **`window.RxReality.call(name, args)`** | An agent that drives the page without WebMCP (Playwright, a bookmarklet, a test) | Returns a Promise of the same object. `window.RxReality.tools` lists the tools. |
| **`webmcp-tools.json`** | An agent that only reads files | `https://rawweights.com/rx-reality/webmcp-tools.json`: names, descriptions and JSON Schemas. It is generated from the code and a test fails if it is stale. |

The tools wait for the price file to load, so calling one at page start is fine. If the file cannot be loaded they return an `error`.

## Rules every tool follows

- **Prices are arithmetic on one public number.** `wholesale = NADAC per-unit price x quantity`; `fair cash = wholesale x 1.15 + $6.00`. No model, no estimate. Every price comes with `as_of` (the CMS "As of Date") and the formula.
- **A question works as well as a name.** `rx_search_medicines`, `rx_price`, `rx_other_forms` and `rx_get_scripts` clean the text first: "What does acyclovir cost?" is searched as "acyclovir". Words that fit no medicine are reported in `ignored_words` and do not block the search; a lone number or one or two letters finds nothing.
- **The tools do not need the page's search box.** With the page open they use its search; without it (or when the medicine is not on the page) they read the same `drugs.json` file directly. `medicine` may be left out when the person already has a medicine open on the page: the tool uses it and says `used_page_selection: true`. If nothing is named and nothing is open, the tool asks which medicine. `rx_my_list` and `rx_show` need the page and say so. `rx_page_info` returns the page's state (tab, demo, open medicine, quantity, search text, list size).
- **An unclear medicine is never guessed.** If a name fits several rows (for example "acyclovir": cream, ointment, tablets), the tool returns `ambiguous: true` and the `candidates`; the agent must ask the person and call again with the full name.
- **Quantities are strict.** A whole number from 1 to 9999 in the medicine's own unit (EA tablets/units, GM grams, ML millilitres). `0`, `-5`, `1.5`, `"1e3"` and `10000` are errors, not silently changed. If `quantity` is omitted the unit's default is used and the answer says `quantity_was_defaulted: true`: ask the person for the real amount.
- **A tube or a pen is not 1 gram.** In `rx_price_prescription` a quantity counted in a package (tube, bottle, box, kit, pump) for a per-gram or per-mL medicine comes back as `needs_quantity`, never priced as 1.
- **Sample data is said in words.** When the page is showing its labelled sample file, every answer carries `sample_data: true` and its `message` starts with "SAMPLE DATA: these are illustrative numbers, not real prices."
- **Not advice.** NADAC is what pharmacies pay on average, not a retail price, and the page is not medical, insurance or legal advice. Say so when you present a price.
- **A tool never throws.** Whatever you pass (even a value that cannot be turned into text) comes back as `{ error, message }`; `RxReality.call` resolves with it.
- **Answers are plain objects.** Each has a `message` (Markdown, ready to show the person) and structured fields. Failures return `{ error, message }`.

## The tools

### `rx_page_info`
What the page is, the NADAC date, the count of medicines, the formula, the units, the limits and the tool names. Call it first when you need to quote the date or the formula.
Input: none.

### `rx_search_medicines`
Find medicines by name; every word must appear.

| Input | Type | |
|---|---|---|
| `query` | string, required | `"acyclovir ointment"` |
| `limit` | integer 1 to 25 | default 10 |
| `brand_or_generic` | `any` \| `generic` \| `brand` | optional filter |
| `unit` | `any` \| `EA` \| `GM` \| `ML` | optional filter |

Returns `results[]` with `name`, `unit`, `per_unit_price`, `per_unit_text`, `class`, `over_the_counter`, `ndc`, `generic_per_unit_price`, `generic_saving_percent`, plus `total_matches`.

### `rx_price`
Price one medicine for a quantity.

| Input | Type | |
|---|---|---|
| `medicine` | string | full or partial name or a whole question; must identify one row. Optional when a medicine is open on the page |
| `quantity` | integer 1 to 9999 | in the medicine's own unit |

Returns `wholesale_total`, `fair_cash_total` (formatted), `wholesale_number`, `fair_cash_number`, `quantity`, `unit`, `per_unit_text`, `formula`, `as_of`, `source`, `note`, `quantity_was_defaulted`, and `generic_alternative` when a lower generic price exists.

Example: `rx_price({ "medicine": "atorvastatin 20", "quantity": 90 })` gives "ATORVASTATIN 20 MG TABLET, 90 tablets at $0.02841 / EA: the pharmacy pays about $2.56, fair cash target $8.94 (CMS NADAC as of 2026-12-02)."

### `rx_other_forms`
Other forms of the same medicine (cream, ointment, tablet), each priced per its own unit, with `different_unit_from_selected` flagged: never compare EA with GM as if equal. Matched on the first word of the name, so check strength and form.
Input: `medicine` (required).

### `rx_explain_insurance_message`
What a rejection message or reject code means, in plain English, and what to ask.
Input: `message` (required), for example `"Reject 75"`, `"refill too soon"`, `"step therapy"`. Do not include names or IDs.
Returns `explanations[]` (`id`, `title`, `plain_english`, `what_to_ask[]`, `script_reason`, `related_term`), `codes_found`, `recognised`. It is a fixed table: an unrecognised message says so and tells the person what to ask the pharmacist.

### `rx_get_scripts`
The words to say to the pharmacist and to send the doctor, for one medicine and one reason.

| Input | Type | |
|---|---|---|
| `medicine` | string, required | |
| `reason` | `prior-auth` \| `non-formulary` \| `high-copay` \| `daw-brand` | default `prior-auth` |
| `doctor_name` | string | optional, used only in the message text |

Returns `say_to_pharmacist`, `message_to_doctor`, `goodrx_url`, `cost_plus_url` and `cost_plus_search_for`: the words to type into Cost Plus's search (their site has no link we can fill in).

### `rx_explain_term`
Plain-English meaning of a term the page uses (NADAC, generic, prior authorization, formulary, Sig, Disp, copay, deductible, EA/GM/ML and more). Input: `term` (optional). Without it, or for an unknown term, it lists every term it can explain.

### `rx_price_prescription`
Price every line of a prescription **you have already read** (for example from a photo, with your own vision).

Input: `medicines[]` (up to 10), each `{ drug_name (required), strength, form, quantity, quantity_unit }`, copied as printed. Write `quantity_unit: "count"` when the number is a plain count (for example `#90`); **if the unit is missing the number is ASSUMED to count the medicine's own unit** (tablets for a tablet, grams for a cream) and the line carries `quantity_assumed: true` and an `ASSUMED` note: tell the person it is a guess and ask them to check. The exception is a gram or mL medicine with a number under 5 (probably a tube or a pen, not 1 gram): that line comes back as `needs_quantity`.

Each line comes back with a `status`:

| status | meaning |
|---|---|
| `priced` | one clear match and a quantity that fits the price unit; includes the price |
| `needs_quantity` | one match, but the quantity is missing or counts something else (for example `1 tube` for a per-gram cream); `note` says what to ask |
| `choose` | several strengths or forms match, or the match needed the strength or form you gave to be dropped (a "capsule" request that only finds a tablet); `candidates[]` to ask the person about |
| `unreadable` | the line has no usable `drug_name`; `note` names the line number |
| `not_found` | nothing in the NADAC file matches |

Every input line is accounted for: `lines_given`, one entry per line (with its `line` number), and `lines_ignored_over_limit` for lines beyond ten. `totals_for_priced_lines` adds up only the priced lines (each rounded to the cent by the same function the page uses, so the totals always add up) and has `partial: true` whenever any line is not priced: say "partial" when you quote it.

Example line: `{ "drug_name": "Acyclovir", "strength": "5%", "form": "ointment", "quantity": 30, "quantity_unit": "g" }` is `priced` (30 grams); the same with `"quantity": 1, "quantity_unit": "tube"` is `needs_quantity`.

### `rx_my_list`
The visitor's "My list" (several medicines priced together, in this tab only). The page redraws when you change it.

| Input | Type | |
|---|---|---|
| `action` | `get` \| `add` \| `remove` \| `clear`, required | |
| `medicine` | string | for `add` and `remove` |
| `quantity` | integer 1 to 9999 | for `add` |

Returns `items[]`, `totals` (`wholesale`, `fair_cash`; each medicine includes its own $6 fee) and a ready-to-show `message`. At most 20 medicines.

### `rx_show`
Show something to the visitor: switch tab and/or open a medicine's price card.

| Input | Type | |
|---|---|---|
| `tab` | `price` \| `scan` \| `insurance` \| `list` | |
| `medicine` | string | opens its price card (must identify one row) |
| `quantity` | integer 1 to 9999 | with `medicine` |

A rejected call changes nothing on screen.

## Example conversation

> **Person:** "My doctor prescribed atorvastatin 20 mg, 90 tablets, and the pharmacy said prior authorization. What should I pay?"
> **Agent:** calls `rx_price` (90 tablets) and `rx_explain_insurance_message` ("prior authorization"), then `rx_get_scripts` (`prior-auth`).
> **Agent:** "The pharmacy pays about $2.56 for 90 tablets (CMS NADAC, 2 Dec 2026), so a fair cash price is around $8.94. A prior authorization means your plan decides whether to approve the drug, and your doctor's office sends the request. Ask: ... [the script]."

## Privacy

The page's tools use no storage or cookies and report nothing to analytics. Their only network request is the same-origin read of `drugs.json` described above, made only when the page has not already loaded it, and nothing you or your agent type is in it. Whatever you type into a conversation with your agent goes wherever your agent sends it: that is your agent's behaviour, not the page's. The on-device model on the page (which reads photos) is separate and optional.

## Limits

- Needs a browser that supports WebMCP (check developer.chrome.com for the Chrome version and flag: the entry point moved from `navigator.modelContext` to `document.modelContext` between builds, and the page handles both); `window.RxReality.call` works anywhere the page runs.
- The tool results are about medicines in the CMS NADAC file (retail pharmacies). Mail-order specialty drugs and hospital-given drugs may be missing.
- The reject-code table is a starting set. An unknown message is reported as unknown.
- Matching "other forms" uses the first word of the name, so unrelated products can share it. Check strength and form.

## For maintainers

- The tools live in `site/rx-reality/rx.js` (`RX.agentTools`), tested in `site/tests/rx.test.js` against the sample file. `rx-webmcp.js` only declares them; `rx-app.js` provides `window.RxAgentHost` (data, My list, what is on screen).
- `rx.js` and `rx-webmcp.js` load in `<head>`, before `../includes/rw-nav.js`, because the nav script reads `window.RW_PAGE_TOOLS` once. Do not add a `webmcp:*` meta tag to the page: the nav script returns early when one exists and then registers **no** tools.
- After changing a tool, run `node scripts/make-webmcp-manifest.js` and commit `webmcp-tools.json`. Bump the `?v=` on the four page files together.
- Suggestion for the site's `rw-nav.js` (the site repo, not this one): `pageType()` returns `article` for `/rx-reality/`; mapping `/^\/rx-reality\//` to `tool` would publish `webmcp:action = "read interact"` for agents that read the meta tags.
