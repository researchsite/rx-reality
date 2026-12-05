"""The Python twin of `RX.validateDrugs` in site/rx-reality/rx.js: same checks, so what the build writes the page accepts.

tests/test_validate.py runs both on the same files, so the two cannot drift apart unnoticed.
"""

import math
import re
from datetime import date
from typing import Any

from rxreality.errors import BuildError

UNITS = ("EA", "GM", "ML")
TYPES = ("G", "B", "B-ANDA", "B-BIO")


def _number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v > 0


def validate_drugs(data: Any) -> None:
    """Raise BuildError('drugs.json: ...') on the first problem."""

    def fail(msg: str) -> None:
        raise BuildError("drugs.json: " + msg)

    if not isinstance(data, dict):
        fail("not an object")
    as_of = data.get("as_of")
    if not isinstance(as_of, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", as_of):
        fail("as_of is not an ISO date")
    try:
        date.fromisoformat(as_of)
    except ValueError:
        fail("as_of is not an ISO date")
    if not isinstance(data.get("source"), str) or not data["source"]:
        fail("source is missing")
    drugs = data.get("drugs")
    if not isinstance(drugs, list) or not drugs:
        fail("drugs is empty or not a list")
    count = data.get("count")
    if isinstance(count, bool) or count != len(drugs):
        fail(f"count ({count}) does not match the list ({len(drugs)})")
    for i, d in enumerate(drugs):
        at = f"drugs[{i}]: "
        if not isinstance(d, dict):
            fail(at + "not an object")
        if not isinstance(d.get("n"), str) or not d["n"].strip():
            fail(at + "n (name) is blank")
        if d.get("u") not in UNITS:
            fail(at + "u (unit) is not EA, GM or ML")
        if not _number(d.get("p")):
            fail(at + "p (price) is not a positive number")
        if d.get("t") not in TYPES:
            fail(at + "t (type) is not G, B, B-ANDA or B-BIO")
        if not isinstance(d.get("otc"), bool):
            fail(at + "otc is not true or false")
        if d.get("gp") is not None and not _number(d.get("gp")):
            fail(at + "gp is not null or a positive number")
        if not isinstance(d.get("ndc"), str) or not re.fullmatch(r"[0-9]{11}", d["ndc"]):
            fail(at + "ndc is not 11 digits")
