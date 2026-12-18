from __future__ import annotations

import json
import mimetypes
import re
from pathlib import Path
from urllib.parse import unquote

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse

from lhr import documents
from lhr.extract import (
    DOCX_SUFFIXES,
    EXTRA_SUFFIXES,
    HTML_SUFFIXES,
    MARKDOWN_SUFFIXES,
    PDF_SUFFIXES,
    build_query_pattern,
    cached_query_spans,
    clip_context,
    display_match,
    extract_search_text,
    paragraph_mode,
    paragraph_span,
    pdf_hit_places,
)
from lhr.paths import PathEscapeError, resolve_under_root

router = APIRouter(tags=["documents"])


@router.get("/api/documents")
def list_documents(
    q: str | None = Query(default=None),
    root_id: str | None = Query(default=None),
    project: str | None = Query(default=None),
    use_regex: bool = Query(default=False),
    match_case: bool = Query(default=False),
    whole_word: bool = Query(default=False),
) -> dict:
    try:
        return documents.list_documents(
            query=q,
            root_id=root_id,
            project=project,
            regex=use_regex,
            match_case=match_case,
            whole_word=whole_word,
        )
    except (KeyError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/tree")
def document_tree(
    q: str | None = Query(default=None),
    root_id: str | None = Query(default=None),
    project: str | None = Query(default=None),
    use_regex: bool = Query(default=False),
    match_case: bool = Query(default=False),
    whole_word: bool = Query(default=False),
) -> dict:
    try:
        return documents.document_tree(
            query=q,
            root_id=root_id,
            project=project,
            regex=use_regex,
            match_case=match_case,
            whole_word=whole_word,
        )
    except (KeyError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/tree/stream")
def document_tree_stream(
    q: str | None = Query(default=None),
    root_id: str | None = Query(default=None),
    project: str | None = Query(default=None),
    use_regex: bool = Query(default=False),
    match_case: bool = Query(default=False),
    whole_word: bool = Query(default=False),
):
    def events():
        hits: list = []
        try:
            for kind, payload in documents.iter_search_activity(
                query=q,
                root_id=root_id,
                project=project,
                regex=use_regex,
                match_case=match_case,
                whole_word=whole_word,
            ):
                if kind == "hit":
                    hits.append(payload)
                    data = {
                        "file_count": len(hits),
                        "truncated": False,
                        "tree": documents.tree_from_hits(hits),
                    }
                else:
                    data = {
                        "file_count": len(hits),
                        "truncated": False,
                        "workers": payload,
                    }
                yield f"event: progress\ndata: {json.dumps(data)}\n\n"
            hits.sort(key=lambda h: (h["root_path"].lower(), h["rel"].lower()))
            payload = {
                "tree": documents.tree_from_hits(hits),
                "file_count": len(hits),
                "truncated": len(hits) >= documents.MAX_LIST,
                "query": (q or "").strip(),
                "workers": [],
            }
            yield f"event: done\ndata: {json.dumps(payload)}\n\n"
        except (KeyError, FileNotFoundError, ValueError) as exc:
            yield f"event: fail\ndata: {json.dumps({'detail': str(exc)})}\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-store",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# Characters of context on each side of a hit. A larger limit is clamped to 200.
_CONTEXT_RADIUS = {"short": 50, "medium": 120, "long": 250}
_HITS_LIMIT_MAX = 200
_HITS_LIMIT_DEFAULT = 50


def _hits_window(offset: int, limit: int) -> tuple[int, int]:
    if offset < 0:
        raise HTTPException(status_code=400, detail="offset must be >= 0")
    if limit < 1:
        raise HTTPException(status_code=400, detail="limit must be >= 1")
    if limit > _HITS_LIMIT_MAX:
        limit = _HITS_LIMIT_MAX
    return offset, limit


def _context_radius(context: str) -> int:
    key = (context or "").strip().lower()
    radius = _CONTEXT_RADIUS.get(key)
    if radius is None:
        raise HTTPException(status_code=400, detail="context must be short, medium, or long")
    return radius


def _open_document(root_id: str, rel: str, project: str | None) -> tuple[Path, Path]:
    """Sandbox root_id/rel the same way the other document routes do."""
    try:
        root = Path(documents.get_root(root_id, project=project)["path"]).expanduser()
        path = resolve_under_root(root, rel)
    except (KeyError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except PathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not path.is_file():
        raise HTTPException(status_code=404, detail="file not found")
    return root, path


def _indexed_text(path: Path, root: Path) -> str:
    """Cached visible text, or an on-demand extract queued for the text index."""
    from lhr.text_index import lookup_text, schedule_save

    cached = lookup_text(path)
    if cached is not None:
        return cached
    text = extract_search_text(path, root=root)
    schedule_save(path, text)
    return text


def _compile_query(q: str, use_regex: bool, match_case: bool, whole_word: bool):
    try:
        return build_query_pattern(q, use_regex, match_case, whole_word)
    except re.error as exc:
        raise HTTPException(status_code=400, detail=f"invalid regular expression: {exc}") from exc


def _hit_row(
    corpus: str,
    index: int,
    start: int,
    end: int,
    radius: int,
    *,
    page: int | None = None,
    page_index: int | None = None,
) -> dict:
    before, after = clip_context(corpus, start, end, radius)
    row = {
        "index": index,
        "before": before,
        "match": display_match(corpus[start:end]),
        "after": after,
    }
    if page is not None:
        row["page"] = page
        row["page_index"] = 0 if page_index is None else page_index
    return row


@router.get("/api/hits")
def list_hits(
    root_id: str = Query(),
    rel: str = Query(),
    q: str = Query(default=""),
    use_regex: bool = Query(default=False),
    match_case: bool = Query(default=False),
    whole_word: bool = Query(default=False),
    context: str = Query(default="medium"),
    offset: int = Query(default=0),
    limit: int = Query(default=_HITS_LIMIT_DEFAULT),
    project: str | None = Query(default=None),
) -> dict:
    """Hit list for one file. ``limit`` above 200 is clamped to 200."""
    offset, limit = _hits_window(offset, limit)
    radius = _context_radius(context)
    root, path = _open_document(root_id, rel, project)
    pat = _compile_query(q, use_regex, match_case, whole_word)
    if pat is None:
        return {"total": 0, "hits": [], "capped": False}
    text = _indexed_text(path, root)
    corpus, spans, capped = cached_query_spans(
        path,
        text,
        pat,
        q,
        use_regex=use_regex,
        match_case=match_case,
        whole_word=whole_word,
    )
    with_page = path.suffix.lower() in PDF_SUFFIXES
    page_end = min(len(spans), offset + limit)
    places = pdf_hit_places(corpus, spans[:page_end]) if with_page else []
    hits = []
    for index in range(offset, page_end):
        start, end = spans[index]
        page = places[index][0] if with_page else None
        page_index = places[index][1] if with_page else None
        hits.append(
            _hit_row(
                corpus,
                index,
                start,
                end,
                radius,
                page=page,
                page_index=page_index,
            )
        )
    return {"total": len(spans), "hits": hits, "capped": capped}


@router.get("/api/hits/{index}/paragraph")
def hit_paragraph(
    index: int,
    root_id: str = Query(),
    rel: str = Query(),
    q: str = Query(default=""),
    use_regex: bool = Query(default=False),
    match_case: bool = Query(default=False),
    whole_word: bool = Query(default=False),
    project: str | None = Query(default=None),
) -> dict:
    """The line or paragraph around hit ``index``. 404 when ``index`` is past the end."""
    root, path = _open_document(root_id, rel, project)
    pat = _compile_query(q, use_regex, match_case, whole_word)
    if pat is None or index < 0:
        raise HTTPException(status_code=404, detail="hit not found")
    text = _indexed_text(path, root)
    corpus, spans, _capped = cached_query_spans(
        path,
        text,
        pat,
        q,
        use_regex=use_regex,
        match_case=match_case,
        whole_word=whole_word,
    )
    if index >= len(spans):
        raise HTTPException(status_code=404, detail="hit not found")
    start, end = spans[index]
    paragraph, match_start, match_end = paragraph_span(
        corpus, start, end, mode=paragraph_mode(path)
    )
    body: dict = {"index": index}
    if path.suffix.lower() in PDF_SUFFIXES:
        page, page_index = pdf_hit_places(corpus, spans[: index + 1])[index]
        body["page"] = page
        body["page_index"] = page_index
    body["paragraph"] = paragraph
    body["match_start"] = match_start
    body["match_end"] = match_end
    return body


class LaunchBody(BaseModel):
    root_id: str
    rel: str


@router.post("/api/documents/launch")
def launch_document(body: LaunchBody, project: str | None = Query(default=None)) -> dict:
    try:
        path = documents.resolve_document(body.root_id, body.rel, project=project)
    except (KeyError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except PathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not path.is_file():
        raise HTTPException(status_code=404, detail="file not found")
    try:
        documents.launch_in_default_app(path)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="could not launch file") from exc
    return {"ok": True}


class RevealBody(BaseModel):
    root_id: str
    rel: str = ""


@router.post("/api/documents/reveal")
def reveal_document(body: RevealBody, project: str | None = Query(default=None)) -> dict:
    try:
        if not body.rel.strip():
            path = documents.root_dir(body.root_id, project=project)
        else:
            path = documents.resolve_document(body.root_id, body.rel, project=project)
    except (KeyError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except PathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not path.exists():
        raise HTTPException(status_code=404, detail="path not found")
    try:
        documents.reveal_in_explorer(path)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="could not open the folder") from exc
    return {"ok": True}


@router.get("/view/{root_id}/{rel_path:path}")
def view_file(root_id: str, rel_path: str, project: str | None = Query(default=None)):
    rel = unquote(rel_path or "")
    try:
        path = documents.resolve_document(root_id, rel, project=project)
    except (KeyError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except PathEscapeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if not path.is_file():
        raise HTTPException(status_code=404, detail="file not found")

    suffix = path.suffix.lower()
    if suffix in MARKDOWN_SUFFIXES:
        from lhr.md_view import markdown_to_html_page

        try:
            raw = path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            raise HTTPException(status_code=404, detail="file not found") from exc
        return HTMLResponse(markdown_to_html_page(path.name, raw))

    if suffix in DOCX_SUFFIXES:
        from lhr.docx_view import docx_to_html_page

        return HTMLResponse(docx_to_html_page(path.name, path))

    media, _enc = mimetypes.guess_type(str(path))
    if suffix in HTML_SUFFIXES:
        # No filename= — Edge blocks iframe documents with Content-Disposition filename
        # ("This page has been blocked by Microsoft Edge"), so in-page search sees no text.
        return FileResponse(
            path,
            media_type="text/html; charset=utf-8",
            headers={"Content-Disposition": "inline"},
        )
    if suffix in PDF_SUFFIXES:
        return FileResponse(
            path,
            media_type="application/pdf",
            headers={"Content-Disposition": "inline"},
        )
    if suffix in EXTRA_SUFFIXES:
        from lhr.extra_view import render_extra

        return HTMLResponse(render_extra(path))
    return FileResponse(
        path,
        media_type=media or "application/octet-stream",
        content_disposition_type="inline",
    )
