"""Bookmarks and reading positions: storage, API, epochs, backup, lifecycle."""

from __future__ import annotations

import json
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data = tmp_path / "data"
    data.mkdir()
    docs = tmp_path / "docs"
    (docs / "guides").mkdir(parents=True)
    (docs / "index.html").write_text("<html><body><h1 id='a'>A</h1>hello</body></html>", encoding="utf-8")
    (docs / "guides" / "intro.htm").write_text("<html><body>intro</body></html>", encoding="utf-8")
    (tmp_path / "secret.html").write_text("<html>secret</html>", encoding="utf-8")
    monkeypatch.setenv("LHR_DATA_DIR", str(data))

    from lhr.config import AppConfig, set_config
    from lhr.settings import ensure_data_layout

    set_config(AppConfig(data_dir=data, host="127.0.0.1", port=8766))
    ensure_data_layout()

    from lhr import projects

    proj = projects.create_project("Reading")
    slug = proj["slug"]
    folder = projects.add_folder(slug, str(docs))

    from lhr.app import create_app

    with TestClient(create_app()) as c:
        yield {
            "client": c,
            "slug": slug,
            "root_id": folder["id"],
            "docs": docs,
            "data": data,
            "tmp": tmp_path,
        }


def _settings() -> dict:
    from lhr.settings import load_settings

    return load_settings()


def _bm_body(env, **over) -> dict:
    body = {
        "root_id": env["root_id"],
        "rel": "index.html",
        "kind": "passage",
        "label": "Hello part",
        "note": "remember",
        "tags": ["work", " Work ", "deep  dive"],
        "anchor": {"quote": "hello", "prefix": "A ", "suffix": "", "heading_id": "a", "heading_text": "A", "fraction": 0.2},
    }
    body.update(over)
    return body


def _bpath(env) -> Path:
    from lhr.bookmarks import bookmarks_path

    return bookmarks_path(env["slug"])


def test_create_list_roundtrip_schema_version(env):
    c, slug = env["client"], env["slug"]
    r = c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env))
    assert r.status_code == 201, r.text
    bm = r.json()
    assert bm["id"].startswith("bm_")
    assert bm["tags"] == ["work", "deep dive"]  # flat, de-duplicated, whitespace collapsed
    assert bm["status"] == "exact"
    raw = json.loads(_bpath(env).read_text(encoding="utf-8"))
    assert raw["schema_version"] == 1
    assert raw["bookmarks"][0]["anchor"]["quote"] == "hello"
    listed = c.get(f"/api/projects/{slug}/bookmarks").json()
    assert [b["id"] for b in listed["bookmarks"]] == [bm["id"]]
    assert listed["tags"] == ["deep dive", "work"]
    assert listed["bookmarks"][0]["doc"]["exists"] is True


def test_patch_and_delete(env):
    c, slug = env["client"], env["slug"]
    bm = c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env)).json()
    r = c.patch(f"/api/projects/{slug}/bookmarks/{bm['id']}", json={"label": "New", "note": "n2", "tags": ["x"]})
    assert r.status_code == 200
    assert (r.json()["label"], r.json()["note"], r.json()["tags"]) == ("New", "n2", ["x"])
    assert c.delete(f"/api/projects/{slug}/bookmarks/{bm['id']}").status_code == 200
    assert c.get(f"/api/projects/{slug}/bookmarks").json()["bookmarks"] == []
    assert c.delete(f"/api/projects/{slug}/bookmarks/{bm['id']}").status_code == 404
    assert c.patch(f"/api/projects/{slug}/bookmarks/nope", json={"label": "x"}).status_code == 404


def test_statuses_persist_and_validate(env):
    c, slug = env["client"], env["slug"]
    bm = c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env)).json()
    for status in ("approximate", "changed", "exact"):
        r = c.patch(f"/api/projects/{slug}/bookmarks/{bm['id']}", json={"status": status})
        assert r.status_code == 200
        stored = json.loads(_bpath(env).read_text(encoding="utf-8"))["bookmarks"][0]["status"]
        assert stored == status
    assert c.patch(f"/api/projects/{slug}/bookmarks/{bm['id']}", json={"status": "bogus"}).status_code == 400


def test_missing_document_is_flagged_never_deleted(env):
    c, slug = env["client"], env["slug"]
    bm = c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env)).json()
    (env["docs"] / "index.html").unlink()
    listed = c.get(f"/api/projects/{slug}/bookmarks").json()["bookmarks"]
    assert len(listed) == 1 and listed[0]["id"] == bm["id"]
    assert listed[0]["status"] == "missing"
    assert listed[0]["stored_status"] == "exact"
    assert len(json.loads(_bpath(env).read_text(encoding="utf-8"))["bookmarks"]) == 1
    # File comes back: status recovers on its own.
    (env["docs"] / "index.html").write_text("<html>hello</html>", encoding="utf-8")
    assert c.get(f"/api/projects/{slug}/bookmarks").json()["bookmarks"][0]["status"] == "exact"


def test_passage_needs_quote_and_kind_validated(env):
    c, slug = env["client"], env["slug"]
    body = _bm_body(env, anchor={"quote": ""})
    assert c.post(f"/api/projects/{slug}/bookmarks", json=body).status_code == 400
    assert c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env, kind="folder")).status_code == 400
    spot = _bm_body(env, kind="spot", anchor={"fraction": 0.5}, label="")
    r = c.post(f"/api/projects/{slug}/bookmarks", json=spot)
    assert r.status_code == 201 and r.json()["label"] == "index.html"


@pytest.mark.parametrize("rel", ["../secret.html", "/etc/passwd", "guides/../../secret.html"])
def test_sandbox_rejects_escapes(env, rel):
    c, slug = env["client"], env["slug"]
    assert c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env, rel=rel)).status_code == 400
    r = c.put(f"/api/projects/{slug}/positions/{env['root_id']}/x", json={})
    assert r.status_code == 200  # a plain rel inside the root is fine, even if not opened yet


def test_unknown_root_and_symlink_escape_rejected(env):
    c, slug = env["client"], env["slug"]
    assert c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env, root_id="zzz")).status_code == 400
    link = env["docs"] / "escape.html"
    try:
        link.symlink_to(env["tmp"] / "secret.html")
    except OSError:
        pytest.skip("symlinks not available")
    assert c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env, rel="escape.html")).status_code == 400
    assert c.put(f"/api/projects/{slug}/positions/{env['root_id']}/escape.html", json={"fraction": 0.1}).status_code == 400


def test_unknown_project_404(env):
    c = env["client"]
    assert c.get("/api/projects/nope/bookmarks").status_code == 404
    assert c.get("/api/projects/nope/positions").status_code == 404
    assert c.get("/api/projects/BAD..slug/bookmarks").status_code == 404


def test_corrupt_file_renamed_and_started_empty(env):
    c, slug = env["client"], env["slug"]
    path = _bpath(env)
    path.write_text("{not json", encoding="utf-8")
    r = c.get(f"/api/projects/{slug}/bookmarks")
    assert r.status_code == 200 and r.json()["bookmarks"] == []
    aside = list(path.parent.glob("bookmarks.json.corrupt-*"))
    assert len(aside) == 1 and aside[0].read_text(encoding="utf-8") == "{not json"
    assert not path.exists()
    # Wrong shape counts as corrupt too, and a second rename never overwrites the first.
    path.write_text(json.dumps({"schema_version": 1, "bookmarks": "nope"}), encoding="utf-8")
    c.get(f"/api/projects/{slug}/bookmarks")
    assert len(list(path.parent.glob("bookmarks.json.corrupt-*"))) == 2
    assert c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env)).status_code == 201


def test_writes_use_the_lock_and_write_json(env, monkeypatch):
    import lhr.bookmarks as bmod

    seen = {"lock": [], "write": []}
    real_lock, real_write = bmod.exclusive_file_lock, bmod.write_json

    def spy_lock(path, *a, **k):
        seen["lock"].append(Path(path).name)
        return real_lock(path, *a, **k)

    def spy_write(path, data):
        seen["write"].append(Path(path).name)
        return real_write(path, data)

    monkeypatch.setattr(bmod, "exclusive_file_lock", spy_lock)
    monkeypatch.setattr(bmod, "write_json", spy_write)
    c, slug = env["client"], env["slug"]
    c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env))
    c.put(f"/api/projects/{slug}/positions/{env['root_id']}/index.html", json={"fraction": 0.3})
    assert seen["write"] == ["bookmarks.json", "bookmarks.json"]
    assert seen["lock"] and set(seen["lock"]) == {".bookmarks.lock"}


def test_lock_blocks_a_second_writer(env):
    from lhr.bookmarks import bookmarks_lock, save_position

    slug, rid = env["slug"], env["root_id"]
    done = threading.Event()
    with bookmarks_lock(slug):
        t = threading.Thread(target=lambda: (save_position(slug, rid, "index.html", {"fraction": 0.5}), done.set()))
        t.start()
        assert not done.wait(0.3)
    t.join(5)
    assert done.is_set()


def test_concurrent_creates_all_kept(env):
    from lhr.bookmarks import create_bookmark, load_store

    slug = env["slug"]
    threads = [threading.Thread(target=create_bookmark, args=(slug, _bm_body(env, label=f"b{i}"))) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(load_store(slug)["bookmarks"]) == 8


def test_bookmark_changes_bump_epoch_positions_do_not(env):
    c, slug, rid = env["client"], env["slug"], env["root_id"]
    project_json = env["data"] / "projects" / slug / "project.json"
    e0 = _settings()["bookmarks_epoch"]
    bm = c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env)).json()
    e1 = _settings()["bookmarks_epoch"]
    assert e1 == e0 + 1
    c.patch(f"/api/projects/{slug}/bookmarks/{bm['id']}", json={"note": "x"})
    e2 = _settings()["bookmarks_epoch"]
    assert e2 == e1 + 1

    before_proj = project_json.read_bytes()
    before_mtime = project_json.stat().st_mtime_ns
    projects_epoch = _settings()["projects_epoch"]
    for frac in (0.1, 0.2, 0.3):
        r = c.put(f"/api/projects/{slug}/positions/{rid}/index.html", json={"fraction": frac, "progress": frac})
        assert r.status_code == 200
    c.get(f"/api/projects/{slug}/positions/{rid}/index.html")
    c.get(f"/api/projects/{slug}/positions?recent=10")
    after = _settings()
    assert after["bookmarks_epoch"] == e2
    assert after["projects_epoch"] == projects_epoch
    assert project_json.read_bytes() == before_proj
    assert project_json.stat().st_mtime_ns == before_mtime

    c.delete(f"/api/projects/{slug}/bookmarks/{bm['id']}")
    assert _settings()["bookmarks_epoch"] == e2 + 1


def test_client_cannot_set_bookmarks_epoch(env):
    c = env["client"]
    before = _settings()["bookmarks_epoch"]
    c.patch("/api/settings", json={"bookmarks_epoch": 999})
    assert _settings()["bookmarks_epoch"] == before


def test_position_get_put_and_recent(env):
    c, slug, rid = env["client"], env["slug"], env["root_id"]
    assert c.get(f"/api/projects/{slug}/positions/{rid}/index.html").json()["position"] is None
    c.put(f"/api/projects/{slug}/positions/{rid}/index.html", json={"fraction": 0.4, "progress": 0.5})
    c.put(f"/api/projects/{slug}/positions/{rid}/guides/intro.htm", json={"fraction": 0.99, "progress": 0.99, "page": 3})
    got = c.get(f"/api/projects/{slug}/positions/{rid}/index.html").json()["position"]
    assert got["fraction"] == 0.4 and got["doc"]["exists"]
    recent = c.get(f"/api/projects/{slug}/positions", params={"recent": 10}).json()["positions"]
    assert [p["rel"] for p in recent] == ["index.html"]  # 99% read is finished, not "continue"
    # Upsert, not append
    c.put(f"/api/projects/{slug}/positions/{rid}/index.html", json={"fraction": 0.6, "progress": 0.7})
    from lhr.bookmarks import load_store

    assert len(load_store(slug)["positions"]) == 2


def test_recent_returns_top_10_newest_first(env):
    from lhr.bookmarks import save_position

    slug, rid = env["slug"], env["root_id"]
    for i in range(14):
        (env["docs"] / f"d{i:02}.html").write_text("x", encoding="utf-8")
        save_position(slug, rid, f"d{i:02}.html", {"fraction": 0.1, "progress": 0.1})
    rows = env["client"].get(f"/api/projects/{slug}/positions?recent=10").json()["positions"]
    assert [r["rel"] for r in rows] == [f"d{i:02}.html" for i in range(13, 3, -1)]


def test_position_cap_evicts_oldest(env, monkeypatch):
    import lhr.bookmarks as bmod

    monkeypatch.setattr(bmod, "POSITIONS_CAP", 5)
    slug, rid = env["slug"], env["root_id"]
    for i in range(8):
        bmod.save_position(slug, rid, f"p{i}.html", {"fraction": 0.1})
    rels = [p["rel"] for p in bmod.load_store(slug)["positions"]]
    assert rels == ["p3.html", "p4.html", "p5.html", "p6.html", "p7.html"]
    assert bmod.POSITIONS_CAP == 5


def test_default_cap_is_500():
    import lhr.bookmarks as bmod

    assert bmod.POSITIONS_CAP == 500


def test_backup_includes_bookmarks(env):
    from lhr.backup import INCLUDE_FILES, backup_project

    c, slug = env["client"], env["slug"]
    c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env))
    assert "bookmarks.json" in INCLUDE_FILES
    manifest = backup_project(slug, force=True)
    day = manifest["local_date"]
    copied = env["data"] / "projects" / slug / "backups" / day / "bookmarks.json"
    assert copied.is_file()
    assert json.loads(copied.read_text(encoding="utf-8"))["bookmarks"][0]["label"] == "Hello part"


def test_duplicate_and_import_copy_bookmarks(env):
    from lhr import bookmarks as bmod
    from lhr import projects

    c, slug = env["client"], env["slug"]
    c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env))
    other = projects.create_project("Copy")["slug"]
    assert bmod.copy_bookmarks(slug, other) is True
    assert bmod.load_store(other)["bookmarks"][0]["label"] == "Hello part"
    # Source untouched
    assert len(bmod.load_store(slug)["bookmarks"]) == 1

    third = projects.create_project("Imported")["slug"]
    assert bmod.import_bookmarks_file(bmod.bookmarks_path(slug), third) is True
    assert len(bmod.load_store(third)["bookmarks"]) == 1
    bad = env["tmp"] / "bad.json"
    bad.write_text("garbage", encoding="utf-8")
    fourth = projects.create_project("Broken import")["slug"]
    assert bmod.import_bookmarks_file(bad, fourth) is True
    assert bmod.load_store(fourth)["bookmarks"] == []
    assert list(bmod.bookmarks_path(fourth).parent.glob("bookmarks.json.corrupt-*"))


def test_delete_project_removes_bookmarks(env):
    from lhr import projects

    c, slug = env["client"], env["slug"]
    c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env))
    path = _bpath(env)
    assert path.exists()
    projects.delete_project(slug)
    assert not path.exists()


def test_read_oserror_retries_then_503_and_keeps_the_file(env, monkeypatch):
    """A locked or unreadable file is retried, then 503. It is never replaced with an empty store."""
    import lhr.bookmarks as bmod

    c, slug = env["client"], env["slug"]
    created = c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env)).json()
    path = _bpath(env)
    original = path.read_bytes()
    monkeypatch.setattr(bmod, "_READ_RETRY_DELAYS", (0, 0, 0))
    calls = {"n": 0}
    real = bmod._read_store_text

    def boom(p):
        calls["n"] += 1
        raise PermissionError("denied")

    monkeypatch.setattr(bmod, "_read_store_text", boom)
    listed = c.get(f"/api/projects/{slug}/bookmarks")
    assert listed.status_code == 503
    assert calls["n"] == 1 + len(bmod._READ_RETRY_DELAYS)
    assert path.read_bytes() == original
    assert list(path.parent.glob("bookmarks.json.corrupt-*")) == []
    posted = c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env, label="should not land"))
    assert posted.status_code == 503
    assert path.read_bytes() == original
    monkeypatch.setattr(bmod, "_read_store_text", real)
    again = c.get(f"/api/projects/{slug}/bookmarks").json()
    assert [b["id"] for b in again["bookmarks"]] == [created["id"]]


def test_newer_schema_is_read_only_and_not_renamed(env):
    from lhr import bookmarks as bmod
    from lhr import projects

    c, slug = env["client"], env["slug"]
    path = _bpath(env)
    payload = {
        "schema_version": 2,
        "bookmarks": [
            {
                "id": "bm_future",
                "root_id": env["root_id"],
                "rel": "index.html",
                "kind": "spot",
                "label": "Future",
                "note": "keep",
                "tags": ["later"],
                "anchor": {"quote": "", "fraction": 0.2, "heading_text": "A"},
                "status": "exact",
                "created_at": "t",
                "updated_at": "t",
            }
        ],
        "positions": [
            {"root_id": env["root_id"], "rel": "index.html", "fraction": 0.3, "progress": 0.4, "quote": "hello"}
        ],
        "view": {"tree": True, "open_tags": ["tag:later"]},
        "future_field": {"keep": True},
    }
    path.write_text(json.dumps(payload), encoding="utf-8")
    original = path.read_bytes()
    listed = c.get(f"/api/projects/{slug}/bookmarks")
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert body["read_only"] is True
    assert body["bookmarks"][0]["label"] == "Future"
    assert body["bookmarks"][0]["stored_status"] == "exact"
    assert body["view"] == {"tree": True, "open_tags": ["tag:later"]}
    assert path.read_bytes() == original
    assert list(path.parent.glob("bookmarks.json.corrupt-*")) == []

    detail = "newer version"
    for call in (
        lambda: c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env)),
        lambda: c.patch(f"/api/projects/{slug}/bookmarks/bm_future", json={"label": "nope"}),
        lambda: c.delete(f"/api/projects/{slug}/bookmarks/bm_future"),
        lambda: c.put(
            f"/api/projects/{slug}/positions/{env['root_id']}/index.html",
            json={"fraction": 0.5, "progress": 0.5},
        ),
        lambda: c.patch(f"/api/projects/{slug}/bookmarks/view", json={"tree": False, "open_tags": []}),
    ):
        r = call()
        assert r.status_code == 409, r.text
        assert detail in r.json()["detail"]
        assert path.read_bytes() == original

    # GET position still works. The file is not rewritten as schema 1.
    got = c.get(f"/api/projects/{slug}/positions/{env['root_id']}/index.html").json()["position"]
    assert got["quote"] == "hello" and got["fraction"] == 0.3
    assert path.read_bytes() == original

    other = projects.create_project("Newer copy")["slug"]
    assert bmod.copy_bookmarks(slug, other) is True
    copied = json.loads(bmod.bookmarks_path(other).read_text(encoding="utf-8"))
    assert copied["schema_version"] == 2
    assert copied["future_field"] == {"keep": True}
    assert path.read_bytes() == original


def test_view_persists_without_bumping_epoch(env):
    c, slug = env["client"], env["slug"]
    epoch = _settings()["bookmarks_epoch"]
    r = c.patch(
        f"/api/projects/{slug}/bookmarks/view",
        json={"tree": True, "open_tags": ["tag:work", "untagged", "tag:work", 3]},
    )
    assert r.status_code == 200, r.text
    assert r.json()["view"] == {"tree": True, "open_tags": ["tag:work", "untagged"]}
    assert _settings()["bookmarks_epoch"] == epoch
    listed = c.get(f"/api/projects/{slug}/bookmarks").json()
    assert listed["read_only"] is False
    assert listed["view"] == {"tree": True, "open_tags": ["tag:work", "untagged"]}
    raw = json.loads(_bpath(env).read_text(encoding="utf-8"))
    assert raw["view"]["tree"] is True
    assert raw["schema_version"] == 1
    # A bookmark write still bumps the epoch; the view stays.
    c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env))
    assert _settings()["bookmarks_epoch"] == epoch + 1
    assert json.loads(_bpath(env).read_text(encoding="utf-8"))["view"]["open_tags"] == ["tag:work", "untagged"]


def test_position_stores_anchor_text(env):
    c, slug, rid = env["client"], env["slug"], env["root_id"]
    body = {
        "fraction": 0.42,
        "progress": 0.55,
        "quote": "hello there",
        "prefix": "A ",
        "suffix": " friend",
        "heading_id": "a",
        "heading_text": "A",
        "doc_mtime": 123.5,
        "doc_size": 99,
    }
    saved = c.put(f"/api/projects/{slug}/positions/{rid}/index.html", json=body)
    assert saved.status_code == 200, saved.text
    pos = saved.json()["position"]
    assert pos["quote"] == "hello there"
    assert pos["prefix"] == "A " and pos["suffix"] == " friend"
    assert pos["heading_id"] == "a" and pos["heading_text"] == "A"
    assert pos["doc_mtime"] == 123.5 and pos["doc_size"] == 99
    assert pos["fraction"] == 0.42 and pos["progress"] == 0.55
    got = c.get(f"/api/projects/{slug}/positions/{rid}/index.html").json()["position"]
    assert got["quote"] == "hello there" and got["doc_size"] == 99
    raw = json.loads(_bpath(env).read_text(encoding="utf-8"))["positions"][0]
    assert raw["quote"] == "hello there" and raw["heading_id"] == "a" and raw["doc_size"] == 99


def test_exact_refind_refreshes_mtime_and_size_without_status_or_epoch(env):
    c, slug = env["client"], env["slug"]
    bm = c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env)).json()
    epoch = _settings()["bookmarks_epoch"]
    anchor = dict(bm["anchor"])
    anchor["doc_mtime"] = 999.0
    anchor["doc_size"] = 50
    r = c.patch(f"/api/projects/{slug}/bookmarks/{bm['id']}", json={"anchor": anchor})
    assert r.status_code == 200, r.text
    got = r.json()
    assert got["status"] == "exact"
    assert got["stored_status"] == "exact"
    assert got["anchor"]["doc_mtime"] == 999.0
    assert got["anchor"]["doc_size"] == 50
    assert got["anchor"]["quote"] == "hello"
    assert got["updated_at"] == bm["updated_at"]
    assert _settings()["bookmarks_epoch"] == epoch
    stored = json.loads(_bpath(env).read_text(encoding="utf-8"))["bookmarks"][0]
    assert stored["status"] == "exact"
    assert stored["anchor"]["doc_size"] == 50
    assert stored["updated_at"] == bm["updated_at"]
    # A real anchor edit still bumps the epoch and the status can change.
    moved = dict(got["anchor"])
    moved["quote"] = "hello there"
    r2 = c.patch(
        f"/api/projects/{slug}/bookmarks/{bm['id']}",
        json={"anchor": moved, "status": "approximate"},
    )
    assert r2.status_code == 200
    assert r2.json()["status"] == "approximate"
    assert _settings()["bookmarks_epoch"] == epoch + 1


def test_confirm_reanchors_and_can_turn_passage_into_spot(env):
    c, slug = env["client"], env["slug"]
    bm = c.post(f"/api/projects/{slug}/bookmarks", json=_bm_body(env, status="approximate")).json()
    assert bm["status"] == "approximate"
    r = c.patch(
        f"/api/projects/{slug}/bookmarks/{bm['id']}",
        json={"kind": "spot", "status": "exact", "anchor": {"fraction": 0.7, "heading_text": "A"}},
    )
    assert r.status_code == 200
    assert (r.json()["kind"], r.json()["status"], r.json()["anchor"]["fraction"]) == ("spot", "exact", 0.7)
    bad = c.patch(f"/api/projects/{slug}/bookmarks/{bm['id']}", json={"kind": "passage"})
    assert bad.status_code == 400
    assert c.get(f"/api/projects/{slug}/bookmarks").json()["bookmarks"][0]["kind"] == "spot"
