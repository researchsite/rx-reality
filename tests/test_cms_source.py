"""The CMS download, with the network mocked (AGENTS.md rule 3): the metastore, then the CSV."""

import json
from pathlib import Path

import httpx
import pytest
import respx

from rxreality.errors import BuildError
from rxreality.sources import cms

FIXTURES = Path(__file__).parent / "fixtures"
META = json.loads((FIXTURES / "nadac_metastore.json").read_text(encoding="utf-8"))
CSV_URL = META["distribution"][0]["downloadURL"]


def test_dataset_id_and_url_are_the_verified_ones() -> None:
    assert cms.DATASET_ID == "fbb83258-11c7-47f5-8b18-5f8e79f7e704"
    assert cms.METASTORE_URL.endswith("/items/" + cms.DATASET_ID)
    assert CSV_URL.startswith("https://download.medicaid.gov/data/nadac-")


@respx.mock
def test_downloads_the_csv_named_by_the_metastore(tmp_path: Path) -> None:
    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).respond(content=b"a,b\n1,2\n")
    dest = tmp_path / "x.csv"
    cms.fetch_latest_csv(dest)
    assert dest.read_bytes() == b"a,b\n1,2\n"


@respx.mock
def test_the_csv_url_is_never_hard_coded(tmp_path: Path) -> None:
    other = dict(META, distribution=[{"downloadURL": "https://download.medicaid.gov/data/next-week.csv"}])
    respx.get(cms.METASTORE_URL).respond(json=other)
    respx.get("https://download.medicaid.gov/data/next-week.csv").respond(content=b"x")
    cms.fetch_latest_csv(tmp_path / "x.csv")
    assert (tmp_path / "x.csv").read_bytes() == b"x"


@respx.mock
@pytest.mark.parametrize("status", [403, 404, 429, 500, 503])
def test_metastore_http_errors(status: int, tmp_path: Path) -> None:
    respx.get(cms.METASTORE_URL).respond(status)
    with pytest.raises(BuildError, match="metastore"):
        cms.fetch_latest_csv(tmp_path / "x.csv")


@respx.mock
@pytest.mark.parametrize("status", [403, 404, 429, 500])
def test_csv_http_errors(status: int, tmp_path: Path) -> None:
    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).respond(status)
    with pytest.raises(BuildError, match="download the CMS CSV"):
        cms.fetch_latest_csv(tmp_path / "x.csv")


@respx.mock
def test_network_failure(tmp_path: Path) -> None:
    respx.get(cms.METASTORE_URL).mock(side_effect=httpx.ConnectError("no route"))
    with pytest.raises(BuildError, match="metastore"):
        cms.fetch_latest_csv(tmp_path / "x.csv")
    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).mock(side_effect=httpx.ReadTimeout("slow"))
    with pytest.raises(BuildError, match="download the CMS CSV"):
        cms.fetch_latest_csv(tmp_path / "x.csv")


@respx.mock
def test_metastore_that_is_not_json(tmp_path: Path) -> None:
    respx.get(cms.METASTORE_URL).respond(content=b"<html>maintenance</html>")
    with pytest.raises(BuildError, match="not JSON"):
        cms.fetch_latest_csv(tmp_path / "x.csv")


@pytest.mark.parametrize(
    "meta",
    [{}, [], None, {"distribution": []}, {"distribution": [{}]}, {"distribution": [{"downloadURL": ""}]}, {"distribution": [{"downloadURL": 5}]},
     {"distribution": [{"downloadURL": "http://insecure.example/x.csv"}]}, {"distribution": [{"downloadURL": "file:///etc/passwd"}]}],
)
def test_metastore_with_a_missing_or_unsafe_download_url(meta: object) -> None:
    with pytest.raises(BuildError, match="downloadURL|https"):
        cms.csv_url_from_metastore(meta)


@respx.mock
def test_a_response_over_the_size_cap_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cms, "MAX_DOWNLOAD_BYTES", 10)
    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).respond(content=b"x" * 11)
    with pytest.raises(BuildError, match="larger than"):
        cms.fetch_latest_csv(tmp_path / "x.csv")


@respx.mock
def test_exactly_at_the_size_cap_is_accepted(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(cms, "MAX_DOWNLOAD_BYTES", 10)
    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).respond(content=b"x" * 10)
    cms.fetch_latest_csv(tmp_path / "x.csv")
    assert (tmp_path / "x.csv").stat().st_size == 10


@respx.mock
def test_an_invalid_download_url_is_a_build_error_not_a_traceback(tmp_path: Path) -> None:
    respx.get(cms.METASTORE_URL).respond(json={"distribution": [{"downloadURL": "https://host:abc/x.csv"}]})
    with pytest.raises(BuildError, match="download the CMS CSV"):
        cms.fetch_latest_csv(tmp_path / "x.csv")


@respx.mock
def test_a_redirect_that_ends_on_plain_http_is_refused(tmp_path: Path) -> None:
    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).respond(302, headers={"location": "http://download.medicaid.gov/data/x.csv"})
    respx.get("http://download.medicaid.gov/data/x.csv").respond(content=b"a,b\n")
    with pytest.raises(BuildError, match="not https"):
        cms.fetch_latest_csv(tmp_path / "x.csv")


@respx.mock
def test_an_injected_client_that_follows_redirects_cannot_bypass_the_https_check(tmp_path: Path) -> None:
    """A client built with follow_redirects=True used to follow an https -> http redirect by itself, before the manual check could see it."""
    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).respond(302, headers={"location": "http://download.medicaid.gov/data/x.csv"})
    plain = respx.get("http://download.medicaid.gov/data/x.csv").respond(content=b"a,b\n")
    with httpx.Client(follow_redirects=True) as client, pytest.raises(BuildError, match="not https"):
        cms.fetch_latest_csv(tmp_path / "x.csv", client)
    assert not plain.called, "the cleartext request must never be sent, whatever the client's own setting"
    assert not (tmp_path / "x.csv").exists()


@respx.mock
def test_an_injected_client_that_follows_redirects_still_works_for_https_hops(tmp_path: Path) -> None:
    respx.get(cms.METASTORE_URL).respond(json=META)
    respx.get(CSV_URL).respond(302, headers={"location": "https://download.medicaid.gov/data/real.csv"})
    respx.get("https://download.medicaid.gov/data/real.csv").respond(content=b"ok")
    with httpx.Client(follow_redirects=True) as client:
        cms.fetch_latest_csv(tmp_path / "x.csv", client)
    assert (tmp_path / "x.csv").read_bytes() == b"ok"
