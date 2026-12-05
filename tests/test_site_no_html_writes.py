"""AGENTS.md rule 5: dataset text reaches the page only as text. No page or script of `site/rx-reality/` writes HTML at all.

The check is exact: any use of an API that parses a string as HTML or code fails here, whatever it writes. A deliberate use of fixed markup (an icon)
is possible, but it is a decision for a person: add it to MENTIONS or TIMERS below, in the PR that adds it, with the reason, and the review sees the line.
"""

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
PAGES = ROOT / "site" / "rx-reality"

# An API that turns a string into HTML or code. `srcdoc` and `javascript:` are here too: they run what a string says.
# `eval` is matched as a word and `Function` as a capitalised word (the keyword `function` is not it). A timer is code when its first argument is a string,
# and a string can hide on the next line or behind a function that is called at once: no pattern tells those from a callback, so EVERY timer is flagged and
# the real ones are listed in TIMERS below. This guards against an accident, not against an author who means to hide a call; review is the second line.
DANGEROUS = re.compile(
    r"\b(?:innerHTML|outerHTML|insertAdjacentHTML|srcdoc|createContextualFragment|DOMParser|setHTML)\b"
    r"|\bdocument\s*\.\s*write(?:ln)?\b"
    r"|\beval\b"
    r"|(?-i:\bFunction\b)"
    r"|\bset(?:Timeout|Interval)\b"
    r"|javascript:",
    re.IGNORECASE,
)

# (file, the stripped line) pairs that mention one of them without using it. Keep this list as short as you can.
MENTIONS = {
    ("site/rx-reality/rx.js", "with textContent / createTextNode, never innerHTML (AGENTS.md rule 5). Prices are arithmetic on the NADAC"),
}

# Every timer of the page, audited one by one: each is given an INLINE function and a plain delay (a name or a number). A new timer fails the scan until a
# person adds its line here, in the PR that adds it.
TIMERS: set[tuple[str, str]] = set()
ALLOWED = MENTIONS | TIMERS

# The shape every audited timer has: setTimeout(function () { ...no braces... }, a name or a number).
TIMER_SHAPE = re.compile(r"\bset(?:Timeout|Interval)\(function \(\) \{[^{}]*\}, [A-Za-z_0-9]+\)")
TIMER_WORD = re.compile(r"\bset(?:Timeout|Interval)\b")


def scanned_files() -> list[Path]:
    return sorted(p for p in PAGES.rglob("*") if p.is_file() and p.suffix in {".html", ".js", ".css"} and "data" not in p.relative_to(PAGES).parts)


def hits(text: str) -> list[tuple[int, str]]:
    """(line number, stripped line) of every match, in order, once per line; a match that spans lines is reported at the line it starts on."""
    lines = text.split("\n")
    found: dict[tuple[int, str], None] = {}
    for match in DANGEROUS.finditer(text):
        number = text.count("\n", 0, match.start()) + 1
        found[(number, lines[number - 1].strip())] = None
    return list(found)


def test_the_scan_finds_the_page_and_scripts_it_is_meant_to_cover() -> None:
    names = {p.name for p in scanned_files()}
    assert {"index.html", "rx.js", "rx.css"} <= names


def test_the_pattern_catches_every_way_to_write_html_and_ignores_plain_text() -> None:
    for bad in (
        "el.innerHTML = x", "a.outerHTML=x", "e.insertAdjacentHTML('beforeend', x)", "document.write(x)", "document . write(x)", "eval(x)",
        "new Function('return 1')", "iframe.srcdoc = x", "range.createContextualFragment(x)", "new DOMParser()", "el.setHTML(x)",
        "href: 'javascript:alert(1)'", "el.InnerHTML = x", "setTimeout('x', 1)",
    ):
        assert hits(bad), bad
    for fine in ("el.textContent = x", "document.createTextNode(x)", "var evaluation = 1", "retrieval(x)", "document.writer = 1", "the javascript language"):
        assert hits(fine) == [], fine


@pytest.mark.parametrize("path", scanned_files(), ids=lambda p: p.name)
def test_no_file_writes_html_or_runs_a_string(path: Path) -> None:
    rel = path.relative_to(ROOT).as_posix()
    text = path.read_text(encoding="utf-8")
    unexpected = [(n, line) for n, line in hits(text) if (rel, line) not in ALLOWED]
    assert unexpected == [], f"{rel}: {unexpected}"


def test_every_timer_listed_has_the_audited_shape() -> None:
    for _file, line in TIMERS:
        if TIMER_WORD.search(line):
            assert TIMER_SHAPE.search(line), line


def test_every_allowed_line_still_exists() -> None:
    """An entry left in MENTIONS or TIMERS after its line is gone would silently allow a new line later."""
    for rel, line in sorted(ALLOWED):
        text = (ROOT / rel).read_text(encoding="utf-8")
        assert any(line == raw.strip() for raw in text.split("\n")), (rel, line)
