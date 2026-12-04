"""Per-project bookmarks and reading positions, stored in projects/<slug>/bookmarks.json.

Reading (saving positions) never touches project.json or projects_epoch.
Bookmark create/update/delete bump settings.bookmarks_epoch so other windows reload;
position saves bump nothing.
"""

from __future__ import annotations

import json
import logging
import secrets
import shutil
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from lhr.filelock import exclusive_file_lock
from lhr.json_io import write_json
from lhr.paths import PathEscapeError, normalize_rel, project_dir

logger = logging.getLogger("lhr.bookmarks")

FILENAME = "bookmarks.json"
LOCK_NAME = ".bookmarks.lock"
SCHEMA_VERSION = 1
POSITIONS_CAP = 500
CONTINUE_UNDER = 0.98
STATUSES = ("exact", "approximate", "changed", "missing")
KINDS = ("spot", "passage")
LABEL_MAX = 200
NOTE_MAX = 10_000
TAG_MAX = 40
TAGS_MAX = 30
QUOTE_MAX = 2_000
CONTEXT_MAX = 64
HEADING_MAX = 300

_thread_lock = threading.RLock()


class BookmarkNotFound(KeyError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def bookmarks_path(slug: str) -> Path:
    return project_dir(slug) / FILENAME


def _require_project(slug: str) -> Path:
    proj = project_dir(slug)
    if not (proj / "project.json").exists():
        raise FileNotFoundError(slug)
    return proj


@contextmanager
def bookmarks_lock(slug: str) -> Iterator[None]:
    proj = _require_project(slug)
    with _thread_lock:
        with exclusive_file_lock(proj / LOCK_NAME):
            yield


def empty_store() -> dict[str, Any]:
    return {"schema_version": SCHEMA_VERSION, "bookmarks": [], "positions": []}


def _valid_shape(data: Any) -> bool:
    return (
        isinstance(data, dict)
        and data.get("schema_version") == SCHEMA_VERSION
        and isinstance(data.get("bookmarks", []), list)
        and isinstance(data.get("positions", []), list)
    )


def _rename_corrupt(path: Path) -> Path:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    dest = path.with_name(f"{path.name}.corrupt-{stamp}")
    n = 2
    while dest.exists():
        dest = path.with_name(f"{path.name}.corrupt-{stamp}-{n}")
        n += 1
    path.replace(dest)
    logger.warning("bookmarks file %s was unreadable; moved it to %s and started empty", path, dest)
    return dest


def _load_unlocked(slug: str) -> dict[str, Any]:
    path = bookmarks_path(slug)
    if not path.exists():
        return empty_store()
    try:
        with path.open("r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        data = None
    if not _valid_shape(data):
        _rename_corrupt(path)
        return empty_store()
    data.setdefault("bookmarks", [])
    data.setdefault("positions", [])
    data["bookmarks"] = [b for b in data["bookmarks"] if isinstance(b, dict) and b.get("id")]
    data["positions"] = [p for p in data["positions"] if isinstance(p, dict) and p.get("root_id")]
    return data


def _save_unlocked(slug: str, data: dict[str, Any]) -> None:
    data["schema_version"] = SCHEMA_VERSION
    write_json(bookmarks_path(slug), data)


def load_store(slug: str) -> dict[str, Any]:
    with bookmarks_lock(slug):
        return _load_unlocked(slug)


def bump_bookmarks_epoch() -> int:
    from lhr.settings import load_settings, save_settings, settings_write_lock

    with settings_write_lock():
        data = load_settings()
        epoch = int(data.get("bookmarks_epoch") or 0) + 1
        data["bookmarks_epoch"] = epoch
        save_settings(data)
        return epoch


# ---------- validation ----------


def _text(value: Any, limit: int) -> str:
    if value is None:
        return ""
    return str(value).strip()[:limit]


def clean_tags(raw: Any) -> list[str]:
    """Flat tags: trimmed, inner whitespace collapsed, case-insensitive unique, no nesting."""
    if raw is None:
        return []
    if isinstance(raw, str):
        raw = raw.split(",")
    if not isinstance(raw, list):
        raise ValueError("tags must be a list of strings")
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        tag = " ".join(item.split())[:TAG_MAX]
        if not tag:
            continue
        key = tag.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(tag)
        if len(out) >= TAGS_MAX:
            break
    return out


def _num(value: Any, lo: float | None = None, hi: float | None = None) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    if n != n or n in (float("inf"), float("-inf")):
        return None
    if lo is not None:
        n = max(lo, n)
    if hi is not None:
        n = min(hi, n)
    return n


def clean_anchor(raw: Any) -> dict[str, Any]:
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise ValueError("anchor must be an object")
    page = _num(raw.get("page"), 1)
    return {
        "quote": _text(raw.get("quote"), QUOTE_MAX),
        "prefix": str(raw.get("prefix") or "")[-CONTEXT_MAX:],
        "suffix": str(raw.get("suffix") or "")[:CONTEXT_MAX],
        "heading_id": _text(raw.get("heading_id"), HEADING_MAX),
        "heading_text": _text(raw.get("heading_text"), HEADING_MAX),
        "fraction": _num(raw.get("fraction"), 0.0, 1.0) or 0.0,
        "page": int(page) if page is not None else None,
        "page_fraction": _num(raw.get("page_fraction"), 0.0, 1.0),
        "doc_mtime": _num(raw.get("doc_mtime"), 0.0),
    }


def _status(value: Any) -> str:
    text = str(value or "exact")
    if text not in STATUSES:
        raise ValueError(f"status must be one of {', '.join(STATUSES)}")
    return text


def _doc_ref(root_id: Any, rel: Any) -> tuple[str, str]:
    rid = str(root_id or "").strip()
    if not rid or "/" in rid or "\\" in rid or ".." in rid:
        raise PathEscapeError("invalid documents root id")
    return rid, normalize_rel(str(rel or ""))


def check_document_ref(slug: str, root_id: str, rel: str) -> tuple[str, str]:
    """Validate root_id belongs to this project and rel stays inside it (sandbox)."""
    from lhr.documents import get_root
    from lhr.paths import resolve_under_root

    rid, norm = _doc_ref(root_id, rel)
    try:
        rec = get_root(rid, project=slug)
    except KeyError as exc:
        raise PathEscapeError("unknown documents root for this project") from exc
    root = Path(rec["path"]).expanduser()
    if root.is_dir():
        resolve_under_root(root, norm)
    return rid, norm


def _doc_info(slug: str, root_id: str, rel: str) -> dict[str, Any]:
    """Live file facts. Never raises: a gone document is reported, not deleted."""
    from lhr.documents import get_root
    from lhr.paths import resolve_under_root

    info: dict[str, Any] = {"exists": False, "root_path": "", "size": 0, "mtime": 0.0}
    try:
        rec = get_root(root_id, project=slug)
        info["root_path"] = rec["path"]
        path = resolve_under_root(Path(rec["path"]).expanduser(), rel)
        st = path.stat()
        if path.is_file():
            info.update(exists=True, size=st.st_size, mtime=st.st_mtime)
    except (KeyError, OSError, ValueError):
        pass
    return info


def _decorate_bookmark(slug: str, bm: dict[str, Any], cache: dict[tuple[str, str], dict[str, Any]]) -> dict[str, Any]:
    key = (str(bm.get("root_id")), str(bm.get("rel")))
    if key not in cache:
        cache[key] = _doc_info(slug, *key)
    info = cache[key]
    out = deepcopy(bm)
    out["stored_status"] = bm.get("status", "exact")
    if not info["exists"]:
        # Shown as missing, never deleted. Stored status is kept so it recovers if the file returns.
        out["status"] = "missing"
    out["doc"] = info
    return out


# ---------- bookmarks ----------


def list_bookmarks(slug: str) -> dict[str, Any]:
    from lhr.settings import load_settings

    store = load_store(slug)
    cache: dict[tuple[str, str], dict[str, Any]] = {}
    rows = [_decorate_bookmark(slug, b, cache) for b in store["bookmarks"]]
    tags = sorted({t for b in store["bookmarks"] for t in b.get("tags") or []}, key=str.casefold)
    return {
        "bookmarks": rows,
        "tags": tags,
        "bookmarks_epoch": int(load_settings().get("bookmarks_epoch") or 0),
    }


def create_bookmark(slug: str, body: dict[str, Any]) -> dict[str, Any]:
    rid, rel = check_document_ref(slug, body.get("root_id"), body.get("rel"))
    kind = str(body.get("kind") or "spot")
    if kind not in KINDS:
        raise ValueError("kind must be spot or passage")
    anchor = clean_anchor(body.get("anchor"))
    if kind == "passage" and not anchor["quote"]:
        raise ValueError("a passage bookmark needs the selected text")
    now = _now()
    bm = {
        "id": "bm_" + secrets.token_hex(8),
        "root_id": rid,
        "rel": rel,
        "kind": kind,
        "label": _text(body.get("label"), LABEL_MAX) or Path(rel).name,
        "note": _text(body.get("note"), NOTE_MAX),
        "tags": clean_tags(body.get("tags")),
        "anchor": anchor,
        "status": _status(body.get("status")),
        "created_at": now,
        "updated_at": now,
    }
    with bookmarks_lock(slug):
        store = _load_unlocked(slug)
        store["bookmarks"].append(bm)
        _save_unlocked(slug, store)
    bump_bookmarks_epoch()
    return _decorate_bookmark(slug, bm, {})


def update_bookmark(slug: str, bookmark_id: str, body: dict[str, Any]) -> dict[str, Any]:
    with bookmarks_lock(slug):
        store = _load_unlocked(slug)
        found = next((b for b in store["bookmarks"] if b.get("id") == bookmark_id), None)
        if found is None:
            raise BookmarkNotFound(bookmark_id)
        changed = False
        if "label" in body and body["label"] is not None:
            found["label"] = _text(body["label"], LABEL_MAX) or Path(str(found.get("rel"))).name
            changed = True
        if "note" in body and body["note"] is not None:
            found["note"] = _text(body["note"], NOTE_MAX)
            changed = True
        if "tags" in body and body["tags"] is not None:
            found["tags"] = clean_tags(body["tags"])
            changed = True
        if "status" in body and body["status"] is not None:
            found["status"] = _status(body["status"])
            changed = True
        if "anchor" in body and body["anchor"] is not None:
            found["anchor"] = clean_anchor(body["anchor"])
            changed = True
        if "kind" in body and body["kind"] is not None:
            kind = str(body["kind"])
            if kind not in KINDS:
                raise ValueError("kind must be spot or passage")
            found["kind"] = kind
            changed = True
        if found.get("kind") == "passage" and not (found.get("anchor") or {}).get("quote"):
            raise ValueError("a passage bookmark needs the selected text")
        if changed:
            found["updated_at"] = _now()
            _save_unlocked(slug, store)
        result = deepcopy(found)
    if changed:
        bump_bookmarks_epoch()
    return _decorate_bookmark(slug, result, {})


def delete_bookmark(slug: str, bookmark_id: str) -> None:
    with bookmarks_lock(slug):
        store = _load_unlocked(slug)
        kept = [b for b in store["bookmarks"] if b.get("id") != bookmark_id]
        if len(kept) == len(store["bookmarks"]):
            raise BookmarkNotFound(bookmark_id)
        store["bookmarks"] = kept
        _save_unlocked(slug, store)
    bump_bookmarks_epoch()


# ---------- reading positions ----------


def _decorate_position(slug: str, pos: dict[str, Any]) -> dict[str, Any]:
    out = deepcopy(pos)
    out["doc"] = _doc_info(slug, str(pos.get("root_id")), str(pos.get("rel")))
    return out


def _read_order(pos: dict[str, Any]) -> tuple[int, str]:
    """Oldest read first. seq is a per-file counter, so saves in the same millisecond still order."""
    try:
        seq = int(pos.get("seq") or 0)
    except (TypeError, ValueError):
        seq = 0
    return seq, str(pos.get("updated_at") or "")


def get_position(slug: str, root_id: str, rel: str) -> dict[str, Any] | None:
    rid, norm = _doc_ref(root_id, rel)
    store = load_store(slug)
    for pos in store["positions"]:
        if pos.get("root_id") == rid and pos.get("rel") == norm:
            return _decorate_position(slug, pos)
    return None


def save_position(slug: str, root_id: str, rel: str, body: dict[str, Any]) -> dict[str, Any]:
    """Upsert one reading position. Caps at POSITIONS_CAP (oldest read dropped). No epoch bump."""
    rid, norm = check_document_ref(slug, root_id, rel)
    page = _num(body.get("page"), 1)
    rec = {
        "root_id": rid,
        "rel": norm,
        "fraction": _num(body.get("fraction"), 0.0, 1.0) or 0.0,
        "progress": _num(body.get("progress"), 0.0, 1.0) or 0.0,
        "page": int(page) if page is not None else None,
        "page_fraction": _num(body.get("page_fraction"), 0.0, 1.0),
        "updated_at": _now(),
    }
    with bookmarks_lock(slug):
        store = _load_unlocked(slug)
        rec["seq"] = max((int(p.get("seq") or 0) for p in store["positions"]), default=0) + 1
        rest = [p for p in store["positions"] if not (p.get("root_id") == rid and p.get("rel") == norm)]
        rest.append(rec)
        if len(rest) > POSITIONS_CAP:
            rest.sort(key=_read_order)
            rest = rest[-POSITIONS_CAP:]
        store["positions"] = rest
        _save_unlocked(slug, store)
    return rec


def recent_positions(slug: str, limit: int = 10) -> list[dict[str, Any]]:
    """Continue reading: most recently read documents under 98% progress whose file still exists."""
    store = load_store(slug)
    rows = sorted(store["positions"], key=_read_order, reverse=True)
    out: list[dict[str, Any]] = []
    for pos in rows:
        if float(pos.get("progress") or 0) >= CONTINUE_UNDER:
            continue
        dec = _decorate_position(slug, pos)
        if not dec["doc"]["exists"]:
            continue
        out.append(dec)
        if len(out) >= max(0, limit):
            break
    return out


# ---------- project lifecycle ----------


def copy_bookmarks(src_slug: str, dst_slug: str) -> bool:
    """Copy bookmarks.json to another project (for duplicate/import). Returns True if copied."""
    src = bookmarks_path(src_slug)
    if not src.is_file():
        return False
    with bookmarks_lock(src_slug):
        data = _load_unlocked(src_slug)
    with bookmarks_lock(dst_slug):
        _save_unlocked(dst_slug, deepcopy(data))
    bump_bookmarks_epoch()
    return True


def import_bookmarks_file(src: Path, dst_slug: str) -> bool:
    """Bring a bookmarks.json from an imported project folder. Unreadable files are kept aside."""
    if not src.is_file():
        return False
    dest = bookmarks_path(dst_slug)
    with bookmarks_lock(dst_slug):
        shutil.copy2(src, dest)
        _load_unlocked(dst_slug)  # renames it aside if corrupt
    bump_bookmarks_epoch()
    return True
