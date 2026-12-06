"""Shared test helpers: tiny NADAC CSVs written from rows, so each test states only what it is about."""

import csv
import io
from pathlib import Path

HEADER = [
    "NDC Description",
    "NDC",
    "NADAC Per Unit",
    "Effective Date",
    "Pricing Unit",
    "Pharmacy Type Indicator",
    "OTC",
    "Explanation Code",
    "Classification for Rate Setting",
    "Corresponding Generic Drug NADAC Per Unit",
    "Corresponding Generic Drug Effective Date",
    "As of Date",
]


def row(
    name: str = "DRUG A 10 MG TABLET",
    ndc: str = "00000000001",
    price: str = "1.00000",
    unit: str = "EA",
    otc: str = "N",
    cls: str = "G",
    gp: str = "",
    as_of: str = "12/02/2026",
) -> list[str]:
    return [name, ndc, price, "11/19/2026", unit, "C/I", otc, "1", cls, gp, "", as_of]


def csv_text(rows: list[list[str]], header: list[str] | None = None) -> str:
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\n")
    w.writerow(header or HEADER)
    w.writerows(rows)
    return out.getvalue()


def write_csv(path: Path, rows: list[list[str]], header: list[str] | None = None) -> Path:
    path.write_text(csv_text(rows, header), encoding="utf-8")
    return path


def many_drugs(n: int, as_of: str = "12/02/2026") -> list[list[str]]:
    """n rows with n different names."""
    return [row(name=f"DRUG {i:05d} 10 MG TABLET", ndc=f"{i:011d}", as_of=as_of) for i in range(1, n + 1)]
