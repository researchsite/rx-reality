"""The scaffold's own checks: the package imports and the repo files every later check relies on exist."""

from pathlib import Path

import rxreality

ROOT = Path(__file__).resolve().parent.parent


def test_package_imports() -> None:
    assert callable(rxreality.main)


def test_rule_files_exist() -> None:
    for name in ("AGENTS.md", "CLAUDE.md", "README.md", "LICENSE", ".github/workflows/tests.yml"):
        assert (ROOT / name).is_file(), name
