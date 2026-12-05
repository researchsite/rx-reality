"""The Python validator and the page's `RX.validateDrugs` accept and reject the same files (AGENTS.md rule 10, T2 criterion 7)."""

import copy
import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

from rxreality.build import build_data
from rxreality.errors import BuildError
from rxreality.validate import validate_drugs

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = Path(__file__).parent / "fixtures"
SAMPLE = json.loads((FIXTURES / "drugs.sample.json").read_text(encoding="utf-8"))
NODE = shutil.which("node")


def mutated(mutate: Any) -> dict[str, Any]:
    d: dict[str, Any] = copy.deepcopy(SAMPLE)
    mutate(d)
    return d


BAD: list[tuple[str, Any]] = [
    ("as_of format", lambda d: d.update(as_of="11/30/2026")),
    ("as_of not a date", lambda d: d.update(as_of="2026-13-45")),
    ("as_of 30 February", lambda d: d.update(as_of="2026-02-30")),
    ("as_of Arabic digits", lambda d: d.update(as_of="٢٠٢٦-12-02")),
    ("as_of missing", lambda d: d.pop("as_of")),
    ("source blank", lambda d: d.update(source="")),
    ("empty drugs", lambda d: d.update(drugs=[], count=0)),
    ("drugs not a list", lambda d: d.update(drugs={})),
    ("count wrong", lambda d: d.update(count=99)),
    ("count true", lambda d: d.update(count=True)),
    ("blank name", lambda d: d["drugs"][0].update(n="  ")),
    ("unit", lambda d: d["drugs"][0].update(u="TAB")),
    ("price zero", lambda d: d["drugs"][0].update(p=0)),
    ("price negative", lambda d: d["drugs"][0].update(p=-1)),
    ("price text", lambda d: d["drugs"][0].update(p="0.04")),
    ("price null", lambda d: d["drugs"][0].update(p=None)),
    ("price bool", lambda d: d["drugs"][0].update(p=True)),
    ("type", lambda d: d["drugs"][0].update(t="X")),
    ("type inherited name", lambda d: d["drugs"][0].update(t="toString")),
    ("unit inherited name", lambda d: d["drugs"][0].update(u="constructor")),
    ("unit array", lambda d: d["drugs"][0].update(u=["EA"])),
    ("type array", lambda d: d["drugs"][0].update(t=["G"])),
    ("unit proto", lambda d: d["drugs"][0].update(u="__proto__")),
    ("otc text", lambda d: d["drugs"][0].update(otc="N")),
    ("gp zero", lambda d: d["drugs"][0].update(gp=0)),
    ("gp text", lambda d: d["drugs"][0].update(gp="1")),
    ("ndc short", lambda d: d["drugs"][0].update(ndc="123")),
    ("ndc Arabic digits", lambda d: d["drugs"][0].update(ndc="١" * 11)),
    ("ndc number", lambda d: d["drugs"][0].update(ndc=12345678901)),
    ("drug null", lambda d: d["drugs"].__setitem__(0, None)),
]


def test_the_sample_and_a_b_bio_row_pass() -> None:
    validate_drugs(SAMPLE)
    validate_drugs(mutated(lambda d: d["drugs"][0].update(t="B-BIO")))


@pytest.mark.parametrize("label,mutate", BAD, ids=[b[0] for b in BAD])
def test_python_validator_rejects(label: str, mutate: Any) -> None:
    with pytest.raises(BuildError, match="^drugs.json: "):
        validate_drugs(mutated(mutate))


@pytest.mark.parametrize("value", [None, [], "x", 3])
def test_non_objects_are_rejected(value: Any) -> None:
    with pytest.raises(BuildError, match="not an object"):
        validate_drugs(value)


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_the_page_validator_agrees_on_every_case_and_on_the_real_excerpt() -> None:
    cases = [("ok", SAMPLE), ("excerpt", build_data(FIXTURES / "nadac_excerpt.csv", min_drugs=1))]
    cases += [(label, mutated(m)) for label, m in BAD]
    script = (
        "const RX=require(process.argv[1]);const cases=JSON.parse(require('fs').readFileSync(0,'utf8'));"
        "console.log(JSON.stringify(cases.map(([l,d])=>{try{RX.validateDrugs(d);return [l,true]}catch(e){return [l,false]}})))"
    )
    assert NODE
    proc = subprocess.run(
        [NODE, "-e", script, str(ROOT / "site" / "rx-reality" / "rx.js")],
        input=json.dumps(cases),
        capture_output=True,
        text=True,
        check=True,
    )
    js = {label: ok for label, ok in json.loads(proc.stdout)}
    py = {}
    for label, d in cases:
        try:
            validate_drugs(d)
            py[label] = True
        except BuildError:
            py[label] = False
    assert js == py
    assert py["ok"] and py["excerpt"] and not any(v for k, v in py.items() if k not in ("ok", "excerpt"))
