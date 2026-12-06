"""The page is findable and shareable: title, description, canonical, Open Graph, Twitter card, robots, structured data and the share image.

Plain parsers, no browser. The FAQ text in the structured data must be the same text people can read on the page (search engines ask for that).
"""

import json
import re
import struct
from html.parser import HTMLParser
from pathlib import Path

PAGE = Path(__file__).resolve().parent.parent / "site" / "rx-reality"
URL = "https://rawweights.com/rx-reality/"


class Head(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.title = ""
        self.meta: dict[str, str] = {}
        self.links: list[dict[str, str | None]] = []
        self.jsonld: list[str] = []
        self.h1 = 0
        self.imgs: list[dict[str, str | None]] = []
        self.text: list[str] = []
        self._in_title = False
        self._in_ld = False
        self._in_script = False
        self.html_lang = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = dict(attrs)
        if tag == "html":
            self.html_lang = a.get("lang") or ""
        elif tag == "title":
            self._in_title = True
        elif tag == "meta" and (a.get("name") or a.get("property")):
            self.meta[(a.get("name") or a.get("property") or "")] = a.get("content") or ""
        elif tag == "link":
            self.links.append(a)
        elif tag == "script":
            self._in_script = True
            self._in_ld = a.get("type") == "application/ld+json"
            if self._in_ld:
                self.jsonld.append("")
        elif tag == "h1":
            self.h1 += 1
        elif tag == "img":
            self.imgs.append(a)

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self._in_title = False
        elif tag == "script":
            self._in_script = False
            self._in_ld = False

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data
        elif self._in_ld:
            self.jsonld[-1] += data
        elif not self._in_script:
            self.text.append(data)


def parsed() -> Head:
    h = Head()
    h.feed((PAGE / "index.html").read_text(encoding="utf-8"))
    return h


def test_title_and_description_fit_a_search_result() -> None:
    h = parsed()
    assert 30 <= len(h.title.strip()) <= 62, h.title
    assert "RxReality" in h.title
    d = h.meta["description"]
    assert 100 <= len(d) <= 160, len(d)
    assert h.html_lang == "en"


def test_the_title_and_description_say_what_the_page_does() -> None:
    h = parsed()
    text = (h.title + " " + h.meta["description"]).lower()
    for word in ("prescription", "pharmac", "insurance", "nadac"):
        assert word in text, word


def test_one_canonical_and_the_same_address_everywhere() -> None:
    h = parsed()
    canon = [link for link in h.links if link.get("rel") == "canonical"]
    assert len(canon) == 1 and canon[0]["href"] == URL
    assert h.meta["og:url"] == URL


def test_the_page_can_be_indexed_and_shows_large_previews() -> None:
    robots = parsed().meta["robots"]
    assert "noindex" not in robots and "nofollow" not in robots
    assert "max-image-preview:large" in robots


def test_open_graph_is_complete() -> None:
    m = parsed().meta
    for key in ("og:type", "og:url", "og:title", "og:description", "og:site_name", "og:locale", "og:image", "og:image:width", "og:image:height", "og:image:alt", "og:image:type"):
        assert m.get(key), key
    assert m["og:type"] == "website" and m["og:site_name"] == "RawWeights"
    assert m["og:title"] == parsed().title.strip()
    assert 60 <= len(m["og:description"]) <= 200
    assert m["og:image"] == "https://rawweights.com/images/rx-reality-og.png", "the site keeps its share images in /images"
    assert (m["og:image:width"], m["og:image:height"]) == ("1200", "630")
    assert len(m["og:image:alt"]) >= 40


def test_twitter_card_is_complete_and_matches_open_graph() -> None:
    m = parsed().meta
    assert m["twitter:card"] == "summary_large_image"
    assert m["twitter:title"] == m["og:title"]
    assert m["twitter:description"] == m["og:description"]
    assert m["twitter:image"] == m["og:image"]
    assert m["twitter:image:alt"] == m["og:image:alt"]


def test_the_share_image_exists_is_1200_by_630_and_is_light_enough() -> None:
    name = parsed().meta["og:image"].rsplit("/", 1)[1]
    assert name == "rx-reality-og.png"
    data = (PAGE.parent.parent / "assets" / "og" / name).read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    width, height = struct.unpack(">II", data[16:24])
    assert (width, height) == (1200, 630)
    assert len(data) < 600_000, "a share image over 600 KB is slow to unfurl"


def test_the_share_image_is_published_to_the_sites_images_folder_not_next_to_the_page() -> None:
    script = (PAGE.parent.parent / "scripts" / "publish-to-site.ps1").read_text(encoding="utf-8")
    assert 'To = "images\\rx-reality-og.png"' in script
    assert "og-image.png" not in script
    assert not (PAGE / "og-image.png").exists(), "the image lives in assets/og and is copied to /images on publish"


def test_structured_data_is_valid_and_describes_the_app_the_faq_and_the_path() -> None:
    h = parsed()
    assert len(h.jsonld) == 1
    data = json.loads(h.jsonld[0])
    assert data["@context"] == "https://schema.org"
    kinds = {n["@type"]: n for n in data["@graph"]}
    assert set(kinds) == {"WebApplication", "FAQPage", "BreadcrumbList"}
    app = kinds["WebApplication"]
    assert app["url"] == URL and app["isAccessibleForFree"] is True and app["offers"]["price"] == "0"
    assert app["image"] == h.meta["og:image"]
    assert app["description"] == h.meta["description"]
    crumbs = kinds["BreadcrumbList"]["itemListElement"]
    assert [c["position"] for c in crumbs] == [1, 2] and crumbs[-1]["item"] == URL


def test_every_faq_answer_in_the_structured_data_is_visible_on_the_page() -> None:
    h = parsed()
    faq = next(n for n in json.loads(h.jsonld[0])["@graph"] if n["@type"] == "FAQPage")
    assert len(faq["mainEntity"]) >= 4
    page = re.sub(r"\s+", " ", " ".join(h.text))
    for item in faq["mainEntity"]:
        assert item["name"] in page, item["name"]
        assert re.sub(r"\s+", " ", item["acceptedAnswer"]["text"]) in page, item["name"]


def test_exactly_one_h1_and_no_image_without_alt_text() -> None:
    h = parsed()
    assert h.h1 == 1
    for img in h.imgs:
        assert (img.get("alt") or "").strip(), img


def test_no_webmcp_meta_tag_is_added_by_hand() -> None:
    """The site's nav script returns early when any webmcp:* meta exists, and then registers none of the tools."""
    assert not [k for k in parsed().meta if k.startswith("webmcp:")]


def test_the_demo_address_is_not_a_second_page_for_search_engines() -> None:
    """?demo and #demo show sample buttons only: the canonical stays the plain address, so they do not compete with it."""
    h = parsed()
    assert [link["href"] for link in h.links if link.get("rel") == "canonical"] == [URL]
