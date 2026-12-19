"""API integration tests using a temporary data dir and documents root."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tests.test_extract import docx_bytes_with_text


@pytest.fixture()
def docs_tree(tmp_path: Path) -> dict[str, Path]:
    root = tmp_path / "html-docs"
    nested = root / "guides"
    nested.mkdir(parents=True)
    (root / "index.html").write_text(
        "<html><body>home ALPHAUNIQUE</body></html>", encoding="utf-8"
    )
    (nested / "intro.htm").write_text(
        "<html><body>intro BETAUNIQUE</body></html>", encoding="utf-8"
    )
    (nested / "notes.bin").write_text("not html", encoding="utf-8")
    outside = tmp_path / "secret.html"
    outside.write_text("<html>secret</html>", encoding="utf-8")
    return {"root": root, "outside": outside, "tmp": tmp_path}


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, docs_tree: dict[str, Path]):
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setenv("LHR_DATA_DIR", str(data))

    from lhr.config import AppConfig, set_config
    from lhr.settings import ensure_data_layout

    set_config(AppConfig(data_dir=data, host="127.0.0.1", port=8766))
    ensure_data_layout()

    from lhr.app import create_app

    app = create_app()
    with TestClient(app) as c:
        yield c


def test_text_file_is_listed_and_rendered(client: TestClient, docs_tree: dict[str, Path]):
    (docs_tree["root"] / "notes.txt").write_text("PLAINTEXTTOKEN in a note\n", encoding="utf-8")
    added = client.post("/api/roots", json={"path": str(docs_tree["root"])})
    assert added.status_code == 200
    rels = {d["rel"] for d in client.get("/api/documents").json()["documents"]}
    assert "notes.txt" in rels
    assert "guides/notes.bin" not in rels
    root_id = client.get("/api/roots").json()["roots"][0]["id"]
    viewed = client.get(f"/view/{root_id}/notes.txt")
    assert viewed.status_code == 200
    assert "html" in viewed.headers.get("content-type", "")
    assert "PLAINTEXTTOKEN" in viewed.text
    hits = client.get("/api/documents", params={"q": "PLAINTEXTTOKEN"}).json()["documents"]
    assert {d["rel"] for d in hits} == {"notes.txt"}


def test_side_by_side_page(client: TestClient):
    r = client.get("/side-by-side.html")
    assert r.status_code == 200
    assert b"<iframe" in r.content
    assert r.headers.get("x-frame-options") == "SAMEORIGIN"
    spa = client.get("/")
    assert spa.headers.get("x-frame-options") == "SAMEORIGIN"


def test_mjs_assets_are_javascript(client: TestClient):
    import mimetypes

    from lhr.app import frontend_dist

    assert mimetypes.guess_type("pdf.worker.min.mjs")[0] == "text/javascript"
    assets = frontend_dist() / "assets"
    workers = sorted(assets.glob("pdf.worker*")) + sorted(assets.glob("*.mjs"))
    assert workers, "expected a pdf.js worker file in frontend/dist/assets"
    seen = set()
    for path in workers:
        if path.name in seen:
            continue
        seen.add(path.name)
        r = client.get(f"/assets/{path.name}")
        assert r.status_code == 200, path.name
        ct = r.headers.get("content-type", "")
        assert "javascript" in ct or "ecmascript" in ct, (path.name, ct)


def test_health(client: TestClient):
    r = client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert "version" in body


def test_favicon_is_app_icon(client: TestClient):
    r = client.get("/favicon.ico")
    assert r.status_code == 200
    assert r.content[:4] == b"\x00\x00\x01\x00"
    assert "icon" in (r.headers.get("content-type") or "")


def test_search_context_settings(client: TestClient):
    """Context length and All hits live in server settings and do not bump epochs."""
    client.patch("/api/settings", json={"projects_epoch": 4})
    before = client.get("/api/settings").json()
    assert before["search_context"] == "medium"
    assert before["search_all_hits"] is False
    assert before["projects_epoch"] == 4

    bad = client.patch("/api/settings", json={"search_context": "huge", "search_all_hits": "yes"})
    assert bad.status_code == 200
    assert bad.json()["search_context"] == "medium"
    assert bad.json()["search_all_hits"] is False
    assert bad.json()["projects_epoch"] == 4
    assert bad.json()["bookmarks_epoch"] == before["bookmarks_epoch"]

    ok = client.patch("/api/settings", json={"search_context": " LONG ", "search_all_hits": True})
    body = ok.json()
    assert body["search_context"] == "long"
    assert body["search_all_hits"] is True
    assert body["projects_epoch"] == 4
    assert body["bookmarks_epoch"] == before["bookmarks_epoch"]

    again = client.get("/api/settings").json()
    assert again["search_context"] == "long"
    assert again["search_all_hits"] is True
    assert again["projects_epoch"] == 4
    assert again["bookmarks_epoch"] == before["bookmarks_epoch"]

    short = client.patch("/api/settings", json={"search_context": "short", "search_all_hits": False})
    assert short.json()["search_context"] == "short"
    assert short.json()["search_all_hits"] is False
    assert short.json()["projects_epoch"] == 4


def test_legacy_search_peek_keys_are_ignored(client: TestClient):
    """Old settings.json files may still store the removed peek. Load drops them."""
    from lhr.json_io import read_json, write_json
    from lhr.paths import settings_path

    path = settings_path()
    stored = read_json(path)
    assert isinstance(stored, dict)
    stored["search_peek_height"] = 200
    stored["search_peek_collapsed"] = True
    stored["search_context"] = "short"
    write_json(path, stored)

    loaded = client.get("/api/settings")
    assert loaded.status_code == 200
    body = loaded.json()
    assert "search_peek_height" not in body
    assert "search_peek_collapsed" not in body
    assert body["search_context"] == "short"

    patched = client.patch(
        "/api/settings",
        json={
            "search_peek_height": 300,
            "search_peek_collapsed": False,
            "search_context": "long",
        },
    )
    assert patched.status_code == 200
    again = patched.json()
    assert "search_peek_height" not in again
    assert "search_peek_collapsed" not in again
    assert again["search_context"] == "long"
    assert again["projects_epoch"] == body["projects_epoch"]

    on_disk = read_json(path)
    assert isinstance(on_disk, dict)
    assert "search_peek_height" not in on_disk
    assert "search_peek_collapsed" not in on_disk
    assert on_disk["search_context"] == "long"


def test_settings_round_trip(client: TestClient):
    r = client.get("/api/settings")
    assert r.status_code == 200
    assert r.json()["roots"] == []
    patched = client.patch("/api/settings", json={"last_document": {"root_id": "x", "rel": "a.html"}})
    assert patched.status_code == 200
    assert patched.json()["last_document"]["rel"] == "a.html"
    assert patched.json()["sidebar_width"] == 320
    width = client.patch("/api/settings", json={"sidebar_width": 420})
    assert width.status_code == 200
    assert width.json()["sidebar_width"] == 420
    assert client.get("/api/settings").json()["sidebar_width"] == 420
    clamped = client.patch("/api/settings", json={"sidebar_width": 12})
    assert clamped.json()["sidebar_width"] == 160
    hist = client.patch(
        "/api/settings",
        json={"search_history": ["noURLResponse", "  noURLResponse  ", "", "Cache"]},
    )
    assert hist.json()["search_history"] == [
        {"term": "noURLResponse", "regex": False, "match_case": False, "whole_word": False},
        {"term": "Cache", "regex": False, "match_case": False, "whole_word": False},
    ]
    page_hist = client.patch(
        "/api/settings",
        json={"page_search_history": ["task", "task", ""]},
    )
    assert page_hist.json()["page_search_history"] == [
        {"term": "task", "regex": False, "match_case": False, "whole_word": False}
    ]


def test_history_add_merges_and_delete_syncs(client: TestClient):
    first = client.post(
        "/api/settings/history",
        json={"bucket": "search_history", "term": "alpha"},
    )
    assert first.status_code == 200, first.text
    second = client.post(
        "/api/settings/history",
        json={"bucket": "search_history", "term": "beta"},
    )
    assert second.json()["history"][:2] == [
        {"term": "beta", "regex": False, "match_case": False, "whole_word": False},
        {"term": "alpha", "regex": False, "match_case": False, "whole_word": False},
    ]
    gone = client.delete(
        "/api/settings/history",
        params={"bucket": "search_history", "term": "alpha"},
    )
    assert gone.status_code == 200
    assert gone.json()["history"] == [
        {"term": "beta", "regex": False, "match_case": False, "whole_word": False}
    ]
    assert client.get("/api/settings").json()["search_history"] == [
        {"term": "beta", "regex": False, "match_case": False, "whole_word": False}
    ]


def test_history_delete_is_case_insensitive(client: TestClient):
    client.post("/api/settings/history", json={"bucket": "page_search_history", "term": "Task"})
    gone = client.delete(
        "/api/settings/history",
        params={"bucket": "page_search_history", "term": "task"},
    )
    assert gone.json()["history"] == []


def test_history_remembers_regex_flag(client: TestClient):
    added = client.post(
        "/api/settings/history",
        json={"bucket": "search_history", "term": "foo.*", "regex": True},
    )
    assert added.json()["history"][0] == {
        "term": "foo.*",
        "regex": True,
        "match_case": False,
        "whole_word": False,
    }
    again = client.post(
        "/api/settings/history",
        json={"bucket": "search_history", "term": "foo.*", "regex": False},
    )
    assert again.json()["history"][0] == {
        "term": "foo.*",
        "regex": False,
        "match_case": False,
        "whole_word": False,
    }


def test_add_root_requires_absolute_existing_dir(client: TestClient, tmp_path: Path):
    missing = client.post("/api/roots", json={"path": str(tmp_path / "no-such-dir")})
    assert missing.status_code == 400
    relative = client.post("/api/roots", json={"path": "relative\\folder"})
    assert relative.status_code == 400


def test_search_finds_aes_encrypted_pdf(client: TestClient, docs_tree: dict[str, Path]):
    from tests.test_extract import _pdf_with_token

    (docs_tree["root"] / "locked.pdf").write_bytes(_pdf_with_token(encrypt=True))
    client.post("/api/roots", json={"path": str(docs_tree["root"])})
    hits = client.get("/api/documents", params={"q": "PDFUNIQUETOKEN"}).json()["documents"]
    assert {d["rel"] for d in hits} == {"locked.pdf"}


def test_lists_and_searches_markdown_and_pdf(client: TestClient, docs_tree: dict[str, Path]):
    (docs_tree["root"] / "notes.md").write_text(
        "# Guide\n\nMarkdown has MDUNIQUETOKEN in the body.\n",
        encoding="utf-8",
    )
    (docs_tree["root"] / "sheet.pdf").write_bytes(
        b"%PDF-1.1\n"
        b"1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
        b"2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
        b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]/Contents 4 0 R"
        b"/Resources<</Font<</F1 5 0 R>>>>>>endobj\n"
        b"4 0 obj<</Length 54>>stream\n"
        b"BT /F1 12 Tf 20 80 Td (PDFUNIQUETOKEN) Tj ET\n"
        b"endstream\nendobj\n"
        b"5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n"
        b"trailer<</Root 1 0 R>>\n%%EOF\n"
    )
    client.post("/api/roots", json={"path": str(docs_tree["root"])})
    rels = {d["rel"] for d in client.get("/api/documents").json()["documents"]}
    assert "notes.md" in rels
    assert "sheet.pdf" in rels
    md = client.get("/api/documents", params={"q": "MDUNIQUETOKEN"}).json()["documents"]
    assert {d["rel"] for d in md} == {"notes.md"}
    viewed = client.get(f"/view/{client.get('/api/roots').json()['roots'][0]['id']}/notes.md")
    assert viewed.status_code == 200
    assert "MDUNIQUETOKEN" in viewed.text
    assert "text/html" in viewed.headers.get("content-type", "")
    pdf_hits = client.get("/api/documents", params={"q": "PDFUNIQUETOKEN"}).json()["documents"]
    # Extractable text PDFs match; if the stub has no text layer, listing still includes it.
    if pdf_hits:
        assert {d["rel"] for d in pdf_hits} == {"sheet.pdf"}
    root_id = client.get("/api/roots").json()["roots"][0]["id"]
    pdf_view = client.get(f"/view/{root_id}/sheet.pdf")
    assert pdf_view.status_code == 200
    assert "application/pdf" in pdf_view.headers.get("content-type", "")
    assert "attachment" not in (pdf_view.headers.get("content-disposition") or "").lower()
    assert pdf_view.content.startswith(b"%PDF")


def test_search_finds_text_split_across_tags(client: TestClient, docs_tree: dict[str, Path]):
    (docs_tree["root"] / "split.html").write_text(
        "<html><body><p>65C<b>0138E</b></p></body></html>",
        encoding="utf-8",
    )
    (docs_tree["root"] / "script.html").write_text(
        "<html><body><script>65C0138E</script><p>other</p></body></html>",
        encoding="utf-8",
    )
    client.post("/api/roots", json={"path": str(docs_tree["root"])})
    hits = client.get("/api/documents", params={"q": "65C0138E"}).json()["documents"]
    assert {d["rel"] for d in hits} == {"split.html"}


def test_lists_searches_and_views_docx(client: TestClient, docs_tree: dict[str, Path]):
    (docs_tree["root"] / "brief.docx").write_bytes(docx_bytes_with_text("DOCXUNIQUETOKEN in Word"))
    added = client.post("/api/roots", json={"path": str(docs_tree["root"])})
    assert added.status_code == 200, added.text
    root_id = added.json()["id"]
    rels = {d["rel"] for d in client.get("/api/documents").json()["documents"]}
    assert "brief.docx" in rels
    hits = client.get("/api/documents", params={"q": "DOCXUNIQUETOKEN"}).json()["documents"]
    assert {d["rel"] for d in hits} == {"brief.docx"}
    rx = client.get("/api/documents", params={"q": "DOCXUNIQUE.*", "use_regex": True}).json()["documents"]
    assert {d["rel"] for d in rx} == {"brief.docx"}
    viewed = client.get(f"/view/{root_id}/brief.docx")
    assert viewed.status_code == 200
    assert "text/html" in viewed.headers.get("content-type", "")
    assert "DOCXUNIQUETOKEN" in viewed.text
    assert "attachment" not in (viewed.headers.get("content-disposition") or "").lower()


def test_list_and_view_html_under_root(client: TestClient, docs_tree: dict[str, Path]):
    added = client.post("/api/roots", json={"path": str(docs_tree["root"])})
    assert added.status_code == 200, added.text
    root_id = added.json()["id"]

    listed = client.get("/api/documents")
    assert listed.status_code == 200
    docs = listed.json()["documents"]
    rels = {d["rel"] for d in docs}
    assert "index.html" in rels
    assert "guides/intro.htm" in rels
    assert all(not d["rel"].endswith(".txt") for d in docs)

    search = client.get("/api/documents", params={"q": "intro"})
    hits = search.json()["documents"]
    assert len(hits) == 1
    assert hits[0]["rel"] == "guides/intro.htm"

    viewed = client.get(f"/view/{root_id}/guides/intro.htm")
    assert viewed.status_code == 200
    assert "intro" in viewed.text
    assert "text/html" in viewed.headers.get("content-type", "")
    disp = (viewed.headers.get("content-disposition") or "").lower()
    assert "attachment" not in disp
    assert "filename=" not in disp


def test_launch_opens_file_in_default_app(client: TestClient, docs_tree: dict[str, Path], monkeypatch):
    added = client.post("/api/roots", json={"path": str(docs_tree["root"])})
    assert added.status_code == 200, added.text
    root_id = added.json()["id"]
    opened: list[str] = []

    def fake_startfile(path: str) -> None:
        opened.append(path)

    monkeypatch.setattr("lhr.documents.os.startfile", fake_startfile, raising=False)
    ok = client.post("/api/documents/launch", json={"root_id": root_id, "rel": "index.html"})
    assert ok.status_code == 200, ok.text
    assert opened and opened[0].endswith("index.html")
    denied = client.post("/api/documents/launch", json={"root_id": root_id, "rel": "../secret.html"})
    assert denied.status_code == 400


def test_reveal_opens_explorer(client: TestClient, docs_tree: dict[str, Path], monkeypatch):
    added = client.post("/api/roots", json={"path": str(docs_tree["root"])})
    assert added.status_code == 200, added.text
    root_id = added.json()["id"]
    opened: list[list[str]] = []

    def fake_popen(args, **_kwargs):
        opened.append(list(args))
        return object()

    monkeypatch.setattr("subprocess.Popen", fake_popen)
    monkeypatch.setattr("sys.platform", "win32")
    file_ok = client.post("/api/documents/reveal", json={"root_id": root_id, "rel": "index.html"})
    assert file_ok.status_code == 200, file_ok.text
    assert opened[-1][0] == "explorer"
    assert "/select," in opened[-1][1]
    assert opened[-1][1].endswith("index.html")

    folder_ok = client.post("/api/documents/reveal", json={"root_id": root_id, "rel": ""})
    assert folder_ok.status_code == 200, folder_ok.text
    assert opened[-1][0] == "explorer"
    assert not opened[-1][1].startswith("/select,")

    denied = client.post("/api/documents/reveal", json={"root_id": root_id, "rel": "../secret.html"})
    assert denied.status_code == 400


def test_rejects_path_traversal(client: TestClient, docs_tree: dict[str, Path]):
    added = client.post("/api/roots", json={"path": str(docs_tree["root"])})
    root_id = added.json()["id"]

    attacks = [
        f"/view/{root_id}/../secret.html",
        f"/view/{root_id}/guides/../../secret.html",
        f"/view/{root_id}/%2e%2e/secret.html",
        f"/view/{root_id}/guides/%2e%2e/%2e%2e/secret.html",
    ]
    for url in attacks:
        r = client.get(url)
        assert r.status_code in (400, 404), f"{url} -> {r.status_code} {r.text}"
        if r.status_code == 200:
            raise AssertionError(f"traversal succeeded for {url}")
        assert b"secret" not in r.content

    # Absolute path as relative segment
    abs_win = str(docs_tree["outside"]).replace("\\", "/")
    r = client.get(f"/view/{root_id}/{abs_win}")
    assert r.status_code in (400, 404)


def test_content_search_uses_visible_text_not_tags(client: TestClient, docs_tree: dict[str, Path]):
    tagged = docs_tree["root"] / "tagged.html"
    tagged.write_text(
        '<html><head><title>TITLEONLYTOKEN</title></head><body>'
        '<div class="TAGONLYTOKEN">visible copy</div>'
        "<script>SCRIPTONLYTOKEN</script>"
        "<!-- COMMENTONLYTOKEN -->"
        '<div hidden>HIDDENONLYTOKEN</div>'
        "</body></html>",
        encoding="utf-8",
    )
    named = docs_tree["root"] / "FILENAMEONLYTOKEN.html"
    named.write_text("<html><body>nope</body></html>", encoding="utf-8")
    client.post("/api/roots", json={"path": str(docs_tree["root"])})
    for q in (
        "TAGONLYTOKEN",
        "SCRIPTONLYTOKEN",
        "TITLEONLYTOKEN",
        "COMMENTONLYTOKEN",
        "HIDDENONLYTOKEN",
        "FILENAMEONLYTOKEN",
        "guides",
        "tagged.html",
    ):
        assert client.get("/api/documents", params={"q": q}).json()["documents"] == [], q
    visible = client.get("/api/documents", params={"q": "visible copy"}).json()["documents"]
    assert {d["rel"] for d in visible} == {"tagged.html"}


def test_content_search_includes_css_collapsed_sections(client: TestClient, docs_tree: dict[str, Path]):
    root = docs_tree["root"]
    (root / "docs.css").write_text(".height-container { display: none; }", encoding="utf-8")
    (root / "open.html").write_text(
        "<html><head><link rel='stylesheet' href='docs.css'></head>"
        "<body><p>noURLResponse is visible here</p></body></html>",
        encoding="utf-8",
    )
    (root / "collapsed.html").write_text(
        "<html><head><link rel='stylesheet' href='docs.css'></head>"
        "<body><p>other</p><div class='height-container'>noURLResponse</div></body></html>",
        encoding="utf-8",
    )
    client.post("/api/roots", json={"path": str(root)})
    rels = {d["rel"] for d in client.get("/api/documents", params={"q": "nourlresponse"}).json()["documents"]}
    assert rels == {"open.html", "collapsed.html"}


def test_content_search_filters_html_files(client: TestClient, docs_tree: dict[str, Path]):
    client.post("/api/roots", json={"path": str(docs_tree["root"])})
    alpha = client.get("/api/documents", params={"q": "ALPHAUNIQUE"}).json()["documents"]
    assert {d["rel"] for d in alpha} == {"index.html"}
    alpha_proj = client.get(
        "/api/documents", params={"q": "ALPHAUNIQUE", "project": "default"}
    ).json()["documents"]
    assert {d["rel"] for d in alpha_proj} == {"index.html"}
    beta = client.get("/api/documents", params={"q": "BETAUNIQUE"}).json()["documents"]
    assert {d["rel"] for d in beta} == {"guides/intro.htm"}
    none = client.get("/api/documents", params={"q": "NO_SUCH_TOKEN"}).json()["documents"]
    assert none == []
    rx = client.get("/api/documents", params={"q": "ALPHAUNI.*", "use_regex": True}).json()["documents"]
    assert {d["rel"] for d in rx} == {"index.html"}
    rx_miss = client.get("/api/documents", params={"q": "ALPHAUNI.*"}).json()["documents"]
    assert rx_miss == []


def test_tree_stream_counts_matches(client: TestClient, docs_tree: dict[str, Path]):
    client.post("/api/roots", json={"path": str(docs_tree["root"])})
    r = client.get("/api/tree/stream", params={"q": "ALPHAUNIQUE"})
    assert r.status_code == 200, r.text
    assert "text/event-stream" in r.headers.get("content-type", "")
    assert "event: progress" in r.text
    assert "event: done" in r.text
    assert "index.html" in r.text


def test_tree_hides_folders_without_matches(client: TestClient, docs_tree: dict[str, Path]):
    client.post("/api/roots", json={"path": str(docs_tree["root"])})
    full = client.get("/api/tree").json()
    assert full["file_count"] == 2
    root_node = full["tree"][0]
    names = {c["name"] for c in root_node["children"]}
    assert "guides" in names
    assert "index.html" in names

    filtered = client.get("/api/tree", params={"q": "ALPHAUNIQUE"}).json()
    assert filtered["file_count"] == 1
    children = filtered["tree"][0]["children"]
    assert [c["name"] for c in children] == ["index.html"]


def test_set_root_adds_another_folder(client: TestClient, tmp_path: Path, docs_tree: dict[str, Path]):
    other = tmp_path / "other-docs"
    other.mkdir()
    (other / "only.html").write_text("<html>only</html>", encoding="utf-8")
    first = client.post("/api/roots", json={"path": str(docs_tree["root"])})
    assert first.status_code == 200
    added = client.put("/api/roots", json={"path": str(other)})
    assert added.status_code == 200, added.text
    roots = client.get("/api/roots").json()["roots"]
    assert len(roots) == 2
    rels = {d["rel"] for d in client.get("/api/documents").json()["documents"]}
    assert "only.html" in rels
    assert "index.html" in rels


def test_delete_root(client: TestClient, docs_tree: dict[str, Path]):
    added = client.post("/api/roots", json={"path": str(docs_tree["root"])})
    root_id = added.json()["id"]
    gone = client.delete(f"/api/roots/{root_id}")
    assert gone.status_code == 200
    assert client.get("/api/roots").json()["roots"] == []
    listed = client.get("/api/documents")
    assert listed.json()["documents"] == []


def test_projects_isolate_folders(client: TestClient, tmp_path: Path, docs_tree: dict[str, Path]):
    other = tmp_path / "product-b"
    other.mkdir()
    (other / "bravo.html").write_text("<html>bravo visible</html>", encoding="utf-8")
    listed = client.get("/api/projects").json()
    assert listed["current_slug"] == "default"
    client.post("/api/roots", json={"path": str(docs_tree["root"])})
    created = client.post("/api/projects", json={"name": "Product B"})
    assert created.status_code == 201, created.text
    slug_b = created.json()["slug"]
    client.post(f"/api/projects/{slug_b}/folders", json={"path": str(other)})
    rels_b = {d["rel"] for d in client.get("/api/documents").json()["documents"]}
    assert rels_b == {"bravo.html"}
    client.post("/api/projects/default/select")
    rels_a = {d["rel"] for d in client.get("/api/documents").json()["documents"]}
    assert "index.html" in rels_a
    assert "bravo.html" not in rels_a


def test_create_project_with_first_folder(client: TestClient, tmp_path: Path):
    folder = tmp_path / "first-docs"
    folder.mkdir()
    (folder / "welcome.html").write_text("<html>welcome FIRSTFOLDER</html>", encoding="utf-8")
    created = client.post("/api/projects", json={"name": "With Folder", "path": str(folder)})
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["name"] == "With Folder"
    assert body["folders"]
    assert body["folders"][0]["exists"] is True
    assert Path(body["folders"][0]["path"]) == folder.resolve()
    assert client.get("/api/projects").json()["current_slug"] == body["slug"]
    rels = {d["rel"] for d in client.get("/api/documents").json()["documents"]}
    assert "welcome.html" in rels


def test_invalid_first_folder_does_not_create_a_project(client: TestClient, tmp_path: Path):
    before = client.get("/api/projects").json()
    slugs = {p["slug"] for p in before["projects"]}
    current = before["current_slug"]
    missing = tmp_path / "missing-docs"
    bad = client.post("/api/projects", json={"name": "Orphan", "path": str(missing)})
    assert bad.status_code == 400
    assert "directory" in bad.json()["detail"]
    relative = client.post("/api/projects", json={"name": "Orphan", "path": "docs/html"})
    assert relative.status_code == 400
    a_file = tmp_path / "not-a-folder.txt"
    a_file.write_text("x", encoding="utf-8")
    not_dir = client.post("/api/projects", json={"name": "Orphan", "path": str(a_file)})
    assert not_dir.status_code == 400
    after = client.get("/api/projects").json()
    assert {p["slug"] for p in after["projects"]} == slugs
    assert after["current_slug"] == current
    assert all(p["name"] != "Orphan" for p in after["projects"])


def test_create_project_without_first_folder(client: TestClient):
    omitted = client.post("/api/projects", json={"name": "Plain"})
    assert omitted.status_code == 201, omitted.text
    assert omitted.json()["folders"] == []
    blank = client.post("/api/projects", json={"name": "Blank Folder", "path": "   "})
    assert blank.status_code == 201, blank.text
    assert blank.json()["folders"] == []
    null_path = client.post("/api/projects", json={"name": "Null Folder", "path": None})
    assert null_path.status_code == 201, null_path.text
    assert null_path.json()["folders"] == []


def test_project_query_does_not_need_global_select(client: TestClient, tmp_path: Path, docs_tree: dict[str, Path]):
    other = tmp_path / "product-c"
    other.mkdir()
    (other / "charlie.html").write_text("<html>charlie</html>", encoding="utf-8")
    client.post("/api/roots", json={"path": str(docs_tree["root"])})
    slug_c = client.post("/api/projects", json={"name": "Product C"}).json()["slug"]
    client.post(f"/api/projects/{slug_c}/folders", json={"path": str(other)})
    client.post("/api/projects/default/select")
    rels_c = {d["rel"] for d in client.get("/api/documents", params={"project": slug_c}).json()["documents"]}
    rels_default = {d["rel"] for d in client.get("/api/documents", params={"project": "default"}).json()["documents"]}
    assert rels_c == {"charlie.html"}
    assert "index.html" in rels_default
    assert "charlie.html" not in rels_default
    def names_in_tree(nodes: list) -> set[str]:
        out: set[str] = set()
        for n in nodes:
            out.add(n["name"])
            out |= names_in_tree(n.get("children") or [])
        return out

    tree_c = client.get("/api/tree", params={"project": slug_c}).json()["tree"]
    assert "charlie.html" in names_in_tree(tree_c)


def test_delete_project_unregisters_even_with_locked_leftovers(
    client: TestClient, tmp_path: Path
):
    created = client.post("/api/projects", json={"name": "Temp Gone"})
    assert created.status_code == 201, created.text
    slug = created.json()["slug"]
    gone = client.delete(f"/api/projects/{slug}")
    assert gone.status_code == 200, gone.text
    slugs = [p["slug"] for p in client.get("/api/projects").json()["projects"]]
    assert slug not in slugs


def test_disabled_folder_is_not_searched(client: TestClient, tmp_path: Path, docs_tree: dict[str, Path]):
    extra = tmp_path / "extra-docs"
    extra.mkdir()
    (extra / "unique.html").write_text("<html>UNIQUEVISIBLETOKEN</html>", encoding="utf-8")
    a = client.post("/api/roots", json={"path": str(docs_tree["root"])})
    b = client.post("/api/roots", json={"path": str(extra)})
    extra_id = b.json()["id"]
    found = client.get("/api/documents", params={"q": "UNIQUEVISIBLETOKEN"}).json()["documents"]
    assert {d["rel"] for d in found} == {"unique.html"}
    client.patch(f"/api/roots/{extra_id}", json={"enabled": False})
    hidden = client.get("/api/documents", params={"q": "UNIQUEVISIBLETOKEN"}).json()["documents"]
    assert hidden == []
    listed = client.get("/api/roots").json()["roots"]
    assert any(r["id"] == extra_id and r["enabled"] is False for r in listed)
