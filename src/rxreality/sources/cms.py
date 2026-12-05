"""CMS NADAC download: the metastore names the newest CSV, then the CSV is streamed to a local file.

The dataset id is fixed; the dated CSV URL is never hard-coded, it is read from `distribution[0].downloadURL`.
"""

from pathlib import Path
from typing import Any

import httpx

from rxreality.errors import BuildError

DATASET_ID = "fbb83258-11c7-47f5-8b18-5f8e79f7e704"
METASTORE_URL = f"https://data.medicaid.gov/api/1/metastore/schemas/dataset/items/{DATASET_ID}"
MAX_DOWNLOAD_BYTES = 1_000_000_000  # the 2026 file is ~125 MB (a whole year of weeks); this only stops a runaway response
TIMEOUT = httpx.Timeout(30.0, read=120.0)


def csv_url_from_metastore(meta: Any) -> str:
    """The `distribution[0].downloadURL` of the metastore item, or a BuildError when it is missing or not https."""
    try:
        url = meta["distribution"][0]["downloadURL"]
    except (KeyError, IndexError, TypeError):
        raise BuildError("the CMS metastore answer has no distribution[0].downloadURL") from None
    if not isinstance(url, str) or not url.startswith("https://"):
        raise BuildError(f"the CMS download URL is not an https link: {url!r}")
    return url


def fetch_latest_csv(dest: Path, client: httpx.Client | None = None) -> None:
    """Download the newest NADAC CSV to `dest`. Any HTTP, network or size problem is a BuildError."""
    own = client is None
    http = client or httpx.Client(timeout=TIMEOUT, follow_redirects=True)
    try:
        try:
            r = http.get(METASTORE_URL)
            r.raise_for_status()
            url = csv_url_from_metastore(r.json())
        except httpx.HTTPError as e:
            raise BuildError(f"could not read the CMS metastore: {e}") from e
        except ValueError:
            raise BuildError("the CMS metastore answer is not JSON") from None
        try:
            with http.stream("GET", url) as resp:
                resp.raise_for_status()
                if resp.url.scheme != "https":  # a redirect may not downgrade the download
                    raise BuildError(f"the CMS CSV ended up at a link that is not https: {resp.url}")
                size = 0
                with dest.open("wb") as f:
                    for chunk in resp.iter_bytes():
                        size += len(chunk)
                        if size > MAX_DOWNLOAD_BYTES:
                            raise BuildError(f"the CMS CSV is larger than {MAX_DOWNLOAD_BYTES} bytes; refusing it")
                        f.write(chunk)
        except (httpx.HTTPError, httpx.InvalidURL) as e:
            raise BuildError(f"could not download the CMS CSV: {e}") from e
        except OSError as e:
            raise BuildError(f"could not save the CMS CSV: {e}") from e
    finally:
        if own:
            http.close()
