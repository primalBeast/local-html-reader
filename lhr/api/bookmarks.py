"""Bookmarks and reading positions per project."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request

from lhr import bookmarks
from lhr.paths import PathEscapeError, validate_slug

router = APIRouter(prefix="/api/projects", tags=["bookmarks"])


def _slug(slug: str) -> str:
    try:
        validate_slug(slug)
    except ValueError:
        raise HTTPException(status_code=404, detail="project not found") from None
    return slug


async def _body(request: Request) -> dict[str, Any]:
    try:
        raw = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="body must be JSON") from None
    if not isinstance(raw, dict):
        raise HTTPException(status_code=400, detail="body must be a JSON object")
    return raw


def _call(fn, *args):
    try:
        return fn(*args)
    except bookmarks.BookmarkNotFound:
        raise HTTPException(status_code=404, detail="bookmark not found") from None
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="project not found") from None
    except PathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except bookmarks.StoreReadOnly as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    except TimeoutError:
        raise HTTPException(status_code=503, detail="Bookmarks are busy. Try again.") from None
    except OSError as exc:
        raise HTTPException(
            status_code=503, detail="Could not save bookmarks (file in use). Try again."
        ) from exc


@router.get("/{slug}/bookmarks")
def list_bookmarks(slug: str) -> dict[str, Any]:
    return _call(bookmarks.list_bookmarks, _slug(slug))


@router.post("/{slug}/bookmarks", status_code=201)
async def create_bookmark(slug: str, request: Request) -> dict[str, Any]:
    body = await _body(request)
    return _call(bookmarks.create_bookmark, _slug(slug), body)


@router.patch("/{slug}/bookmarks/view")
async def patch_view(slug: str, request: Request) -> dict[str, Any]:
    body = await _body(request)
    return _call(bookmarks.set_view, _slug(slug), body)


@router.patch("/{slug}/bookmarks/{bookmark_id}")
async def patch_bookmark(slug: str, bookmark_id: str, request: Request) -> dict[str, Any]:
    body = await _body(request)
    return _call(bookmarks.update_bookmark, _slug(slug), bookmark_id, body)


@router.delete("/{slug}/bookmarks/{bookmark_id}")
def delete_bookmark(slug: str, bookmark_id: str) -> dict[str, Any]:
    _call(bookmarks.delete_bookmark, _slug(slug), bookmark_id)
    return {"ok": True, "id": bookmark_id}


@router.get("/{slug}/positions")
def recent_positions(slug: str, recent: int = Query(default=10, ge=0, le=100)) -> dict[str, Any]:
    return {"positions": _call(bookmarks.recent_positions, _slug(slug), recent)}


@router.get("/{slug}/positions/{root_id}/{rel:path}")
def get_position(slug: str, root_id: str, rel: str) -> dict[str, Any]:
    return {"position": _call(bookmarks.get_position, _slug(slug), root_id, rel)}


@router.put("/{slug}/positions/{root_id}/{rel:path}")
async def put_position(slug: str, root_id: str, rel: str, request: Request) -> dict[str, Any]:
    body = await _body(request)
    return {"position": _call(bookmarks.save_position, _slug(slug), root_id, rel, body)}
