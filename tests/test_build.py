"""Aggregation and the fail-loud guard (AGENTS.md rules 4, 11; T2 acceptance criteria 3 to 7)."""

import csv
import errno
import gzip
import json
import os
import statistics
import threading
import time
from pathlib import Path

import pytest
from helpers import HEADER, csv_text, many_drugs, row, write_csv

from rxreality import build as build_module
from rxreality.build import (
    MAX_SKIPPED_SHARE,
    MIN_DRUGS,
    aggregate,
    aggregate_with_stats,
    build_data,
    build_data_with_stats,
    build_nadac,
    parse_as_of,
    parse_price,
    read_newest_week,
    render,
    write_atomic,
)
from rxreality.errors import BuildError
from rxreality.validate import validate_drugs

FIXTURES = Path(__file__).parent / "fixtures"


def agg(rows: list[list[str]]) -> list[dict[str, object]]:
    return list(aggregate([dict(zip(HEADER, r, strict=True)) for r in rows]))


# --- dates -------------------------------------------------------------------------------------------------------


def test_dates_are_compared_as_dates_not_strings(tmp_path: Path) -> None:
    # across a year boundary a string compare is wrong: "12/30/2025" > "01/07/2026" as text, but January 2026 is the newer week
    p = write_csv(tmp_path / "a.csv", [row(as_of="12/30/2025", price="1.0"), row(as_of="01/07/2026", price="2.0"), row(as_of="11/05/2025", price="3.0")])
    day, rows = read_newest_week(p)
    assert day.isoformat() == "2026-01-07"
    assert [r["NADAC Per Unit"] for r in rows] == ["2.0"]


def test_year_beats_month_when_sorting() -> None:
    assert parse_as_of("01/07/2027") > parse_as_of("12/30/2026")


def test_single_date_file(tmp_path: Path) -> None:
    day, rows = read_newest_week(write_csv(tmp_path / "a.csv", [row(), row(ndc="00000000002")]))
    assert day.isoformat() == "2026-12-02" and len(rows) == 2


@pytest.mark.parametrize("bad", ["2026-12-02", "12/2/2026", "12-02-2026", "13/45/2026", "02/30/2026", "", "Dec 2 2026"])
def test_other_date_formats_are_an_error_not_a_guess(bad: str, tmp_path: Path) -> None:
    with pytest.raises(BuildError, match="As of Date"):
        read_newest_week(write_csv(tmp_path / "a.csv", [row(), row(as_of=bad)]))


def test_short_row_without_a_date_is_an_error(tmp_path: Path) -> None:
    p = tmp_path / "a.csv"
    p.write_text(csv_text([row()]) + "ONLY A NAME,00000000009\n", encoding="utf-8")
    with pytest.raises(BuildError, match="wrong number of cells"):
        read_newest_week(p)


def test_a_row_missing_only_its_last_cell_is_rejected_but_a_blank_cell_is_fine(tmp_path: Path) -> None:
    """A truncated download can cut the last cell of a row yet keep As of Date earlier on the row: that must fail, an explicit blank must not."""
    full = csv_text([row(gp="1.5"), row(ndc="00000000002", gp="")])
    ok = tmp_path / "ok.csv"
    ok.write_text(full, encoding="utf-8")
    assert len(read_newest_week(ok)[1]) == 2
    lines = full.splitlines()
    short = [*lines[:2], lines[2].rsplit(",", 1)[0]]          # the last row loses its final cell (and the comma before it)
    cut = tmp_path / "cut.csv"
    cut.write_text("\n".join(short) + "\n", encoding="utf-8")
    with pytest.raises(BuildError, match="line 3.*wrong number of cells"):
        read_newest_week(cut)


def test_a_row_with_an_extra_cell_is_rejected(tmp_path: Path) -> None:
    p = tmp_path / "extra.csv"
    p.write_text(csv_text([row()]).rstrip("\n") + ",surprise\n", encoding="utf-8")
    with pytest.raises(BuildError, match="wrong number of cells"):
        read_newest_week(p)


def test_a_truncated_row_cannot_pass_the_drug_guard_and_replace_the_file(tmp_path: Path) -> None:
    p = tmp_path / "trunc.csv"
    p.write_text(csv_text(many_drugs(1000)).rstrip("\n").rsplit(",", 1)[0] + "\n", encoding="utf-8")   # a download cut in the middle of the final row
    with pytest.raises(BuildError, match="wrong number of cells"):
        build_data(p)


# --- prices ------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("text", ["", "  ", "abc", "-1.5", "0", "0.00000", "1e3", "NaN", "inf", "1,5", "$1.20", None])
def test_blank_and_non_numeric_prices_are_skipped_not_fatal(text: str | None) -> None:
    assert parse_price(text) is None
    assert agg([row(price=text or ""), row(name="OTHER 5 MG TABLET", ndc="00000000002")]) == agg([row(name="OTHER 5 MG TABLET", ndc="00000000002")])


def test_a_drug_with_only_bad_prices_is_left_out() -> None:
    assert agg([row(price="n/a")]) == []


def test_price_parses() -> None:
    assert parse_price(" 0.04 ") == 0.04
    assert parse_price("12") == 12.0


def test_median_of_an_odd_and_an_even_number_of_prices() -> None:
    odd = agg([row(price="1"), row(price="9", ndc="00000000002"), row(price="3", ndc="00000000003")])
    assert odd[0]["p"] == 3.0
    even = agg([row(price="1"), row(price="2", ndc="00000000002")])
    assert even[0]["p"] == 1.5


def test_price_is_rounded_to_five_decimals() -> None:
    out = agg([row(price="0.123456789"), row(price="0.123456789", ndc="00000000002")])
    assert out[0]["p"] == 0.12346


# --- grouping ----------------------------------------------------------------------------------------------------


def test_names_are_grouped_after_whitespace_collapse_and_upper_case() -> None:
    out = agg([row(name="Acyclovir  5%   Ointment", price="1"), row(name=" ACYCLOVIR 5% OINTMENT ", price="3", ndc="00000000002")])
    assert len(out) == 1 and out[0]["n"] == "ACYCLOVIR 5% OINTMENT" and out[0]["p"] == 2.0


def test_blank_name_is_skipped() -> None:
    assert agg([row(name="   ")]) == []


def test_two_rows_same_name_different_units_use_the_most_common_unit_only() -> None:
    out = agg([row(unit="GM", price="1"), row(unit="GM", price="3", ndc="00000000002"), row(unit="ML", price="100", ndc="00000000003")])
    assert out[0]["u"] == "GM" and out[0]["p"] == 2.0, "the per-mL price must not enter a per-GM median"
    assert out[0]["ndc"] == "00000000001"


def test_unit_tie_goes_to_the_alphabetically_first_unit_whatever_the_row_order() -> None:
    a = agg([row(unit="ML", price="100"), row(unit="GM", price="1", ndc="00000000002")])
    b = agg([row(unit="GM", price="1", ndc="00000000002"), row(unit="ML", price="100")])
    assert a == b and a[0]["u"] == "GM" and a[0]["p"] == 1.0


def test_class_and_otc_ties_are_deterministic() -> None:
    a = agg([row(cls="B-ANDA", otc="Y"), row(cls="B", otc="N", ndc="00000000002")])
    b = agg([row(cls="B", otc="N", ndc="00000000002"), row(cls="B-ANDA", otc="Y")])
    assert a == b and a[0]["t"] == "B" and a[0]["otc"] is False


def test_class_majority_wins() -> None:
    out = agg([row(cls="G"), row(cls="G", ndc="00000000002"), row(cls="B", ndc="00000000003")])
    assert out[0]["t"] == "G"


def test_otc_is_true_only_for_Y() -> None:
    assert agg([row(otc="Y")])[0]["otc"] is True
    assert agg([row(otc="N")])[0]["otc"] is False
    assert agg([row(otc="")])[0]["otc"] is False


def test_brand_with_a_blank_generic_price_gets_null() -> None:
    out = agg([row(cls="B", gp="")])
    assert out[0]["gp"] is None


def test_generic_price_is_the_median_of_the_rows_that_have_one() -> None:
    out = agg([row(cls="B", gp="2"), row(cls="B", gp="", ndc="00000000002"), row(cls="B", gp="4", ndc="00000000003"), row(cls="B", gp="oops", ndc="00000000004")])
    assert out[0]["gp"] == 3.0


def test_duplicate_ndcs_do_not_break_and_the_first_sorted_ndc_is_used() -> None:
    out = agg([row(ndc="00000000009"), row(ndc="00000000009"), row(ndc="00000000003")])
    assert out[0]["ndc"] == "00000000003" and out[0]["p"] == 1.0


@pytest.mark.parametrize("ndc", ["", "123", "0000000000a", "000000000012", " "])
def test_rows_with_a_bad_ndc_are_skipped(ndc: str) -> None:
    assert agg([row(ndc=ndc)]) == []


def test_unknown_unit_or_class_fails_loudly() -> None:
    with pytest.raises(BuildError, match="Pricing Unit"):
        agg([row(unit="TAB")])
    with pytest.raises(BuildError, match="Classification"):
        agg([row(cls="X")])


def test_unknown_unit_in_an_old_week_does_not_matter(tmp_path: Path) -> None:
    p = write_csv(tmp_path / "a.csv", [row(unit="TAB", as_of="01/01/2026"), *many_drugs(3)])
    assert len(build_data(p, min_drugs=1)["drugs"]) == 3


def test_b_bio_is_accepted() -> None:
    assert agg([row(cls="B-BIO")])[0]["t"] == "B-BIO"


def test_only_the_newest_week_is_kept(tmp_path: Path) -> None:
    rows = [row(name="OLD ONLY 1 MG TABLET", as_of="11/25/2026"), row(name="NEW 1 MG TABLET", as_of="12/02/2026")]
    data = build_data(write_csv(tmp_path / "a.csv", rows), min_drugs=1)
    assert [d["n"] for d in data["drugs"]] == ["NEW 1 MG TABLET"]
    assert data["as_of"] == "2026-12-02"


# --- the fail-loud guard (rule 4) ----------------------------------------------------------------------------------


def test_exactly_the_minimum_passes_and_one_below_fails(tmp_path: Path) -> None:
    assert build_data(write_csv(tmp_path / "ok.csv", many_drugs(MIN_DRUGS)))["count"] == 1000
    with pytest.raises(BuildError, match="999 drugs.*at least 1000"):
        build_data(write_csv(tmp_path / "low.csv", many_drugs(MIN_DRUGS - 1)))


def test_the_minimum_counts_drugs_not_rows(tmp_path: Path) -> None:
    rows = [row(ndc=f"{i:011d}") for i in range(1, 1500)]  # 1,499 rows, one drug
    with pytest.raises(BuildError, match="only 1 drugs"):
        build_data(write_csv(tmp_path / "a.csv", rows))


def test_missing_column_is_an_error(tmp_path: Path) -> None:
    for gone in HEADER:
        if gone in ("Effective Date", "Pharmacy Type Indicator", "Explanation Code", "Corresponding Generic Drug Effective Date"):
            continue  # columns the build does not read
        i = HEADER.index(gone)
        p = write_csv(tmp_path / "a.csv", [[v for j, v in enumerate(row()) if j != i]], [h for h in HEADER if h != gone])
        with pytest.raises(BuildError, match=f"missing columns: {gone}"):
            read_newest_week(p)


def test_empty_file_header_only_and_garbage(tmp_path: Path) -> None:
    empty = tmp_path / "empty.csv"
    empty.write_text("", encoding="utf-8")
    with pytest.raises(BuildError, match="missing columns"):
        read_newest_week(empty)
    with pytest.raises(BuildError, match="no data rows"):
        read_newest_week(write_csv(tmp_path / "h.csv", []))
    junk = tmp_path / "junk.csv"
    junk.write_bytes(b"\xff\xfe\x00bad\x80\x81" * 50)
    with pytest.raises(BuildError):
        read_newest_week(junk)
    html = tmp_path / "err.csv"
    html.write_text("<html><body>Service unavailable</body></html>", encoding="utf-8")
    with pytest.raises(BuildError, match="missing columns"):
        read_newest_week(html)


def test_missing_file_is_an_error(tmp_path: Path) -> None:
    with pytest.raises(BuildError, match="could not read"):
        read_newest_week(tmp_path / "nope.csv")


def test_bom_and_crlf_are_fine(tmp_path: Path) -> None:
    p = tmp_path / "a.csv"
    p.write_bytes(b"\xef\xbb\xbf" + csv_text([row()]).replace("\n", "\r\n").encode())
    assert read_newest_week(p)[1][0]["NDC Description"] == "DRUG A 10 MG TABLET"


# --- real CMS rows ---------------------------------------------------------------------------------------------------


def test_real_excerpt_matches_an_independent_calculation() -> None:
    path = FIXTURES / "nadac_excerpt.csv"
    data = build_data(path, min_drugs=1)
    assert data["as_of"] == "2026-12-02" and data["count"] == 10
    validate_drugs(data)
    with path.open(encoding="utf-8", newline="") as f:
        raw = [r for r in csv.DictReader(f) if r["As of Date"] == "12/02/2026"]
    by = {d["n"]: d for d in data["drugs"]}
    acy = [float(r["NADAC Per Unit"]) for r in raw if r["NDC Description"] == "ACYCLOVIR 5% OINTMENT"]
    assert by["ACYCLOVIR 5% OINTMENT"]["p"] == round(statistics.median(acy), 5)
    assert by["BILDYOS 60 MG/ML SYRINGE"]["t"] == "B-BIO"
    assert by["ADVAIR HFA 115-21 MCG INHALER"]["gp"] == 20.67371  # the only non-blank generic price among its rows
    assert by["BENZOYL PEROXIDE 5% WASH"]["u"] == "GM"  # 2 GM rows, 2 mL rows: the tie goes to GM


def test_older_weeks_in_the_excerpt_do_not_leak_into_prices() -> None:
    _, rows = read_newest_week(FIXTURES / "nadac_excerpt.csv")
    assert {r["As of Date"] for r in rows} == {"12/02/2026"}


# --- the written file --------------------------------------------------------------------------------------------------


def test_rendered_file_is_valid_json_one_drug_per_line_and_round_trips(tmp_path: Path) -> None:
    data = build_data(FIXTURES / "nadac_excerpt.csv", min_drugs=1)
    text = render(data)
    assert json.loads(text) == data
    assert text.count("\n") == len(data["drugs"]) + 7
    assert text.endswith("}\n")


def test_a_realistic_size_file_is_far_under_500kb_gzipped() -> None:
    drugs = [
        {"n": f"SOME FAIRLY LONG DRUG NAME {i} 10 MG/5 ML ORAL SOLUTION", "u": "ML", "p": 0.12345 + i / 1000, "t": "G", "otc": False, "gp": None, "ndc": f"{i:011d}"}
        for i in range(1, 9001)
    ]
    text = render({"as_of": "2026-12-02", "source": "CMS NADAC", "count": len(drugs), "drugs": drugs})
    assert len(gzip.compress(text.encode())) < 500_000


# --- skipped rows are counted, and too many is a failure (rule 4: never return a truncated result as complete) ------


def test_skipped_and_mixed_unit_rows_are_counted() -> None:
    rows = [dict(zip(HEADER, r, strict=True)) for r in [row(), row(price="n/a", ndc="00000000002"), row(ndc="bad", name="B 1 MG TABLET"),
                                                          row(name="C 1 MG TABLET", unit="GM"), row(name="C 1 MG TABLET", unit="ML", ndc="00000000005")]]
    drugs, stats = aggregate_with_stats(rows)
    assert len(drugs) == 2 and stats.rows == 5 and stats.skipped == 2 and stats.mixed_unit_names == 1


def test_too_many_skipped_rows_fail_the_build_but_exactly_at_the_limit_passes(tmp_path: Path) -> None:
    good = many_drugs(1000)
    at_limit = int(len(good) * MAX_SKIPPED_SHARE / (1 - MAX_SKIPPED_SHARE))  # the most skipped rows that stays within the limit
    bad = [row(name="X 1 MG TABLET", ndc=f"{i:011d}", price="$1.00") for i in range(at_limit)]
    data, stats = build_data_with_stats(write_csv(tmp_path / "ok.csv", good + bad))
    assert data["count"] == 1000 and stats.skipped == at_limit
    over = write_csv(tmp_path / "over.csv", good + bad + [row(name="X 1 MG TABLET", ndc="00000000999", price="$1.00")])
    with pytest.raises(BuildError, match="skipped .* rows"):
        build_data_with_stats(over)


def test_non_ascii_digits_are_not_digits() -> None:
    arabic = "١٢"  # two Arabic-Indic digits: Python's \d matches them, the page's \d does not
    assert parse_price(arabic) is None
    assert agg([row(ndc=arabic * 5 + "1")]) == []
    with pytest.raises(BuildError, match="As of Date"):
        parse_as_of(f"{arabic}/02/2026")


def test_a_failed_replace_with_a_failed_cleanup_is_still_a_build_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def deny_replace(*a: object, **k: object) -> None:
        raise PermissionError("held by another process")

    def deny_unlink(self: Path, *a: object, **k: object) -> None:
        raise PermissionError("held by antivirus")

    monkeypatch.setattr("rxreality.build.os.replace", deny_replace)
    monkeypatch.setattr("rxreality.build.time.sleep", lambda s: None)
    monkeypatch.setattr(Path, "unlink", deny_unlink)
    out = tmp_path / "drugs.json"
    with pytest.raises(BuildError, match="could not write"):
        write_atomic(out, "{}")
    assert not out.exists()


def test_a_stray_character_after_a_closing_quote_is_a_malformed_file_not_a_price(tmp_path: Path) -> None:
    """The default csv reader turns "0.1"9 into 0.19; strict mode raises. With 1,000 good drugs that value used to pass and replace the file."""
    good = csv_text(many_drugs(1000)).splitlines()
    bad = good[:-1] + [good[-1].replace(",1.00000,", ',"0.1"9,', 1)]
    assert bad[-1] != good[-1]
    p = tmp_path / "quote.csv"
    p.write_text("\n".join(bad) + "\n", encoding="utf-8")
    with pytest.raises(BuildError, match="malformed"):
        build_data(p)


def test_a_malformed_quote_leaves_the_existing_output_untouched(tmp_path: Path) -> None:
    out = tmp_path / "drugs.json"
    out.write_text("OLD", encoding="utf-8")
    good = csv_text(many_drugs(1000)).splitlines()
    p = tmp_path / "quote.csv"
    p.write_text("\n".join(good[:-1] + [good[-1].replace(",1.00000,", ',"0.1"9,', 1)]) + "\n", encoding="utf-8")
    with pytest.raises(BuildError):
        build_nadac(out, p)
    assert out.read_text(encoding="utf-8") == "OLD"
    assert _lock_is_free(out), "the lock is released after a failure"


def _two_snapshots(tmp_path: Path) -> tuple[Path, Path]:
    return (write_csv(tmp_path / "old.csv", many_drugs(1000, as_of="12/02/2026")), write_csv(tmp_path / "new.csv", many_drugs(1000, as_of="12/09/2026")))


def test_an_older_snapshot_paused_after_its_check_cannot_roll_back_a_newer_one(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Interleaving: the older build passes its stale check, pauses, the newer one writes, the older one wakes. Without the lock the older file wins."""
    out = tmp_path / "drugs.json"
    older, newer = _two_snapshots(tmp_path)
    real_write = build_module.write_atomic
    paused = threading.Event()

    def slow_first_write(path: Path, text: str) -> None:
        if not paused.is_set():
            paused.set()
            time.sleep(0.5)                      # the first writer to arrive stalls here, after its stale check
        real_write(path, text)

    monkeypatch.setattr(build_module, "write_atomic", slow_first_write)
    errors: list[str] = []

    def run(path: Path) -> None:
        try:
            build_nadac(out, path)
        except BuildError as e:
            errors.append(str(e))

    first = threading.Thread(target=run, args=(older,))
    first.start()
    paused.wait(5)
    second = threading.Thread(target=run, args=(newer,))
    second.start()
    first.join(20)
    second.join(20)
    assert json.loads(out.read_text(encoding="utf-8"))["as_of"] == "2026-12-09"
    assert errors == []
    assert _lock_is_free(out)


def test_the_newer_snapshot_first_then_the_older_is_refused(tmp_path: Path) -> None:
    out = tmp_path / "drugs.json"
    older, newer = _two_snapshots(tmp_path)
    build_nadac(out, newer)
    with pytest.raises(BuildError, match="older"):
        build_nadac(out, older)
    assert json.loads(out.read_text(encoding="utf-8"))["as_of"] == "2026-12-09"


def test_a_build_waits_for_a_lock_and_gives_up_with_a_clear_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    out = tmp_path / "drugs.json"
    older, _ = _two_snapshots(tmp_path)
    held = os.open(out.with_name("drugs.json.lock"), os.O_CREAT | os.O_RDWR)
    assert build_module._lock_fd(held)                       # another builder holds the lock
    monkeypatch.setattr(build_module, "LOCK_WAIT_SECONDS", 0.2)
    try:
        with pytest.raises(BuildError, match="another build is writing"):
            build_nadac(out, older)
        assert not out.exists()
    finally:
        build_module._unlock_fd(held)
        os.close(held)
    build_nadac(out, older)                                  # once it lets go, the same build works
    assert out.is_file()


def test_a_lock_left_behind_by_a_dead_build_does_not_block(tmp_path: Path) -> None:
    """CodeRabbit PR 7: file-based locks needed stale cleanup, and cleanup raced. An OS lock dies with its holder, so a leftover file is just a file."""
    out = tmp_path / "drugs.json"
    older, _ = _two_snapshots(tmp_path)
    out.with_name("drugs.json.lock").write_text("999999", encoding="utf-8")
    build_nadac(out, older)
    assert out.is_file()


def test_a_lock_error_that_is_not_contention_is_reported_at_once_not_retried(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    out = tmp_path / "drugs.json"
    older, _ = _two_snapshots(tmp_path)
    calls = []

    def broken(fd: int) -> bool:
        calls.append(fd)
        raise PermissionError(errno.EPERM, "not allowed")

    monkeypatch.setattr(build_module, "_lock_fd", broken)
    with pytest.raises(BuildError, match="could not lock"):
        build_nadac(out, older)
    assert len(calls) == 1 and not out.exists()


def test_two_threads_never_hold_the_lock_together(tmp_path: Path) -> None:
    out = tmp_path / "drugs.json"
    inside = []
    overlap = []

    def work() -> None:
        with build_module.output_lock(out):
            inside.append(1)
            if len(inside) > 1:
                overlap.append(True)
            time.sleep(0.05)
            inside.pop()

    threads = [threading.Thread(target=work) for _ in range(4)]
    for th in threads:
        th.start()
    for th in threads:
        th.join(20)
    assert overlap == []


def _lock_is_free(out: Path) -> bool:
    fd = os.open(out.with_name(out.name + ".lock"), os.O_CREAT | os.O_RDWR)
    try:
        return build_module._lock_fd(fd)
    finally:
        build_module._unlock_fd(fd)
        os.close(fd)


def test_a_repeated_column_name_is_an_error_not_a_second_price_that_wins(tmp_path: Path) -> None:
    out = tmp_path / "drugs.json"
    out.write_text("OLD", encoding="utf-8")
    lines = csv_text(many_drugs(1000)).splitlines()
    header = lines[0].split(",")
    i = header.index("NADAC Per Unit")
    lines[0] = lines[0] + ",NADAC Per Unit"
    lines[1:] = [ln + ",25.0" for ln in lines[1:]]
    assert header.count("NADAC Per Unit") == 1 and i >= 0
    p = tmp_path / "dup.csv"
    p.write_text("\n".join(lines) + "\n", encoding="utf-8")
    with pytest.raises(BuildError, match="repeats a column: NADAC Per Unit"):
        build_nadac(out, p)
    assert out.read_text(encoding="utf-8") == "OLD"
