"""The weekly refresh workflow keeps the promises AGENTS.md rule 4 makes about it (read as text; no YAML parser needed)."""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXT = (ROOT / ".github" / "workflows" / "refresh-nadac.yml").read_text(encoding="utf-8")


def test_the_refresh_is_enabled() -> None:
    assert "if: false" not in TEXT
    assert "DISABLED" not in TEXT


def test_it_runs_the_tests_before_the_build_and_builds_into_the_committed_file() -> None:
    assert TEXT.index("uv run pytest -q") < TEXT.index("uv run rxreality build-nadac --out data/drugs.json")


def test_it_only_proposes_the_data_file_through_a_pull_request_and_never_pushes_to_main() -> None:
    assert "peter-evans/create-pull-request" in TEXT
    assert "add-paths: data/drugs.json" in TEXT
    assert "branch: data/nadac-refresh" in TEXT
    assert "git push" not in TEXT


def test_two_runs_cannot_overlap_and_the_install_uses_the_lock_file() -> None:
    assert "concurrency:" in TEXT and "group: refresh-nadac" in TEXT and "cancel-in-progress: false" in TEXT
    assert "uv sync --locked" in TEXT
