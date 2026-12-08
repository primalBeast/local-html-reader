"""Hit context: shared query pattern, HTML breaks, PDF pages, and /api/hits."""

from __future__ import annotations

import os
import re
import time
from io import BytesIO
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pypdf import PageObject, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from lhr.extract import (
    MATCH_PREVIEW_CHARS,
    PARAGRAPH_CHARS,
    _SPAN_CACHE_MAX,
    _pdf_text_pdfium,
    _pdf_text_pypdf,
    build_query_pattern,
    cached_query_spans,
    clear_span_cache,
    count_text_matches,
    extract_search_text,
    literal_might_match,
    pdf_hit_places,
    query_spans,
)
from lhr.html_text import html_visible_text
from lhr.text_index import INDEX_VERSION
from tests.test_extract import docx_bytes_with_text


def _lines(raw: str) -> list[str]:
    return [line.strip() for line in html_visible_text(raw).splitlines() if line.strip()]


def test_index_version_bumps_cached_text() -> None:
    assert INDEX_VERSION == 4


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
    assert [line.strip() for line in nested.splitlines() if line.strip()] == ["a"]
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
    # Already-visible text: a second parse would collapse the block break.
    assert [line.strip() for line in text.splitlines() if line.strip()] == ["a", "b"]


def _pdf_streams(streams: list[bytes]) -> bytes:
    writer = PdfWriter()
    for content in streams:
        page = writer.add_blank_page(width=300, height=200)
        stream = DecodedStreamObject()
        stream.set_data(content)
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


def _pdf_pages(tokens: list[str]) -> bytes:
    return _pdf_streams(
        [f"BT /F1 12 Tf 20 80 Td ({token}) Tj ET".encode("ascii") for token in tokens]
    )


def _assert_pdf_pages(text: str) -> None:
    one = text.index("PAGEONETOKEN")
    two = text.index("PAGETWOTOKEN")
    three = text.index("PAGETHREETOKEN")
    assert one < two < three
    assert text.count("\f", 0, one) == 0
    assert text.count("\f", 0, two) == 1
    assert text.count("\f", 0, three) == 2


def test_pdf_hit_places_count_earlier_hits_on_the_same_page() -> None:
    corpus = "aa X bb X cc X\fdd X ee X"
    spans = [(match.start(), match.end()) for match in re.finditer(r"X", corpus)]
    assert pdf_hit_places(corpus, spans) == [(1, 0), (1, 1), (1, 2), (2, 0), (2, 1)]
    assert pdf_hit_places("", []) == []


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
    assert lines.json()["paragraph"] == "alpha TARGET\nstill alpha"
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
        assert hit["page_index"] == 0
        assert set(hit) == {"index", "before", "match", "after", "page", "page_index"}
        paragraph = client.get("/api/hits/0/paragraph", params=params)
        assert paragraph.status_code == 200, paragraph.text
        para = paragraph.json()
        assert para["page"] == page
        assert para["page_index"] == 0
        assert para["paragraph"][para["match_start"] : para["match_end"]] == token
        assert set(para) == {"index", "page", "page_index", "paragraph", "match_start", "match_end"}

    word = client.get(
        "/api/hits",
        params={"root_id": root_id, "rel": "brief.docx", "q": "DOCXUNIQUETOKEN"},
    )
    assert word.status_code == 200, word.text
    hit = word.json()["hits"][0]
    assert hit["match"] == "DOCXUNIQUETOKEN"
    assert "page" not in hit
    assert "page_index" not in hit
    paragraph = client.get(
        "/api/hits/0/paragraph",
        params={"root_id": root_id, "rel": "brief.docx", "q": "DOCXUNIQUETOKEN"},
    )
    assert paragraph.status_code == 200, paragraph.text
    assert "page" not in paragraph.json()
    assert "page_index" not in paragraph.json()
    assert "DOCXUNIQUETOKEN" in paragraph.json()["paragraph"]


def test_pdf_page_index_counts_hits_on_the_same_page(client: TestClient, tmp_path: Path) -> None:
    """Three hits on one PDF page are page_index 0, 1, and 2. The next page starts again at 0."""
    folder = tmp_path / "docs"
    folder.mkdir()
    (folder / "hits.pdf").write_bytes(
        _pdf_streams(
            [
                b"BT /F1 12 Tf 20 150 Td (alpha WORD beta WORD gamma WORD) Tj ET",
                b"BT /F1 12 Tf 20 150 Td (WORD tail) Tj ET",
            ]
        )
    )
    (folder / "note.txt").write_text("WORD in a text file\n", encoding="utf-8")
    root_id = _add_root(client, folder)
    params = {"root_id": root_id, "rel": "hits.pdf", "q": "WORD"}
    body = client.get("/api/hits", params=params)
    assert body.status_code == 200, body.text
    hits = body.json()["hits"]
    assert [(hit["page"], hit["page_index"], hit["match"]) for hit in hits] == [
        (1, 0, "WORD"),
        (1, 1, "WORD"),
        (1, 2, "WORD"),
        (2, 0, "WORD"),
    ]
    for index, page, page_index in ((2, 1, 2), (3, 2, 0)):
        paragraph = client.get(f"/api/hits/{index}/paragraph", params=params)
        assert paragraph.status_code == 200, paragraph.text
        para = paragraph.json()
        assert para["page"] == page
        assert para["page_index"] == page_index
        assert para["paragraph"][para["match_start"] : para["match_end"]] == "WORD"
    text = client.get(
        "/api/hits",
        params={"root_id": root_id, "rel": "note.txt", "q": "WORD"},
    )
    assert text.status_code == 200, text.text
    assert "page" not in text.json()["hits"][0]
    assert "page_index" not in text.json()["hits"][0]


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


def _paragraph(client: TestClient, root_id: str, rel: str, **params) -> dict:
    response = client.get(
        "/api/hits/0/paragraph",
        params={"root_id": root_id, "rel": rel, **params},
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_wrapped_paragraphs_come_back_whole(client: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "docs"
    folder.mkdir()
    (folder / "wrap.html").write_text(
        "<p>the quick\nbrown fox jumps</p><p>other stays out</p>",
        encoding="utf-8",
    )
    (folder / "wrap.md").write_text(
        "the quick\nbrown fox jumps\n\nother stays out\n",
        encoding="utf-8",
    )
    (folder / "wrap.pdf").write_bytes(
        _pdf_streams(
            [
                b"BT /F1 12 Tf 20 140 Td (line one TARGET) Tj 0 -16 Td (line two stays) Tj ET",
                b"BT /F1 12 Tf 20 80 Td (OTHERPAGE) Tj ET",
            ]
        )
    )
    # One long blank-line paragraph falls back to about three lines on each side.
    lines = [f"L{i:02d}-" + ("w" * 190) for i in range(30)]
    lines[15] = "L15-" + ("w" * 80) + " HIT " + ("w" * 105)
    (folder / "wide.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    assert len("\n".join(lines)) > PARAGRAPH_CHARS
    root_id = _add_root(client, folder)

    html = _paragraph(client, root_id, "wrap.html", q="fox")
    assert html["paragraph"].strip() == "the quick brown fox jumps"
    assert "other" not in html["paragraph"]
    assert html["paragraph"][html["match_start"] : html["match_end"]] == "fox"

    markdown = _paragraph(client, root_id, "wrap.md", q="fox")
    assert markdown["paragraph"] == "the quick\nbrown fox jumps"
    assert "other" not in markdown["paragraph"]

    pdf = _paragraph(client, root_id, "wrap.pdf", q="TARGET")
    assert "line one TARGET" in pdf["paragraph"]
    assert "line two stays" in pdf["paragraph"]
    assert "OTHERPAGE" not in pdf["paragraph"]
    assert pdf["page"] == 1

    wide = _paragraph(client, root_id, "wide.txt", q="HIT")
    assert wide["paragraph"] == "\n".join(lines[12:19])
    assert "HIT" in wide["paragraph"]
    assert lines[11] not in wide["paragraph"]
    assert lines[19] not in wide["paragraph"]
    assert len(wide["paragraph"]) <= PARAGRAPH_CHARS


def test_br_blank_line_splits_an_html_paragraph(client: TestClient, tmp_path: Path) -> None:
    together = html_visible_text("<p>keep TARGET<br>this together</p><p>other</p>")
    assert "\n\n" not in together.split("other")[0]
    assert "\u2028" in together
    blank = html_visible_text("<p>before<br><br>TARGET after</p>")
    assert blank == "before\n\nTARGET after\n"
    assert "\n\n" in html_visible_text("a<br/><br/>b")
    # A run of spaces across tags collapses the way a browser would.
    assert html_visible_text("<p>the quick brown\n<em> fox</em></p>").strip() == "the quick brown fox"
    pre = html_visible_text("<pre>a\n  b  c</pre>")
    assert "a\n  b  c" in pre

    folder = tmp_path / "docs"
    folder.mkdir()
    (folder / "soft.html").write_text(
        "<p>keep TARGET<br>this together</p><p>other</p>",
        encoding="utf-8",
    )
    (folder / "blank.html").write_text(
        "<p>before<br><br>TARGET after</p>",
        encoding="utf-8",
    )
    root_id = _add_root(client, folder)

    soft = _paragraph(client, root_id, "soft.html", q="TARGET")
    assert "keep TARGET" in soft["paragraph"]
    assert "this together" in soft["paragraph"]
    assert "other" not in soft["paragraph"]

    split = _paragraph(client, root_id, "blank.html", q="TARGET")
    assert split["paragraph"].strip() == "TARGET after"
    assert "before" not in split["paragraph"]


def test_failed_pdf_page_does_not_shift_later_pages(
    client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    folder = tmp_path / "docs"
    folder.mkdir()
    (folder / "pages.pdf").write_bytes(
        _pdf_pages(["PAGEONETOKEN", "PAGETWOTOKEN", "PAGETHREETOKEN"])
    )
    monkeypatch.setattr("lhr.extract._pdf_text_pdfium", lambda _path: "")
    original = PageObject.extract_text

    def fail_page_two(self: PageObject, *args: object, **kwargs: object) -> str:
        # pypdf numbers pages from 0. Page 2 is the middle page of this file.
        if getattr(self, "page_number", None) == 1:
            raise RuntimeError("page 2 failed")
        return original(self, *args, **kwargs)

    monkeypatch.setattr(PageObject, "extract_text", fail_page_two)
    root_id = _add_root(client, folder)

    third = _hits(client, root_id, "pages.pdf", q="PAGETHREETOKEN")
    assert third.status_code == 200, third.text
    body = third.json()
    assert body["total"] == 1
    assert body["hits"][0]["page"] == 3
    assert body["capped"] is False
    first = _hits(client, root_id, "pages.pdf", q="PAGEONETOKEN")
    assert first.json()["hits"][0]["page"] == 1
    missing = _hits(client, root_id, "pages.pdf", q="PAGETWOTOKEN")
    assert missing.json()["total"] == 0


def test_brown_fox_matches_across_a_source_line_break(
    client: TestClient, tmp_path: Path
) -> None:
    folder = tmp_path / "docs"
    folder.mkdir()
    page = folder / "wrap.html"
    page.write_text("<p>the quick brown\nfox</p>", encoding="utf-8")
    assert literal_might_match(page, "brown fox") is True
    text = extract_search_text(page)
    assert count_text_matches(text, "brown fox") == 1
    root_id = _add_root(client, folder)

    listed = client.get(
        "/api/documents",
        params={"root_id": root_id, "q": "brown fox"},
    )
    assert listed.status_code == 200, listed.text
    badges = [doc.get("match_count", 0) for doc in listed.json()["documents"] if doc["rel"] == "wrap.html"]
    assert badges == [1]

    hits = _hits(client, root_id, "wrap.html", q="brown fox")
    assert hits.status_code == 200, hits.text
    body = hits.json()
    assert body["total"] == 1
    assert body["capped"] is False
    assert body["hits"][0]["match"] == "brown fox"
    assert "quick" in body["hits"][0]["before"]


def test_hit_span_cache_reuses_until_the_file_changes(
    client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import lhr.extract as extract

    clear_span_cache()
    calls = {"n": 0}
    real = extract.query_spans

    def counted(text: str, pat: object, *, regex: bool, whole_word: bool):
        calls["n"] += 1
        return real(text, pat, regex=regex, whole_word=whole_word)

    monkeypatch.setattr(extract, "query_spans", counted)
    folder = tmp_path / "docs"
    folder.mkdir()
    path = folder / "note.txt"
    path.write_text("alpha TARGET beta\n", encoding="utf-8")
    root_id = _add_root(client, folder)
    params = {"q": "TARGET"}

    first = _hits(client, root_id, "note.txt", **params)
    assert first.status_code == 200, first.text
    assert first.json()["total"] == 1
    assert calls["n"] == 1
    paragraph = _paragraph(client, root_id, "note.txt", **params)
    assert paragraph["paragraph"].strip() == "alpha TARGET beta"
    assert calls["n"] == 1

    st = path.stat()
    os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000_000))
    again = _hits(client, root_id, "note.txt", **params)
    assert again.status_code == 200, again.text
    assert again.json()["total"] == 1
    assert calls["n"] == 2

    path.write_text("alpha TARGET beta\nextra line\n", encoding="utf-8")
    os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns))
    grown = _hits(client, root_id, "note.txt", **params)
    assert grown.status_code == 200, grown.text
    assert grown.json()["total"] == 1
    assert calls["n"] == 3


def test_span_cache_forgets_the_oldest_of_thirty_two(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import lhr.extract as extract

    clear_span_cache()
    calls = {"n": 0}
    real = query_spans

    def counted(text: str, pat: object, *, regex: bool, whole_word: bool):
        calls["n"] += 1
        return real(text, pat, regex=regex, whole_word=whole_word)

    monkeypatch.setattr(extract, "query_spans", counted)
    path = tmp_path / "note.txt"
    path.write_text("alpha\n", encoding="utf-8")
    text = path.read_text(encoding="utf-8")
    assert _SPAN_CACHE_MAX == 32

    def search(query: str) -> None:
        pat = build_query_pattern(query, False, False, False)
        assert pat is not None
        cached_query_spans(
            path,
            text,
            pat,
            query,
            use_regex=False,
            match_case=False,
            whole_word=False,
        )

    for index in range(32):
        search(f"q{index}")
    assert calls["n"] == 32
    search("q31")
    assert calls["n"] == 32
    search("fresh")
    assert calls["n"] == 33
    # q1 is still inside the window. q0 was the entry fresh pushed out.
    search("q1")
    assert calls["n"] == 33
    search("q0")
    assert calls["n"] == 34


def test_hits_response_sets_capped_when_the_match_cap_is_hit(
    client: TestClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("lhr.extract._MATCH_CAP", 3)
    monkeypatch.setattr("lhr.documents.MATCH_CAP", 3)
    folder = tmp_path / "docs"
    folder.mkdir()
    (folder / "many.txt").write_text("cat " * 5, encoding="utf-8")
    (folder / "one.txt").write_text("cat once\n", encoding="utf-8")
    root_id = _add_root(client, folder)

    empty = client.get(
        "/api/hits",
        params={"root_id": root_id, "rel": "one.txt", "q": ""},
    )
    assert empty.status_code == 200, empty.text
    assert empty.json() == {"total": 0, "hits": [], "capped": False}

    many = _hits(client, root_id, "many.txt", q="cat")
    assert many.status_code == 200, many.text
    body = many.json()
    assert body["total"] == 3
    assert body["capped"] is True
    assert len(body["hits"]) == 3

    one = _hits(client, root_id, "one.txt", q="cat")
    assert one.json()["total"] == 1
    assert one.json()["capped"] is False

    listed = client.get("/api/documents", params={"root_id": root_id, "q": "cat"})
    assert listed.status_code == 200, listed.text
    by_rel = {doc["rel"]: doc for doc in listed.json()["documents"]}
    assert by_rel["many.txt"]["match_count"] == 3
    assert by_rel["many.txt"]["capped"] is True
    assert by_rel["one.txt"]["match_count"] == 1
    assert by_rel["one.txt"].get("capped") is not True
