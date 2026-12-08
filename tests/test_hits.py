"""Hit context: shared query pattern, HTML breaks, PDF pages, and /api/hits."""

from __future__ import annotations

import time
from io import BytesIO
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from lhr.extract import (
    MATCH_PREVIEW_CHARS,
    PARAGRAPH_CHARS,
    _pdf_text_pdfium,
    _pdf_text_pypdf,
    count_text_matches,
    extract_search_text,
)
from lhr.html_text import html_visible_text
from lhr.text_index import INDEX_VERSION
from tests.test_extract import docx_bytes_with_text


def _lines(raw: str) -> list[str]:
    return [line.strip() for line in html_visible_text(raw).splitlines() if line.strip()]


def test_index_version_bumps_cached_text() -> None:
    assert INDEX_VERSION == 3


def test_block_tags_and_br_insert_line_breaks() -> None:
    assert _lines("<p>a</p><p>b</p>") == ["a", "b"]
    assert "ab" not in html_visible_text("<p>a</p><p>b</p>")
    assert _lines("<div>a</div><div>b</div>") == ["a", "b"]
    assert _lines("<ul><li>a</li><li>b</li></ul>") == ["a", "b"]
    assert _lines("<h1>a</h1><h2>b</h2><h3>c</h3>") == ["a", "b", "c"]
    assert _lines("<table><tr><td>a</td><th>b</th></tr></table>") == ["a", "b"]
    assert _lines("<blockquote>a</blockquote><pre>b</pre>") == ["a", "b"]
    assert _lines("<section>a</section><article>b</article>") == ["a", "b"]
    assert _lines("a<br>b<br/>c") == ["a", "b", "c"]
    assert _lines("a<hr>b") == ["a", "b"]
    assert _lines(
        "<header>h</header><footer>f</footer><dl><dt>t</dt><dd>d</dd></dl>x<hr>y"
    ) == ["h", "f", "t", "d", "x", "y"]
    # Inline markup still concatenates. Nested blocks do not pile blank lines.
    assert "65C0138E" in html_visible_text("<p>65C<b>0138E</b></p>")
    nested = html_visible_text("<div><section><article><p>a</p></article></section></div>")
    assert "\n\n\n" not in nested
    assert _lines(nested) == ["a"]
    pretty = """
    <div>
      <section>
        <p>a</p>
      </section>
    </div>
    <div>
      <p>b</p>
    </div>
    """
    text = html_visible_text(pretty)
    assert "\n\n\n" not in text
    assert _lines(text) == ["a", "b"]


def _pdf_pages(tokens: list[str]) -> bytes:
    writer = PdfWriter()
    for token in tokens:
        page = writer.add_blank_page(width=300, height=144)
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 12 Tf 20 80 Td ({token}) Tj ET".encode("ascii"))
        font = DictionaryObject()
        font[NameObject("/Type")] = NameObject("/Font")
        font[NameObject("/Subtype")] = NameObject("/Type1")
        font[NameObject("/BaseFont")] = NameObject("/Helvetica")
        font_ref = writer._add_object(font)
        resources = DictionaryObject()
        resources[NameObject("/Font")] = DictionaryObject({NameObject("/F1"): font_ref})
        page[NameObject("/Resources")] = resources
        page[NameObject("/Contents")] = writer._add_object(stream)
    buf = BytesIO()
    writer.write(buf)
    return buf.getvalue()


def _assert_pdf_pages(text: str) -> None:
    one = text.index("PAGEONETOKEN")
    two = text.index("PAGETWOTOKEN")
    three = text.index("PAGETHREETOKEN")
    assert one < two < three
    assert text.count("\f", 0, one) == 0
    assert text.count("\f", 0, two) == 1
    assert text.count("\f", 0, three) == 2


def test_pdf_pages_are_joined_with_form_feed(tmp_path: Path) -> None:
    path = tmp_path / "pages.pdf"
    path.write_bytes(_pdf_pages(["PAGEONETOKEN", "PAGETWOTOKEN", "PAGETHREETOKEN"]))
    extracted = extract_search_text(path)
    _assert_pdf_pages(extracted)
    saw_engine = False
    for extractor in (_pdf_text_pdfium, _pdf_text_pypdf):
        text = extractor(path)
        if not text.strip():
            continue
        saw_engine = True
        _assert_pdf_pages(text)
    assert saw_engine


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setenv("LHR_DATA_DIR", str(data))
    from lhr.config import AppConfig, set_config
    from lhr.settings import ensure_data_layout

    set_config(AppConfig(data_dir=data, host="127.0.0.1", port=8766))
    ensure_data_layout()
    from lhr.app import create_app

    with TestClient(create_app()) as test_client:
        yield test_client


def _add_root(client: TestClient, folder: Path) -> str:
    added = client.post("/api/roots", json={"path": str(folder)})
    assert added.status_code == 200, added.text
    return added.json()["id"]


def _hits(client: TestClient, root_id: str, rel: str, **params):
    response = client.get("/api/hits", params={"root_id": root_id, "rel": rel, **params})
    return response


def test_hit_total_matches_existing_count(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "docs"
    folder.mkdir()
    page = folder / "notes.html"
    page.write_text(
        "<p>Cat cat CAT catalog</p><p>a</p><p>b</p><p>axb</p>"
        "<p>Account 0 4 4 1 4 7 J TFSA</p>",
        encoding="utf-8",
    )
    root_id = _add_root(client, folder)
    text = extract_search_text(page)
    cases = [
        {"q": "cat"},
        {"q": "cat", "match_case": True},
        {"q": "cat", "whole_word": True},
        {"q": "cat", "match_case": True, "whole_word": True},
        {"q": r"c.t", "use_regex": True},
        {"q": r"c.t", "use_regex": True, "match_case": True},
        {"q": r"c.t", "use_regex": True, "whole_word": True},
        {"q": r"a.*b", "use_regex": True},
        {"q": "044147J"},
        {"q": "044147J", "whole_word": True},
        {"q": "044147J", "match_case": True},
    ]
    for flags in cases:
        response = _hits(client, root_id, "notes.html", **flags)
        assert response.status_code == 200, response.text
        total = response.json()["total"]
        counted = count_text_matches(
            text,
            flags["q"],
            regex=bool(flags.get("use_regex")),
            match_case=bool(flags.get("match_case")),
            whole_word=bool(flags.get("whole_word")),
        )
        assert total == counted, flags
        listed = client.get("/api/documents", params={"root_id": root_id, **flags}).json()["documents"]
        badges = [doc.get("match_count", 0) for doc in listed if doc["rel"] == "notes.html"]
        assert badges == ([total] if total else []), flags
    # The glyph-spaced account number is one hit, and "." does not cross the <p> break.
    assert _hits(client, root_id, "notes.html", q="044147J").json()["total"] == 1
    assert _hits(client, root_id, "notes.html", q="044147J").json()["hits"][0]["match"] == "044147J"
    assert _hits(client, root_id, "notes.html", q=r"a.*b", use_regex=True).json()["total"] == 1
    axb = _hits(client, root_id, "notes.html", q="axb").json()["hits"][0]
    assert "page" not in axb


def test_context_sizes_word_boundary_and_match_cap(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "docs"
    folder.mkdir()
    path = folder / "snip.txt"
    path.write_text(
        ("a" * 300) + "HIT" + ("b" * 300) + "\n",
        encoding="utf-8",
    )
    root_id = _add_root(client, folder)
    for name, size in (("short", 50), ("medium", 120), ("long", 250)):
        hit = _hits(client, root_id, "snip.txt", q="HIT", context=name).json()["hits"][0]
        assert hit["before"] == "a" * size
        assert hit["after"] == "b" * size
        assert "page" not in hit
    default = _hits(client, root_id, "snip.txt", q="HIT").json()["hits"][0]
    assert default["before"] == "a" * 120

    words = folder / "words.txt"
    words.write_text(("Z" * 80) + " keep-before HIT keep-after " + ("Y" * 80), encoding="utf-8")
    hit = _hits(client, root_id, "words.txt", q="HIT", context="short").json()["hits"][0]
    assert hit["before"] == " keep-before "
    assert hit["after"] == " keep-after "
    assert "Z" not in hit["before"]
    assert "Y" not in hit["after"]

    long_match = folder / "long.txt"
    long_match.write_text("LEFT " + ("m" * 150) + " RIGHT", encoding="utf-8")
    hit = _hits(client, root_id, "long.txt", q="m" * 150).json()["hits"][0]
    assert len(hit["match"]) == MATCH_PREVIEW_CHARS
    assert hit["match"].endswith("…")
    assert hit["match"] == ("m" * (MATCH_PREVIEW_CHARS - 1)) + "…"
    assert hit["before"] == "LEFT "
    assert hit["after"] == " RIGHT"


def test_limit_is_clamped_at_200_and_offset_pages(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "docs"
    folder.mkdir()
    (folder / "many.txt").write_text("cat " * 230, encoding="utf-8")
    root_id = _add_root(client, folder)
    params = {"root_id": root_id, "rel": "many.txt", "q": "cat", "whole_word": True}

    first = client.get("/api/hits", params=params)
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["total"] == 230
    assert len(body["hits"]) == 50
    assert [hit["index"] for hit in body["hits"]] == list(range(50))

    second = client.get("/api/hits", params={**params, "offset": 200, "limit": 50})
    assert second.status_code == 200
    page = second.json()
    assert page["total"] == 230
    assert [hit["index"] for hit in page["hits"]] == list(range(200, 230))

    capped = client.get("/api/hits", params={**params, "limit": 500})
    assert capped.status_code == 200, capped.text
    assert len(capped.json()["hits"]) == 200
    assert capped.json()["hits"][0]["index"] == 0
    assert capped.json()["hits"][-1]["index"] == 199

    exact = client.get("/api/hits", params={**params, "limit": 200})
    assert len(exact.json()["hits"]) == 200

    past = client.get("/api/hits", params={**params, "offset": 230})
    assert past.json()["total"] == 230
    assert past.json()["hits"] == []

    assert client.get("/api/hits", params={**params, "limit": 0}).status_code == 400
    assert client.get("/api/hits", params={**params, "offset": -1}).status_code == 400
    assert client.get("/api/hits", params={**params, "context": "huge"}).status_code == 400


def test_paragraph_around_hit(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "docs"
    folder.mkdir()
    (folder / "para.txt").write_text(
        "intro stays out\n\nthe TARGET word sits here\n\noutro stays out\n",
        encoding="utf-8",
    )
    (folder / "lines.txt").write_text("alpha TARGET\nstill alpha\n\nbeta\n", encoding="utf-8")
    (folder / "feed.txt").write_text("page one TARGET\fpage two\n", encoding="utf-8")
    (folder / "blocks.html").write_text("<p>alpha TARGET</p><p>beta</p>", encoding="utf-8")
    pad = "w" * 3000
    (folder / "wide.txt").write_text(pad + "HIT" + pad + "\n", encoding="utf-8")
    root_id = _add_root(client, folder)

    response = client.get(
        "/api/hits/0/paragraph",
        params={"root_id": root_id, "rel": "para.txt", "q": "TARGET"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["index"] == 0
    assert "page" not in body
    assert body["paragraph"] == "the TARGET word sits here"
    assert body["paragraph"][body["match_start"] : body["match_end"]] == "TARGET"
    assert "intro" not in body["paragraph"]
    assert "outro" not in body["paragraph"]

    lines = client.get(
        "/api/hits/0/paragraph",
        params={"root_id": root_id, "rel": "lines.txt", "q": "TARGET"},
    )
    assert lines.status_code == 200, lines.text
    assert lines.json()["paragraph"] == "alpha TARGET"
    feed = client.get(
        "/api/hits/0/paragraph",
        params={"root_id": root_id, "rel": "feed.txt", "q": "TARGET"},
    )
    assert feed.json()["paragraph"] == "page one TARGET"
    assert "page" not in feed.json()
    blocks = client.get(
        "/api/hits/0/paragraph",
        params={"root_id": root_id, "rel": "blocks.html", "q": "TARGET"},
    )
    assert blocks.status_code == 200, blocks.text
    assert blocks.json()["paragraph"].strip() == "alpha TARGET"
    assert "beta" not in blocks.json()["paragraph"]

    missing = client.get(
        "/api/hits/1/paragraph",
        params={"root_id": root_id, "rel": "para.txt", "q": "TARGET"},
    )
    assert missing.status_code == 404
    negative = client.get(
        "/api/hits/-1/paragraph",
        params={"root_id": root_id, "rel": "para.txt", "q": "TARGET"},
    )
    assert negative.status_code == 404

    wide = client.get(
        "/api/hits/0/paragraph",
        params={"root_id": root_id, "rel": "wide.txt", "q": "HIT"},
    )
    assert wide.status_code == 200, wide.text
    paragraph = wide.json()
    assert len(paragraph["paragraph"]) <= PARAGRAPH_CHARS
    assert len(paragraph["paragraph"]) == PARAGRAPH_CHARS
    start, end = paragraph["match_start"], paragraph["match_end"]
    assert paragraph["paragraph"][start:end] == "HIT"


def test_pdf_hit_pages_and_other_formats_omit_page(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "docs"
    folder.mkdir()
    (folder / "pages.pdf").write_bytes(
        _pdf_pages(["PAGEONETOKEN", "PAGETWOTOKEN", "PAGETHREETOKEN"])
    )
    (folder / "brief.docx").write_bytes(docx_bytes_with_text("DOCXUNIQUETOKEN in Word"))
    root_id = _add_root(client, folder)

    for token, page in (("PAGEONETOKEN", 1), ("PAGETWOTOKEN", 2), ("PAGETHREETOKEN", 3)):
        params = {"root_id": root_id, "rel": "pages.pdf", "q": token}
        body = client.get("/api/hits", params=params)
        assert body.status_code == 200, body.text
        payload = body.json()
        assert payload["total"] == 1
        hit = payload["hits"][0]
        assert hit["page"] == page
        assert hit["match"] == token
        assert set(hit) == {"index", "before", "match", "after", "page"}
        paragraph = client.get("/api/hits/0/paragraph", params=params)
        assert paragraph.status_code == 200, paragraph.text
        para = paragraph.json()
        assert para["page"] == page
        assert para["paragraph"][para["match_start"] : para["match_end"]] == token
        assert set(para) == {"index", "page", "paragraph", "match_start", "match_end"}

    word = client.get(
        "/api/hits",
        params={"root_id": root_id, "rel": "brief.docx", "q": "DOCXUNIQUETOKEN"},
    )
    assert word.status_code == 200, word.text
    hit = word.json()["hits"][0]
    assert hit["match"] == "DOCXUNIQUETOKEN"
    assert "page" not in hit
    paragraph = client.get(
        "/api/hits/0/paragraph",
        params={"root_id": root_id, "rel": "brief.docx", "q": "DOCXUNIQUETOKEN"},
    )
    assert paragraph.status_code == 200, paragraph.text
    assert "page" not in paragraph.json()
    assert "DOCXUNIQUETOKEN" in paragraph.json()["paragraph"]


def test_bad_regex_and_sandbox(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "docs"
    folder.mkdir()
    (folder / "note.txt").write_text("plain (text)\n", encoding="utf-8")
    secret = tmp_path / "secret.html"
    secret.write_text("SECRETTOKEN", encoding="utf-8")
    root_id = _add_root(client, folder)
    params = {"root_id": root_id, "rel": "note.txt", "q": "[", "use_regex": True}
    assert client.get("/api/hits", params=params).status_code == 400
    assert client.get("/api/hits/0/paragraph", params=params).status_code == 400
    literal = client.get(
        "/api/hits",
        params={"root_id": root_id, "rel": "note.txt", "q": "("},
    )
    assert literal.status_code == 200
    assert literal.json()["total"] == 1

    denied = client.get(
        "/api/hits",
        params={"root_id": root_id, "rel": "../secret.html", "q": "SECRETTOKEN"},
    )
    assert denied.status_code == 400
    assert "SECRETTOKEN" not in denied.text
    missing = client.get(
        "/api/hits",
        params={"root_id": "no-such-root", "rel": "note.txt", "q": "plain"},
    )
    assert missing.status_code == 404
    absent = client.get(
        "/api/hits",
        params={"root_id": root_id, "rel": "missing.txt", "q": "plain"},
    )
    assert absent.status_code == 404


def test_hits_use_cached_text(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "docs"
    folder.mkdir()
    (folder / "note.txt").write_text("FILETOKEN is on disk\n", encoding="utf-8")
    root_id = _add_root(client, folder)
    params = {"root_id": root_id, "rel": "note.txt", "q": "FILETOKEN"}
    first = client.get("/api/hits", params=params)
    assert first.status_code == 200, first.text
    assert first.json()["total"] == 1

    text_file = None
    cache_dir = tmp_path / "data" / "text-index"
    for _ in range(50):
        found = [
            path
            for path in cache_dir.glob("*.txt")
            if "FILETOKEN" in path.read_text(encoding="utf-8")
        ]
        if found:
            text_file = found[0]
            break
        time.sleep(0.05)
    assert text_file is not None
    text_file.write_text("CACHEONLYHIT from the index\n", encoding="utf-8")

    cached = client.get("/api/hits", params={**params, "q": "CACHEONLYHIT"})
    assert cached.status_code == 200, cached.text
    assert cached.json()["total"] == 1
    assert cached.json()["hits"][0]["match"] == "CACHEONLYHIT"
    assert client.get("/api/hits", params=params).json()["total"] == 0
