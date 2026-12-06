"""The page and the repo's written promises agree (AGENTS.md rules 3, 6, S1 to S4). Plain parsers, no browser."""

import re
import shutil
import subprocess
from html.parser import HTMLParser
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
PAGE = ROOT / "site" / "rx-reality"


class Tags(HTMLParser):
    """Collects every start tag as (tag, attrs dict)."""

    def __init__(self) -> None:
        super().__init__()
        self.tags: list[tuple[str, dict[str, str | None]]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.tags.append((tag, dict(attrs)))


def parse(name: str) -> list[tuple[str, dict[str, str | None]]]:
    p = Tags()
    p.feed((PAGE / name).read_text(encoding="utf-8"))
    return p.tags


def test_page_area_is_a_div_not_main() -> None:
    tags = parse("index.html")
    assert not [t for t, _ in tags if t == "main"], "S2: the page area is a div, a <main> broke the site footer layout"
    assert any(t == "div" and a.get("id") == "content" for t, a in tags)


def test_page_uses_the_live_sites_relative_paths() -> None:
    text = (PAGE / "index.html").read_text(encoding="utf-8")
    for needed in ('href="../includes/brand.css"', 'src="../includes/rw-nav.js', 'src="../includes/rw-footer.js', 'href="./rx.css?v=', 'src="./rx.js?v=', 'src="./rx-webmcp.js?v=', 'src="./rx-app.js?v='):
        assert needed in text, needed
    assert 'id="rw-nav"' in text and 'id="rw-footer"' in text


def test_every_text_input_and_result_area_is_masked_from_analytics() -> None:
    """Rule 6: what a person types, and the areas that show it, carry data-clarity-mask="True"."""
    tags = parse("index.html")
    for tag, attrs in tags:
        typed = tag in {"textarea", "select"} or (tag == "input" and attrs.get("type") in {None, "text", "search", "number"})
        if typed:
            assert attrs.get("data-clarity-mask") == "True", f"unmasked input: {attrs}"
    for area in ("rx-results", "rx-detail"):
        assert any(a.get("id") == area and a.get("data-clarity-mask") == "True" for _, a in tags), area


def test_outbound_links_are_noopener() -> None:
    for tag, attrs in parse("index.html"):
        if tag == "a" and attrs.get("target") == "_blank":
            assert "noopener" in (attrs.get("rel") or ""), attrs


def test_the_page_stores_nothing_about_a_person() -> None:
    """Rule 6: no storage API in the page code. (The theme script's own `rw-theme` read in index.html is the site's, read-only.)"""
    for name in ("rx.js", "rx-app.js", "index.html"):
        text = (PAGE / name).read_text(encoding="utf-8")
        text = re.sub(r"localStorage\.getItem\('rw-theme'\)", "", text)
        for api in ("localStorage", "sessionStorage", "indexedDB", "document.cookie"):
            assert api not in text, f"{name} uses {api}"


def test_css_uses_only_design_tokens() -> None:
    """S1: no hard-coded colour, no id selector, every class prefixed rw-rx-."""
    css = re.sub(r"/\*.*?\*/", "", (PAGE / "rx.css").read_text(encoding="utf-8"), flags=re.DOTALL)
    assert not re.search(r"#[0-9a-fA-F]{3,8}\b", css), "hard-coded hex colour"
    assert not re.search(r"\brgba?\(", css), "hard-coded rgb colour (use a --rw-* token or color-mix)"
    assert not re.search(r"(^|[\s,}>+~])#[A-Za-z]", css), "id selector (use a class)"
    for cls in set(re.findall(r"\.([A-Za-z_][\w-]*)", css)):
        assert cls.startswith("rw-rx-") or cls in {"is-active", "is-selected", "is-main"}, cls


def test_tokens_used_exist_in_the_live_design_system() -> None:
    brand = ROOT / "site" / "includes" / "brand.css"
    if not brand.is_file():
        pytest.skip("run scripts/sync-dev-assets.ps1 first (the dev copy of brand.css is missing)")
    defined = set(re.findall(r"(--rw-[a-z0-9-]+)\s*:", brand.read_text(encoding="utf-8")))
    used = set(re.findall(r"var\((--rw-[a-z0-9-]+)", (PAGE / "rx.css").read_text(encoding="utf-8")))
    assert used <= defined | {"--rw-announce-height"}, sorted(used - defined)


CREATED_BY_THE_CODE = {"rx-qty-custom", "rx-qty-hint"}  # ids rx-app.js gives to elements it builds itself


def test_every_id_the_code_reads_exists_in_the_page() -> None:
    html = (PAGE / "index.html").read_text(encoding="utf-8")
    ids = set(re.findall(r'(?<![\w-])id="([^"]+)"', html)) | CREATED_BY_THE_CODE
    for name in ("index.html", "rx-app.js"):
        text = (PAGE / name).read_text(encoding="utf-8")
        for used in set(re.findall(r"\$\('([a-z0-9-]+)'\)", text)):
            assert used in ids, f"{name}: {used}"


def test_every_rx_id_string_in_the_app_exists_in_the_page() -> None:
    """Ids reach the code as strings (setLink('rx-link-...'), data-rx-copy, show(...)), not only as $('id'): a typo must fail here."""
    html = (PAGE / "index.html").read_text(encoding="utf-8")
    ids = set(re.findall(r'(?<![\w-])id="([^"]+)"', html)) | CREATED_BY_THE_CODE
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    for used in set(re.findall(r"'(rx-[a-z0-9-]+)'", app)):
        if used.endswith("-"):  # a prefix the code completes ('rx-tab-' + name): some id must start with it
            assert any(i.startswith(used) for i in ids), used
        else:
            assert used in ids, used
    for target in set(re.findall(r'data-rx-copy="([^"]+)"', html)):
        assert target in ids, target


def test_ids_the_code_creates_are_really_created_there() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    for created in CREATED_BY_THE_CODE:
        assert f"id: '{created}'" in app or f"id: '{created}'," in app, created


def test_the_four_page_files_share_one_cache_version() -> None:
    """A browser holding an old rx.js next to a new rx-app.js breaks the page: all four carry the same ?v=."""
    html = (PAGE / "index.html").read_text(encoding="utf-8")
    versions = set(re.findall(r'(?:href|src)="\./rx(?:-app|-webmcp)?\.(?:css|js)\?v=(\d+)"', html))
    assert len(versions) == 1, versions
    assert len(re.findall(r'\./rx(?:-app|-webmcp)?\.(?:css|js)\?v=', html)) == 4


def test_inputs_built_by_the_code_are_masked_from_analytics_too() -> None:
    """Rule 6 for elements rx-app.js creates: every input, textarea or select it builds carries data-clarity-mask."""
    text = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    built = re.findall(r"el\('(?:input|textarea|select)',[^;]*;", text)
    assert built, "expected rx-app.js to build at least the custom quantity input"
    for call in built:
        assert "data-clarity-mask" in call, call


def test_the_publish_script_copies_every_file_of_the_page() -> None:
    script = (ROOT / "scripts" / "publish-to-site.ps1").read_text(encoding="utf-8")
    for f in ("index.html", "rx.css", "rx.js", "rx-app.js", "rx-webmcp.js", "webmcp-tools.json", "sample-prescription.svg", "sample-rejection.svg"):
        assert f'"{f}"' in script, f


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_the_javascript_tests_pass() -> None:
    """The same run as the CI step, so one `uv run pytest -q` covers the page code too."""
    result = subprocess.run(["node", "--test", "site/tests/rx.test.js"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=False)
    assert result.returncode == 0, result.stdout[-2000:] + result.stderr[-2000:]


def test_the_app_uses_the_one_quantity_parser() -> None:
    """Rule 10: both quantity handlers call RX.parseQty (tested in rx.test.js); the app holds no second copy of the check."""
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert app.count("RX.parseQty(") == 4  # custom box (input, change), the list rows and the scan cards
    assert "Math.floor(Number(" not in app


def test_the_tabs_are_wired_to_their_panels() -> None:
    """One task per tab: every tab names its panel, the Price tab starts selected, every other panel starts hidden."""
    tags = parse("index.html")
    tabs = [a for t, a in tags if t == "button" and a.get("role") == "tab"]
    assert [a["data-rx-tab"] for a in tabs] == ["price", "scan", "insurance", "list"]
    panels = {a.get("id"): a for t, a in tags if t == "section" and a.get("role") == "tabpanel"}
    for a in tabs:
        panel = panels[a["aria-controls"]]
        assert panel["aria-labelledby"] == a["id"]
        assert ("hidden" in panel) == (a["data-rx-tab"] != "price"), a["id"]
        assert (a["aria-selected"] == "true") == (a["data-rx-tab"] == "price")


def test_everything_that_is_only_for_demos_is_hidden_until_demo_mode() -> None:
    """Regular visitors never see sample buttons or quick tries: each data-rx-demo element starts hidden."""
    demo = [a for _, a in parse("index.html") if "data-rx-demo" in a]
    assert len(demo) >= 5
    for a in demo:
        assert "hidden" in a, a


def test_every_info_icon_names_a_term_and_is_a_button() -> None:
    icons = [(t, a) for t, a in parse("index.html") if "data-rx-term" in a]
    assert len(icons) >= 10
    for tag, a in icons:
        assert tag == "button" and a.get("type") == "button", a


def test_the_agent_tools_are_declared_before_the_sites_nav_script_reads_them() -> None:
    """The nav script registers window.RW_PAGE_TOOLS once, when it runs: rx.js, then rx-webmcp.js, must come before it, and in <head>."""
    html = (PAGE / "index.html").read_text(encoding="utf-8")
    head = html[: html.index("</head>")]
    assert head.index('src="./rx.js?v=') < head.index('src="./rx-webmcp.js?v=')
    assert html.index('src="./rx-webmcp.js?v=') < html.index('src="../includes/rw-nav.js')
    assert "webmcp:" not in html, "a webmcp:* meta tag would stop the nav script registering ALL tools (it returns early when one exists)"


def test_the_agent_tools_file_has_no_network_storage_or_timers() -> None:
    text = (PAGE / "rx-webmcp.js").read_text(encoding="utf-8")
    for word in ("fetch(", "XMLHttpRequest", "localStorage", "sessionStorage", "indexedDB", "document.cookie", "sendBeacon", "WebSocket"):
        assert word not in text, word
    assert "window.RW_PAGE_TOOLS" in text and "registerTool" in text


def test_the_costplus_button_copies_the_name_and_says_so() -> None:
    html = (PAGE / "index.html").read_text(encoding="utf-8")
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "we copy the name" in html and 'id="rx-costplus-note"' in html
    assert "$('rx-link-costplus').addEventListener('click'" in app and "RX.copyText(term" in app


def _function_body(text: str, header: str) -> str:
    start = text.index(header)
    return text[start : text.index("\n  }\n", start)]


def test_a_scan_card_prices_nothing_until_the_person_has_picked_a_medicine() -> None:
    """Rule 7: for a photo the person picks the match first. Several matches, or a fallback match, start on a prompt (hand-checked in the browser)."""
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "var needChoice = true;" in app                                  # even one exact match starts on the prompt (CodeRabbit PR 7)
    assert "One medicine matches. Confirm it:" in app
    assert "'Choose the matching medicine...'" in app
    assert "selectBox.value === '' ? null :" in app
    assert app.count("Pick the matching medicine first.") >= 2     # Add to my list, and What to say at the pharmacy


def test_the_price_card_of_a_scan_is_not_opened_without_a_quantity() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "Type the quantity first: the price card uses it." in app


def test_bulk_add_reports_added_updated_full_and_needs_attention_separately() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    for word in ("added += 1", "updated += 1", "full += 1", "skipped += 1"):
        assert word in app, word
    assert "adders.push(function () { return 'ask'; });" in app          # a line with no match counts as needing attention


def test_the_page_uses_the_shared_dispensing_fee_constant_in_its_own_notes() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "RX.DISPENSING_FEE.toFixed(0)" in app and "$6 dispensing" not in app


APP = (PAGE / "rx-app.js").read_text(encoding="utf-8")
HTML = (PAGE / "index.html").read_text(encoding="utf-8")


def test_lines_the_scan_could_not_read_and_lines_over_the_limit_are_both_reported() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "renderScanItems(r.parsed.items, r.demo, r.parsed.skipped, r.parsed.overLimit)" in app
    assert "renderDenialItems(r.parsed.items, r.demo, r.parsed.skipped, r.parsed.overLimit)" in app
    assert "could not be read (no ' + what + ')" in app and "left out: at most ' + RX.SCAN_ITEMS_MAX + ' are read at a time" in app


def test_the_agent_is_told_ready_only_after_the_page_drew_the_data_and_failed_stays_failed_until_a_retry() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    ready = _function_body(app, "  function ready(data) {")
    assert ready.index("render();") < ready.index("settleReady(true, data);")
    assert app.count("settleReady(false);") == 2                                    # a failed load and a failed draw
    assert "if (readyState !== 'pending') newReady();" in _function_body(app, "  function load() {")
    assert "rejectReady(); newReady();" not in app, "a failure must not immediately make a new pending promise"
    assert "if (readyState !== 'pending') return;" in app


def test_a_sample_always_ends_in_its_printed_answer_unless_it_was_cancelled() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "return sample && !r.demo && !r.parsed.ok ? printed() : r;" in app                       # a model answer with nothing usable
    assert "if (sample && !(e && e.name === 'AbortError') && scanGen[kind].current(token)) return printed();" in app   # a picture or model failure
    assert "if (sample && !scanReady) { bitmap.close(); return printed(); }" in app                 # no model at all


def test_a_clipboard_answer_for_cleared_or_replaced_text_is_ignored_and_hidden_text_is_never_selected() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "if (epoch !== copyEpoch || S.shown[id] !== text || press !== copyPress[id]) return;" in app   # and an older press never overwrites a newer one
    assert "if (!onScreen(node))" in app
    assert app.count("copyEpoch += 1;") == 2                                                         # Clear and a new selection


def test_turning_demo_mode_off_removes_sample_results_and_only_those() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "if (!on) ['rx', 'deny'].forEach(function (k) { if (sampleRun[k]) scanClearKind(k); });" in app
    assert "sampleRun[kind] = sample;" in app and "sampleRun[kind] = false;" in app


def test_a_loaded_price_file_does_not_clear_the_rejection_scan() -> None:
    ready = _function_body((PAGE / "rx-app.js").read_text(encoding="utf-8"), "  function ready(data) {")
    assert "scanClearKind('rx');" in ready and "scanClear();" not in ready


def test_the_model_reply_is_checked_against_what_the_model_was_asked() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "var ask = { reason: S.reason, qty: RX.cleanQty(S.qty, drug.u), note: RX.clean($('rx-ai-note').value).slice(0, RX.AI_NOTE_MAX) };" in app
    assert "RX.aiPrompt(ask.reason, drug, ask.qty, ask.note)" in app and "RX.aiReplyOk(reply, drug, ask)" in app
    assert "$('rx-ai-note').addEventListener('input', aiReset);" in app


def test_a_cost_plus_answer_for_another_click_or_medicine_is_discarded() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "var mine = ++cpAttempt, drug = S.drug;" in app and "if (mine !== cpAttempt || drug !== S.drug) return;" in app


def test_the_formula_words_on_the_page_are_filled_from_the_constants() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "RX.FORMULA_SHORT" in app and "data-rx-formula" in app
    assert len(re.findall(r'data-rx-formula="', HTML)) == 2


def test_no_colour_is_set_by_a_meta_tag_and_adjacent_help_icons_have_room() -> None:
    assert "theme-color" not in HTML
    css = (PAGE / "rx.css").read_text(encoding="utf-8")
    assert ".rw-rx-info + .rw-rx-info" in css and "margin-left: 1.5rem" in css


def test_the_cache_procedure_names_all_four_files_including_the_bridge() -> None:
    readme = (PAGE.parent / "README.md").read_text(encoding="utf-8")
    assert "four" in readme and "rx-webmcp.js" in readme.split("Cache version")[1]


def test_the_webmcp_file_never_throws_out_of_call_and_reports_real_registration_failures() -> None:
    text = (PAGE / "rx-webmcp.js").read_text(encoding="utf-8")
    assert "return new Promise(function (resolve) { resolve(byName[name].execute(args || {})); });" in text
    assert "dataset.rwNavInit === '1') return;" in text, "when the nav script registered the tools, a second try would only collide with it"
    assert "r.catch(function (e) { warn(t.name, e); })" in text and "console.warn" in text


def test_an_assumed_amount_is_badged_explained_carried_to_the_list_and_cleared_when_a_person_types() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "el('strong', {}, 'ASSUMED amount. ')" in app                                       # the price block of a scan card says so
    assert "assumedNow = !!(t.qty && t.assumed);" in app and "addToList(chosen(), q, assumedNow)" in app
    assert "assumedNow = false; note.className = 'rw-rx-copy-status'; note.textContent = '';" in app   # typing makes the number the person's
    assert "ASSUMED amount: not on your prescription" in app and "listCells[i].badge.hidden = !r.assumed;" in app   # a My list row says so, and stops when typed over
    assert "S.qtyAssumed = !!(q.qty && q.assumed);" in app and "hint.classList.toggle('rw-rx-assumed', S.qtyAssumed);" in app   # the price card too
    assert "if (!keepAssumed) S.qtyAssumed = false;" in app


def test_the_assumed_style_is_dashed_and_uses_design_tokens_only() -> None:
    css = (PAGE / "rx.css").read_text(encoding="utf-8")
    block = css[css.index(".rw-rx-assumed {") : css.index("}", css.index(".rw-rx-assumed {"))]
    assert "dashed" in block and "var(--rw-orange" in block and "#" not in block



def test_the_page_host_tells_the_agent_what_is_open_without_storing_it() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    for name in ("getSelected:", "getSearchText:", "getState:"):
        assert name in app
    state = app[app.index("getState:") : app.index("\n", app.index("getState:"))]
    assert "RX.clean($('rx-search').value)" in state and "localStorage" not in state


def test_an_assumed_amount_follows_the_card_not_the_medicine() -> None:
    """CodeRabbit PR 7: opening another medicine drops a made-up amount; opening a list row keeps its ASSUMED warning; an agent is told."""
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "from == null || wasAssumed ? RX.unitInfo(d.u).defaultQty" in app
    assert "var asm = !!(cur ? cur.assumed : r.assumed);" in app and "S.qtyAssumed = asm;" in app
    assert "getSelected: function () { return S.drug ? { drug: S.drug, qty: S.qty, assumed: S.qtyAssumed, note: S.qtyAssumedNote } : null; }," in app


def test_the_script_button_of_a_scanned_notice_looks_up_that_notices_own_medicine() -> None:
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "function denialCards(out, r, forMedicine)" in app
    assert "denialCards(cards, RX.explainDenial(it.message), it.medicine);" in app
    assert "'Find this medicine, then show the script'" in app


def test_the_cache_version_is_checked_per_asset_not_by_count() -> None:
    html = (PAGE / "index.html").read_text(encoding="utf-8")
    found = {m.group(1): m.group(2) for m in re.finditer(r'(?:href|src)="\./(rx(?:-app|-webmcp)?\.(?:css|js))\?v=([^"]*)"', html)}
    assert set(found) == {"rx.css", "rx.js", "rx-webmcp.js", "rx-app.js"}, found
    assert all(re.fullmatch(r"\d{8,}", v) for v in found.values()), found
    assert len(set(found.values())) == 1, found


def test_a_scanned_reason_waits_for_its_own_medicine_and_a_same_medicine_pick_keeps_a_rewrite() -> None:
    """CodeRabbit PR 7 (R5): the reason is applied only when the scanned notice's medicine is picked; picking the open medicine again changes nothing else."""
    app = (PAGE / "rx-app.js").read_text(encoding="utf-8")
    assert "S.pendingReason = { reason: m.reason, medicine: forMedicine };" in app
    assert "var pend = S.pendingReason && RX.ingredientVerified(S.pendingReason.medicine, d.n) ? S.pendingReason : null;" in app      # the same ingredient check as a scan, not the first word
    start = app.index("if (d === S.drug) {")
    block = app[start : app.index("return;", start)]
    assert "if (pend) setReason(pend.reason);" in block and "aiReset" not in block      # redraws on a new reason, never wipes a rewrite otherwise
    assert app.count("if (pend) setReason(pend.reason);") == 2
    assert "S.pendingReason = null;" in app
