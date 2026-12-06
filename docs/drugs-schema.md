# `drugs.json` schema

One file, built by `rxreality build-nadac`, read by `site/rx-reality/rx.js` (`validateDrugs` is the reader's check; the build must produce exactly this).

```json
{
  "as_of": "2026-11-30",
  "source": "CMS NADAC",
  "count": 9420,
  "drugs": [
    { "n": "ACYCLOVIR 5% OINTMENT", "u": "GM", "p": 0.528, "t": "G", "otc": false, "gp": null, "ndc": "65162078015" }
  ]
}
```

| Field | Type | Rule |
|---|---|---|
| `as_of` | string | ISO `YYYY-MM-DD`: the newest `As of Date` in the CSV (CMS writes `MM/DD/YYYY`; parse as a date, never compare strings) |
| `source` | string | `"CMS NADAC"` for real data. A file whose source starts with `SAMPLE` is a fixture; the page labels it and the publish script refuses it |
| `count` | integer | equals `len(drugs)`; the build exits non-zero below 1,000 (rule 4) |
| `n` | string | `NDC Description`, whitespace collapsed, upper case. The grouping key |
| `u` | `"EA"` \| `"GM"` \| `"ML"` | the most common `Pricing Unit` of the group |
| `p` | number > 0 | median `NADAC Per Unit` of the group, rounded to 5 decimals |
| `t` | `"G"` \| `"B"` \| `"B-ANDA"` \| `"B-BIO"` | `Classification for Rate Setting` (the 2026 file also has `B-BIO`, biologics; any other value fails the build) |
| `otc` | boolean | `OTC == "Y"` |
| `gp` | number > 0 \| null | median `Corresponding Generic Drug NADAC Per Unit` where any row has one, else `null` (empty string maps to `null`) |
| `ndc` | string, 11 digits | representative NDC: the first when sorted |

A name sold in more than one unit (12 in the real file) is priced in its most common unit only, and `p`, `t`, `otc`, `gp` and `ndc` come from the rows of that unit.
Ties (unit, class, OTC) go to the alphabetically first value, so one file always gives one output. This is the one documented exception to "ambiguity is an error" in `AGENTS.md` (checklist item 3); the build prints the count of such names on every run. Rows with a blank name or a non-11-digit NDC are skipped like blank prices.

Only rows of the newest `as_of` date with a valid positive `NADAC Per Unit` are kept; blank or non-numeric prices are skipped, not fatal.

Source: dataset `fbb83258-11c7-47f5-8b18-5f8e79f7e704`, metastore
`https://data.medicaid.gov/api/1/metastore/schemas/dataset/items/fbb83258-11c7-47f5-8b18-5f8e79f7e704`; the CSV URL is `distribution[0].downloadURL`
(never hard-code a dated URL). **Verify the dataset id and the column names against the live metastore before building** (the brief is from planning,
the CMS site changes); record what you found in the PR.
