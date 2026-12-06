"""`rxreality build-nadac` end to end: exit codes, `Error: ...`, and the output file is never damaged (AGENTS.md rule 4)."""

import json
import re
import threading
from pathlib import Path

import pytest
import respx
from helpers import many_drugs, row, write_csv
from typer.testing import CliRunner

from rxreality import app
from rxreality.build import build_nadac
from rxreality.errors import BuildError
from rxreality.sources import cms

FIXTURES = Path(__file__).parent / "fixtures"
META = json.loads((FIXTURES / "nadac_metastore.json").read_text(encoding="utf-8"))
CSV_URL = META["distribution"][0]["downloadURL"]
runner = CliRunner()
OLD = '{"as_of": "2000-01-01", "source": "CMS NADAC", "count": 0, "drugs": []}\n'


@pytest.fixture(autouse=True)
def plain_help(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NO_COLOR", "1")
    monkeypatch.setenv("TERMINAL_WIDTH", "200")
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)


def test_help_is_readable_plain_text() -> None:
    r = runner.invoke(app, ["build-nadac", "--help"])
    assert r.exit_code == 0
    assert "--out" in r.output and "--from-csv" in r.output and "drugs.json" in r.output
    assert "\x1b[" not in r.output


def test_default_out_is_data_drugs_json(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    csv_path = write_csv(tmp_path / "n.csv", many_drugs(1000))
    monkeypatch.chdir(tmp_path)
    r = runner.invoke(app, ["build-nadac", "--from-csv", str(csv_path)])
    assert r.exit_code == 0, r.output
    assert json.loads((tmp_path / "data" / "drugs.json").read_text(encoding="utf-8"))["count"] == 1000
    assert "Wrote" in r.output and "1000 drugs" in r.output and "2026-12-02" in r.output


def test_success_from_a_local_csv(tmp_path: Path) -> None:
    out = tmp_path / "out" / "nested" / "x.json"
    r = runner.invoke(app, ["build-nadac", "--from-csv", str(write_csv(tmp_path / "n.csv", many_drugs(1000))), "--out", str(out)])
    assert r.exit_code == 0 and out.is_file()


@pytest.mark.parametrize(
    "rows,message",
    [(many_drugs(999), "999 drugs"), ([], "no data rows"), ([row(as_of="2026-12-02")], "As of Date")],
)
def test_bad_csv_exits_1_with_error_and_leaves_the_old_file_alone(tmp_path: Path, rows: list[list[str]], message: str) -> None:
    out = tmp_path / "drugs.json"
    out.write_text(OLD, encoding="utf-8")
    r = runner.invoke(app, ["build-nadac", "--from-csv", str(write_csv(tmp_path / "n.csv", rows)), "--out", str(out)])
    assert r.exit_code == 1
    assert r.output.startswith("Error: ") and message in r.output
    assert "Traceback" not in r.output
    assert out.read_text(encoding="utf-8") == OLD
    assert [p.name for p in tmp_path.iterdir() if p.suffix == ".tmp"] == []


def test_a_failed_build_does_not_create_the_output(tmp_path: Path) -> None:
    out = tmp_path / "drugs.json"
    r = runner.invoke(app, ["build-nadac", "--from-csv", str(tmp_path / "missing.csv"), "--out", str(out)])
    assert r.exit_code == 1 and "Error: " in r.output and not out.exists()


@respx.mock
@pytest.mark.parametrize("status", [403, 404, 429, 500])
def test_download_failure_exits_1_and_keeps_the_old_file(tmp_path: Path, status: int) -> None:
    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).respond(status)
    out = tmp_path / "drugs.json"
    out.write_text(OLD, encoding="utf-8")
    r = runner.invoke(app, ["build-nadac", "--out", str(out)])
    assert r.exit_code == 1 and r.output.startswith("Error: ")
    assert out.read_text(encoding="utf-8") == OLD


@respx.mock
def test_download_then_build_writes_a_valid_file(tmp_path: Path) -> None:
    from helpers import csv_text

    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).respond(content=csv_text(many_drugs(1000)).encode())
    out = tmp_path / "drugs.json"
    r = runner.invoke(app, ["build-nadac", "--out", str(out)])
    assert r.exit_code == 0, r.output
    assert json.loads(out.read_text(encoding="utf-8"))["count"] == 1000


@respx.mock
def test_a_guard_failure_after_a_good_download_keeps_the_old_file(tmp_path: Path) -> None:
    from helpers import csv_text

    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).respond(content=csv_text(many_drugs(5)).encode())
    out = tmp_path / "drugs.json"
    out.write_text(OLD, encoding="utf-8")
    r = runner.invoke(app, ["build-nadac", "--out", str(out)])
    assert r.exit_code == 1 and "at least 1000" in r.output
    assert out.read_text(encoding="utf-8") == OLD


def test_out_that_cannot_be_written_is_an_error(tmp_path: Path) -> None:
    blocker = tmp_path / "file"
    blocker.write_text("x", encoding="utf-8")
    r = runner.invoke(app, ["build-nadac", "--from-csv", str(write_csv(tmp_path / "n.csv", many_drugs(1000))), "--out", str(blocker / "d.json")])
    assert r.exit_code == 1 and r.output.startswith("Error: could not write")


def test_two_writers_on_one_file_leave_a_complete_valid_file(tmp_path: Path) -> None:
    a = write_csv(tmp_path / "a.csv", many_drugs(1000))
    b = write_csv(tmp_path / "b.csv", many_drugs(1200))
    out = tmp_path / "drugs.json"
    errors: list[BaseException] = []

    def run(p: Path) -> None:
        try:
            for _ in range(5):
                build_nadac(out, p)
        except BaseException as e:  # noqa: BLE001 - collected and asserted below
            errors.append(e)

    threads = [threading.Thread(target=run, args=(p,)) for p in (a, b)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    data = json.loads(out.read_text(encoding="utf-8"))
    assert data["count"] in (1000, 1200) and len(data["drugs"]) == data["count"]
    assert [p.name for p in tmp_path.iterdir() if p.suffix == ".tmp"] == []


def test_build_error_is_the_only_failure_type_for_a_bad_csv(tmp_path: Path) -> None:
    with pytest.raises(BuildError):
        build_nadac(tmp_path / "o.json", write_csv(tmp_path / "n.csv", [row(unit="TAB")]))


def test_no_ansi_in_error_output(tmp_path: Path) -> None:
    r = runner.invoke(app, ["build-nadac", "--from-csv", str(tmp_path / "missing.csv")])
    assert not re.search(r"\x1b\[", r.output)


def _file_dated(path: Path, as_of: str) -> None:
    path.write_text(json.dumps({"as_of": as_of, "source": "CMS NADAC", "count": 1, "drugs": [
        {"n": "X 1 MG TABLET", "u": "EA", "p": 1.0, "t": "G", "otc": False, "gp": None, "ndc": "00000000001"}]}), encoding="utf-8")


def test_an_older_snapshot_never_replaces_a_newer_file(tmp_path: Path) -> None:
    out = tmp_path / "drugs.json"
    _file_dated(out, "2026-12-09")
    before = out.read_text(encoding="utf-8")
    r = runner.invoke(app, ["build-nadac", "--from-csv", str(write_csv(tmp_path / "n.csv", many_drugs(1000))), "--out", str(out)])
    assert r.exit_code == 1 and "older" in r.output and "2026-12-02" in r.output and "2026-12-09" in r.output
    assert out.read_text(encoding="utf-8") == before


def test_the_same_or_a_newer_snapshot_replaces_the_file(tmp_path: Path) -> None:
    out = tmp_path / "drugs.json"
    for existing in ("2026-12-02", "2026-11-25"):
        _file_dated(out, existing)
        r = runner.invoke(app, ["build-nadac", "--from-csv", str(write_csv(tmp_path / "n.csv", many_drugs(1000))), "--out", str(out)])
        assert r.exit_code == 0, r.output
        assert json.loads(out.read_text(encoding="utf-8"))["count"] == 1000


@pytest.mark.parametrize("existing", ["", "not json", "[]", '{"as_of": "soon"}', '{"as_of": "2026-13-45"}'])
def test_an_unreadable_existing_file_does_not_block_the_build(tmp_path: Path, existing: str) -> None:
    out = tmp_path / "drugs.json"
    out.write_text(existing, encoding="utf-8")
    r = runner.invoke(app, ["build-nadac", "--from-csv", str(write_csv(tmp_path / "n.csv", many_drugs(1000))), "--out", str(out)])
    assert r.exit_code == 0, r.output


def test_a_temp_directory_that_cannot_be_made_is_an_error_not_a_traceback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(*a: object, **k: object) -> None:
        raise OSError("No space left on device")

    monkeypatch.setattr("rxreality.build.tempfile.TemporaryDirectory", broken)
    r = runner.invoke(app, ["build-nadac", "--out", str(tmp_path / "d.json")])
    assert r.exit_code == 1 and r.output.startswith("Error: ") and "No space" in r.output
