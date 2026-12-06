"""Turn the CMS NADAC CSV into the compact `drugs.json` described in docs/drugs-schema.md.

The CSV holds every weekly `As of Date` of the year (over a million rows); only the newest week is kept.
Failures raise BuildError; nothing is written to the output unless every check passed (AGENTS.md rule 4).
"""

import csv
import json
import os
import re
import statistics
import tempfile
import time
from collections import Counter, defaultdict
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Any

from rxreality.errors import BuildError
from rxreality.sources import cms
from rxreality.validate import TYPES, UNITS, validate_drugs

MIN_DRUGS = 1000
REPLACE_TRIES = 10
LOCK_WAIT_SECONDS = 60.0       # how long a build waits for another build that is writing the same output
LOCK_STALE_SECONDS = 600.0     # a lock file older than this belongs to a build that died
MAX_SKIPPED_SHARE = 0.05  # more unusable rows than this share of the newest week means the CMS format changed
SOURCE = "CMS NADAC"
REQUIRED_COLUMNS = (
    "NDC Description",
    "NDC",
    "NADAC Per Unit",
    "Pricing Unit",
    "OTC",
    "Classification for Rate Setting",
    "Corresponding Generic Drug NADAC Per Unit",
    "As of Date",
)
# [0-9], not \d: Python's \d also matches non-ASCII digits, which the page's validator rejects
_DATE = re.compile(r"[0-9]{2}/[0-9]{2}/[0-9]{4}")
_PRICE = re.compile(r"[0-9]+(\.[0-9]+)?")
_NDC = re.compile(r"[0-9]{11}")

# One kept CSV row: (unit, price, classification, otc, generic price or None, ndc)
Row = tuple[str, float, str, bool, float | None, str]


def parse_as_of(text: str | None) -> date:
    """CMS writes MM/DD/YYYY. Any other shape is an error, never a guess."""
    if text is None or not _DATE.fullmatch(text.strip()):
        raise BuildError(f"As of Date is not MM/DD/YYYY: {text!r}")
    try:
        return datetime.strptime(text.strip(), "%m/%d/%Y").date()
    except ValueError:
        raise BuildError(f"As of Date is not a real date: {text!r}") from None


def parse_price(text: str | None) -> float | None:
    """A positive decimal number, or None for blank, text, zero, negative and anything else."""
    if text is None or not _PRICE.fullmatch(text.strip()):
        return None
    value = float(text)
    return value if value > 0 else None


def group_name(description: str) -> str:
    return " ".join(description.split()).upper()


def _most_common(values: list[str]) -> str:
    """Most frequent value; a tie goes to the alphabetically first one, so two runs on one file agree."""
    counts = Counter(values)
    top = max(counts.values())
    return min(v for v, c in counts.items() if c == top)


def read_newest_week(csv_path: Path) -> tuple[date, list[dict[str, str]]]:
    """Stream the CSV; return the newest As of Date and that week's rows. Old weeks are dropped as they are read."""
    newest: date | None = None
    rows: list[dict[str, str]] = []
    try:
        with csv_path.open(newline="", encoding="utf-8-sig") as f:
            reader = csv.DictReader(f, strict=True)       # strict: a stray character after a closing quote ("0.1"9) is an error, not a price of 0.19
            missing = [c for c in REQUIRED_COLUMNS if c not in (reader.fieldnames or [])]
            if missing:
                raise BuildError("the CSV is missing columns: " + ", ".join(missing))
            names = reader.fieldnames or []
            repeated = sorted({c for c in names if names.count(c) > 1})
            if repeated:      # DictReader keeps the LAST of two same-named columns: a second price column would silently win
                raise BuildError("the CSV repeats a column: " + ", ".join(repeated))
            for row in reader:
                if None in row or any(value is None for value in row.values()):   # DictReader fills a short row with None and files extra cells under None
                    raise BuildError(f"the CSV row at line {reader.line_num} has the wrong number of cells")
                day = parse_as_of(row["As of Date"])
                if newest is None or day > newest:
                    newest, rows = day, []
                if day == newest:
                    rows.append(row)
    except (csv.Error, UnicodeDecodeError) as e:
        raise BuildError(f"the CSV is malformed: {e}") from e
    except OSError as e:
        raise BuildError(f"could not read the CSV: {e}") from e
    if newest is None:
        raise BuildError("the CSV has no data rows")
    return newest, rows


def _keep(row: dict[str, str]) -> tuple[str, Row] | None:
    """(group name, kept row) for a usable row; None for a blank name, blank/non-numeric price or a bad NDC."""
    name = group_name(row["NDC Description"] or "")
    price = parse_price(row["NADAC Per Unit"])
    ndc = (row["NDC"] or "").strip()
    if not name or price is None or not _NDC.fullmatch(ndc):
        return None
    unit = (row["Pricing Unit"] or "").strip()
    if unit not in UNITS:
        raise BuildError(f"unknown Pricing Unit {unit!r} for {name!r}")
    cls = (row["Classification for Rate Setting"] or "").strip()
    if cls not in TYPES:
        raise BuildError(f"unknown Classification for Rate Setting {cls!r} for {name!r}")
    otc = (row["OTC"] or "").strip() == "Y"
    return name, (unit, price, cls, otc, parse_price(row["Corresponding Generic Drug NADAC Per Unit"]), ndc)


@dataclass(frozen=True)
class Stats:
    """What the build left out or decided, so a weekly refresh can be read at a glance."""

    rows: int
    skipped: int  # blank name, blank/non-numeric price or bad NDC
    mixed_unit_names: int  # names sold in more than one pricing unit (priced in the most common one)

    def notes(self) -> list[str]:
        out = [f"{self.rows} rows of the newest week, {self.skipped} skipped (blank name, blank or non-numeric price, bad NDC)."]
        if self.mixed_unit_names:
            out.append(f"{self.mixed_unit_names} names are sold in more than one unit; each is priced in its most common unit only.")
        return out


def aggregate(rows: list[dict[str, str]]) -> list[dict[str, Any]]:
    return aggregate_with_stats(rows)[0]


def aggregate_with_stats(rows: list[dict[str, str]]) -> tuple[list[dict[str, Any]], Stats]:
    """One entry per drug name. A name sold in more than one unit is priced in its most common unit only,
    so a median never mixes per-GM and per-mL prices; ties between units, classes or OTC flags are
    decided alphabetically (the same file always gives the same output)."""
    groups: dict[str, list[Row]] = defaultdict(list)
    skipped = 0
    for r in rows:
        kept = _keep(r)
        if kept:
            groups[kept[0]].append(kept[1])
        else:
            skipped += 1
    drugs: list[dict[str, Any]] = []
    mixed = sum(1 for g in groups.values() if len({r[0] for r in g}) > 1)
    for name in sorted(groups):
        unit = _most_common([r[0] for r in groups[name]])
        same = [r for r in groups[name] if r[0] == unit]
        generic = [r[4] for r in same if r[4] is not None]
        drugs.append(
            {
                "n": name,
                "u": unit,
                "p": round(statistics.median(r[1] for r in same), 5),
                "t": _most_common([r[2] for r in same]),
                "otc": _most_common(["Y" if r[3] else "N" for r in same]) == "Y",
                "gp": round(statistics.median(generic), 5) if generic else None,
                "ndc": min(r[5] for r in same),
            }
        )
    return drugs, Stats(rows=len(rows), skipped=skipped, mixed_unit_names=mixed)


def build_data(csv_path: Path, min_drugs: int = MIN_DRUGS) -> dict[str, Any]:
    return build_data_with_stats(csv_path, min_drugs)[0]


def build_data_with_stats(csv_path: Path, min_drugs: int = MIN_DRUGS) -> tuple[dict[str, Any], Stats]:
    """The full drugs.json object for a CSV, validated, with what was skipped; or a BuildError."""
    as_of, rows = read_newest_week(csv_path)
    drugs, stats = aggregate_with_stats(rows)
    if stats.skipped > stats.rows * MAX_SKIPPED_SHARE:
        raise BuildError(
            f"skipped {stats.skipped} of {stats.rows} rows ({as_of.isoformat()}); more than {MAX_SKIPPED_SHARE:.0%} unusable rows "
            "means the CMS file changed shape"
        )
    if len(drugs) < min_drugs:
        raise BuildError(f"only {len(drugs)} drugs in the newest week ({as_of.isoformat()}); at least {min_drugs} are required")
    data = {"as_of": as_of.isoformat(), "source": SOURCE, "count": len(drugs), "drugs": drugs}
    validate_drugs(data)
    return data, stats


def render(data: dict[str, Any]) -> str:
    """Valid JSON with one drug per line, so a weekly refresh is a readable git diff."""
    head = {k: data[k] for k in ("as_of", "source", "count")}
    lines = ",\n".join("    " + json.dumps(d, separators=(", ", ": "), ensure_ascii=False) for d in data["drugs"])
    return json.dumps(head, indent=2)[:-2] + ',\n  "drugs": [\n' + lines + "\n  ]\n}\n"


def _replace(tmp: str, out: Path) -> None:
    """os.replace, retried briefly: on Windows it fails with PermissionError while another writer is replacing the same file."""
    for attempt in range(REPLACE_TRIES):
        try:
            os.replace(tmp, out)
            return
        except PermissionError:
            if attempt == REPLACE_TRIES - 1:
                raise
            time.sleep(0.05 * (attempt + 1))


def write_atomic(out: Path, text: str) -> None:
    """Write to a temp file in the same folder, then replace: a reader or a second writer never sees half a file."""
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=out.parent, prefix=out.name + ".", suffix=".tmp")
    except OSError as e:
        raise BuildError(f"could not write {out}: {e}") from e
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        _replace(tmp, out)
    except OSError as e:
        raise BuildError(f"could not write {out}: {e}") from e
    finally:
        try:
            Path(tmp).unlink(missing_ok=True)
        except OSError:
            pass  # a leftover .tmp is harmless; it must not hide the real error


def _break_stale(lock: Path) -> None:
    """Remove a stale lock without deleting a live one that another builder created a moment ago.

    Two builders can both see the same stale file. The one that wins `<lock>.break` looks at the age AGAIN and only then removes it;
    the other finds the lock fresh (the winner's new one) and leaves it alone.
    """
    guard = lock.with_name(lock.name + ".break")
    try:
        fd = os.open(guard, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        try:
            if time.time() - guard.stat().st_mtime > LOCK_STALE_SECONDS:
                guard.unlink(missing_ok=True)             # a builder died while breaking: do not wait for it forever
        except OSError:
            pass
        return
    except OSError:
        return
    try:
        os.close(fd)
        try:
            if time.time() - lock.stat().st_mtime > LOCK_STALE_SECONDS:      # checked under the guard: it may be a new lock now
                lock.unlink(missing_ok=True)
        except OSError:
            pass
    finally:
        guard.unlink(missing_ok=True)


@contextmanager
def output_lock(out: Path) -> Iterator[None]:
    """One writer at a time per output file, across processes: the stale check and the replace must not interleave with another build's.

    Without it two builds can both pass `refuse_older_than` against the same old file, and the one holding the OLDER snapshot can
    replace the newer one last. The lock is a file made with O_EXCL next to the output; a lock left by a dead build is removed once stale.
    """
    lock = out.with_name(out.name + ".lock")
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
    except OSError as e:
        raise BuildError(f"could not write {out}: {e}") from e
    deadline = time.monotonic() + LOCK_WAIT_SECONDS
    while True:
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            break
        except FileExistsError:
            try:
                age = time.time() - lock.stat().st_mtime
            except OSError:
                continue                                  # it was just released: try again at once
            if age > LOCK_STALE_SECONDS:
                _break_stale(lock)
                continue
            if time.monotonic() > deadline:
                raise BuildError(f"another build is writing {out} (lock file {lock.name}); try again, or delete the lock if no build is running") from None
            time.sleep(0.05)
        except OSError as e:
            raise BuildError(f"could not lock {out}: {e}") from e
    try:
        os.write(fd, str(os.getpid()).encode())
        os.close(fd)
        yield
    finally:
        lock.unlink(missing_ok=True)


def refuse_older_than(out: Path, as_of: str) -> None:
    """A snapshot older than the file already at `out` is a stale CMS answer, never an update. An unreadable `out` is ignored."""
    try:
        existing = date.fromisoformat(json.loads(out.read_text(encoding="utf-8"))["as_of"])
    except (OSError, ValueError, KeyError, TypeError):
        return
    if date.fromisoformat(as_of) < existing:
        raise BuildError(f"the CMS snapshot ({as_of}) is older than {out} ({existing.isoformat()}); not replacing it")


def build_nadac(out: Path, csv_path: Path | None = None, min_drugs: int = MIN_DRUGS) -> tuple[dict[str, Any], Stats]:
    """Download (unless `csv_path` is given), aggregate, validate, write. Returns the data written and its stats."""
    if csv_path is not None:
        data, stats = build_data_with_stats(csv_path, min_drugs)
    else:
        with tempfile.TemporaryDirectory(prefix="nadac-") as tmp:
            downloaded = Path(tmp) / "nadac.csv"
            cms.fetch_latest_csv(downloaded)
            data, stats = build_data_with_stats(downloaded, min_drugs)
    with output_lock(out):                            # the check and the replace happen together, or not at all
        refuse_older_than(out, data["as_of"])
        write_atomic(out, render(data))
    return data, stats
