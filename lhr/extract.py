"""Plain-text extraction for search across the document types the reader opens."""

from __future__ import annotations

import html as html_lib
import logging
import re
from pathlib import Path

from lhr.extra_view import EXTRA_SUFFIXES, PLAIN_BYTE_SUFFIXES, extract_extra_text
from lhr.html_text import html_visible_text
from lhr.limits import MATCH_CAP as _MATCH_CAP
from lhr.limits import SEARCH_BYTES as MAX_SEARCH_BYTES

logger = logging.getLogger("lhr.extract")

HTML_SUFFIXES = {".html", ".htm", ".xhtml"}
MARKDOWN_SUFFIXES = {".md", ".markdown"}
PDF_SUFFIXES = {".pdf"}
DOCX_SUFFIXES = {".docx", ".dotx"}
DOC_SUFFIXES = HTML_SUFFIXES | MARKDOWN_SUFFIXES | PDF_SUFFIXES | DOCX_SUFFIXES | EXTRA_SUFFIXES

# Drop scripts, styles, comments, and tags so a literal can still match text split by markup.
_MARKUP_RE = re.compile(
    rb"(?is)<(script|style|noscript|template)\b[^>]*>.*?</\1>|<!--.*?-->|<[^>]+>"
)
# PDF text extractors often emit "0 4 4 1 4 7 J" for "044147J". Only those
# single-character runs are collapsed — not newlines between real tokens.
_GLYPH_RUN = re.compile(r"(?<!\w)(?:\w[ \t\r\n]+){1,}\w(?!\w)")


def _collapse_glyph_spaces(text: str) -> str:
    return _GLYPH_RUN.sub(lambda m: re.sub(r"[ \t\r\n]+", "", m.group(0)), text)


def text_matches_query(
    text: str,
    needle: str,
    *,
    regex: bool = False,
    match_case: bool = False,
    whole_word: bool = False,
) -> bool:
    """Match needle in extracted document text."""
    raw = (needle or "").strip()
    if not raw:
        return True
    return (
        count_text_matches(
            text,
            raw,
            regex=regex,
            match_case=match_case,
            whole_word=whole_word,
        )
        > 0
    )


def build_query_pattern(
    q: str,
    use_regex: bool = False,
    match_case: bool = False,
    whole_word: bool = False,
) -> re.Pattern[str] | None:
    """Compile a search the same way counting and hit listing do.

    None means the query is empty. A bad regular expression raises ``re.error``.
    """
    raw = (q or "").strip()
    if not raw:
        return None
    flags = re.UNICODE
    if not match_case:
        flags |= re.IGNORECASE
    if use_regex:
        # Same as the right pane: "." does not cross line breaks.
        source = _js_dot(raw)
    else:
        source = re.escape(raw)
    if whole_word:
        # Letters, digits, and underscore — same boundary as the right pane.
        source = rf"(?<!\w)(?:{source})(?!\w)"
    return re.compile(source, flags)


def count_text_matches(
    text: str,
    needle: str,
    *,
    regex: bool = False,
    match_case: bool = False,
    whole_word: bool = False,
) -> int:
    """How many times the query occurs, using the same rules as a hit."""
    try:
        pat = build_query_pattern(
            needle,
            use_regex=regex,
            match_case=match_case,
            whole_word=whole_word,
        )
    except re.error:
        return 0
    if pat is None:
        return 0
    return count_query_matches(
        text,
        pat,
        regex=regex,
        whole_word=whole_word,
    )


def _js_dot(pattern: str) -> str:
    """Unescaped "." skips \\n, \\r, U+2028, and U+2029, matching the right pane."""
    dot = "[^\\n\\r\u2028\u2029]"
    out: list[str] = []
    i = 0
    n = len(pattern)
    in_class = False
    while i < n:
        ch = pattern[i]
        if ch == "\\" and i + 1 < n:
            out.append(pattern[i : i + 2])
            i += 2
            continue
        if ch == "[" and not in_class:
            in_class = True
            out.append(ch)
            i += 1
            if i < n and pattern[i] == "^":
                out.append("^")
                i += 1
            if i < n and pattern[i] == "]":
                out.append("]")
                i += 1
            continue
        if ch == "]" and in_class:
            in_class = False
            out.append(ch)
            i += 1
            continue
        if ch == "." and not in_class:
            out.append(dot)
            i += 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def count_query_matches(
    text: str,
    pat: re.Pattern[str],
    *,
    regex: bool,
    whole_word: bool,
) -> int:
    """How many times the query occurs, using the same rules as a hit."""
    count = _count_pattern(pat, text)
    if count or whole_word or regex:
        return count
    # PDF extractors sometimes emit "0 4 4 1 4 7 J" for a word the viewer shows
    # as "044147J". Only use that collapsed text when the plain text has no hit,
    # so a normal literal count stays the same as the open document.
    collapsed = _collapse_glyph_spaces(text)
    if collapsed == text:
        return 0
    return _count_pattern(pat, collapsed)


def _has_nonempty_match(pat: re.Pattern[str], text: str) -> bool:
    for match in pat.finditer(text):
        if match.end() != match.start():
            return True
    return False


def query_corpus(text: str, pat: re.Pattern[str], *, regex: bool, whole_word: bool) -> str:
    """The string hits are listed in. Same branch as ``count_query_matches``."""
    if regex or whole_word:
        return text
    if _has_nonempty_match(pat, text):
        return text
    collapsed = _collapse_glyph_spaces(text)
    if collapsed == text:
        return text
    return collapsed


def query_spans(
    text: str,
    pat: re.Pattern[str],
    *,
    regex: bool,
    whole_word: bool,
) -> tuple[str, list[tuple[int, int]]]:
    """Non-empty match spans in the same corpus, and with the same cap, as the count."""
    corpus = query_corpus(text, pat, regex=regex, whole_word=whole_word)
    spans: list[tuple[int, int]] = []
    for match in pat.finditer(corpus):
        if match.end() == match.start():
            continue
        spans.append((match.start(), match.end()))
        if len(spans) >= _MATCH_CAP:
            break
    return corpus, spans


# Shown match text. Longer hits keep the start and mark the cut.
MATCH_PREVIEW_CHARS = 120
_ELLIPSIS = "…"
# A paragraph wider than this is cut down around the hit.
PARAGRAPH_CHARS = 4000
_WORD_CHAR = re.compile(r"\w", re.UNICODE)
_PARA_BREAKS = frozenset("\n\r\f\u2028\u2029")


def display_match(text: str) -> str:
    """Match text for a hit row, capped at ``MATCH_PREVIEW_CHARS``."""
    if len(text) <= MATCH_PREVIEW_CHARS:
        return text
    return text[: MATCH_PREVIEW_CHARS - 1] + _ELLIPSIS


def _is_word_char(ch: str) -> bool:
    return _WORD_CHAR.fullmatch(ch) is not None


def _clip_before(text: str, start: int, radius: int) -> str:
    begin = max(0, start - radius)
    cut_mid_word = (
        begin > 0
        and begin < start
        and _is_word_char(text[begin])
        and _is_word_char(text[begin - 1])
    )
    if cut_mid_word:
        i = begin
        while i < start and _is_word_char(text[i]):
            i += 1
        if i < start:
            begin = i
    return text[begin:start]


def _clip_after(text: str, end: int, radius: int) -> str:
    stop = min(len(text), end + radius)
    cut_mid_word = (
        stop < len(text)
        and stop > end
        and _is_word_char(text[stop - 1])
        and _is_word_char(text[stop])
    )
    if cut_mid_word:
        i = stop
        while i > end and _is_word_char(text[i - 1]):
            i -= 1
        if i > end:
            stop = i
    return text[end:stop]


def clip_context(text: str, start: int, end: int, radius: int) -> tuple[str, str]:
    """Characters on each side of a hit, pulled back to a word boundary when one was cut."""
    return _clip_before(text, start, radius), _clip_after(text, end, radius)


def page_at(text: str, offset: int) -> int:
    """1-based page from form feeds inserted between PDF pages."""
    if offset < 0:
        offset = 0
    if offset > len(text):
        offset = len(text)
    return text.count("\f", 0, offset) + 1


def _trim_paragraph(
    paragraph: str,
    match_start: int,
    match_end: int,
    limit: int,
) -> tuple[str, int, int]:
    match_len = max(0, match_end - match_start)
    if match_len >= limit:
        return paragraph[match_start : match_start + limit], 0, limit
    extra = limit - match_len
    left = match_start - extra // 2
    if left < 0:
        left = 0
    right = left + limit
    if right > len(paragraph):
        right = len(paragraph)
        left = max(0, right - limit)
    if left > match_start:
        left = match_start
    if right < match_end:
        right = match_end
        left = max(0, right - limit)
    chunk = paragraph[left:right]
    return chunk, match_start - left, match_end - left


def paragraph_span(
    text: str,
    start: int,
    end: int,
    *,
    limit: int = PARAGRAPH_CHARS,
) -> tuple[str, int, int]:
    """Text between line breaks or page breaks around ``[start, end)``.

    Returns ``(paragraph, match_start, match_end)`` with an exclusive end.
    A paragraph longer than ``limit`` is cut to that many characters around the hit.
    """
    if start < 0:
        start = 0
    if end < start:
        end = start
    if start > len(text):
        start = len(text)
    if end > len(text):
        end = len(text)
    left = start
    while left > 0 and text[left - 1] not in _PARA_BREAKS:
        left -= 1
    right = end
    while right < len(text) and text[right] not in _PARA_BREAKS:
        right += 1
    paragraph = text[left:right]
    match_start = start - left
    match_end = end - left
    if len(paragraph) <= limit:
        return paragraph, match_start, match_end
    return _trim_paragraph(paragraph, match_start, match_end, limit)


def _count_pattern(pat: re.Pattern[str], text: str) -> int:
    count = 0
    for match in pat.finditer(text):
        if match.end() == match.start():
            continue
        count += 1
        if count >= _MATCH_CAP:
            return _MATCH_CAP
    return count


def literal_might_match(path: Path, needle: str, *, match_case: bool = False) -> bool:
    """False only when a literal needle cannot be in this text-bearing file.

    PDF, Word, RTF, and zip-based formats stay True: their text is not the raw bytes.
    Large HTML is checked for the contiguous needle only. Smaller HTML also allows the needle
    to be split by tags.
    """
    raw = (needle or "").strip()
    if not raw or not raw.isascii():
        return True
    suffix = path.suffix.lower()
    searchable = HTML_SUFFIXES | MARKDOWN_SUFFIXES | PLAIN_BYTE_SUFFIXES
    if suffix not in searchable:
        return True
    try:
        size = path.stat().st_size
    except OSError:
        return False
    if size > MAX_SEARCH_BYTES:
        return False
    try:
        data = path.read_bytes()
    except OSError:
        return False
    flags = 0 if match_case else re.IGNORECASE
    if re.search(re.escape(raw).encode("ascii", errors="ignore"), data, flags):
        return True
    if suffix not in HTML_SUFFIXES or size > 4 * 1024 * 1024:
        return False
    stripped = _MARKUP_RE.sub(b"", data)
    if re.search(re.escape(raw).encode("ascii", errors="ignore"), stripped, flags):
        return True
    if b"&" not in stripped:
        return False
    decoded = html_lib.unescape(stripped.decode("utf-8", errors="replace"))
    probe = raw if match_case else raw.lower()
    if not match_case:
        decoded = decoded.lower()
    return probe in decoded or probe in "".join(decoded.split())


def extract_search_text(path: Path, *, root: Path | None = None, max_bytes: int = MAX_SEARCH_BYTES) -> str:
    suffix = path.suffix.lower()
    if suffix in HTML_SUFFIXES:
        try:
            size = path.stat().st_size
        except OSError:
            return ""
        if size > max_bytes:
            return ""
        try:
            raw = path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""
        return html_visible_text(raw, html_path=path, root=root)
    if suffix in MARKDOWN_SUFFIXES:
        try:
            size = path.stat().st_size
        except OSError:
            return ""
        if size > max_bytes:
            return ""
        try:
            return path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""
    if suffix in PDF_SUFFIXES:
        return _pdf_text(path, max_bytes=max_bytes)
    if suffix in DOCX_SUFFIXES:
        return _docx_text(path, max_bytes=max_bytes)
    if suffix in EXTRA_SUFFIXES:
        return extract_extra_text(path, max_bytes=max_bytes)
    return ""


def _pdf_text(path: Path, *, max_bytes: int) -> str:
    try:
        size = path.stat().st_size
    except OSError:
        return ""
    if size > max_bytes:
        return ""
    text = _pdf_text_pdfium(path)
    if text.strip():
        return text
    return _pdf_text_pypdf(path)


def _pdf_text_pdfium(path: Path) -> str:
    """Visible page text, using the same PDFium engine family as the viewer."""
    try:
        import pypdfium2 as pdfium
    except ImportError:
        return ""
    pdf = None
    try:
        try:
            pdf = pdfium.PdfDocument(str(path))
        except Exception:
            pdf = pdfium.PdfDocument(str(path), password="")
        parts: list[str] = []
        for index in range(len(pdf)):
            page = pdf[index]
            try:
                textpage = page.get_textpage()
                try:
                    parts.append(textpage.get_text_bounded() or "")
                finally:
                    textpage.close()
            finally:
                page.close()
        return "\f".join(parts)
    except Exception:
        logger.debug("PDFium extract failed for %s", path, exc_info=True)
        return ""
    finally:
        if pdf is not None:
            pdf.close()


def _pdf_text_pypdf(path: Path) -> str:
    try:
        from pypdf import PdfReader
        from pypdf.errors import DependencyError
    except ImportError:
        return ""
    try:
        reader = PdfReader(str(path), strict=False)
        if getattr(reader, "is_encrypted", False):
            try:
                reader.decrypt("")
            except DependencyError:
                logger.warning("PDF %s is encrypted; cryptography is required to search it", path)
                return ""
            except Exception:
                logger.debug("Could not decrypt PDF %s", path, exc_info=True)
                return ""
        parts: list[str] = []
        for page in reader.pages:
            try:
                chunks: list[str] = []

                def visitor(text: str, _cm: object, _tm: object, _font: object, _size: object) -> None:
                    if text:
                        chunks.append(text)

                page.extract_text(visitor_text=visitor) or ""
                parts.append("".join(chunks) or page.extract_text() or "")
            except DependencyError:
                logger.warning("PDF %s needs cryptography to extract text", path)
                return ""
            except Exception:
                continue
        return "\f".join(parts)
    except Exception:
        logger.debug("PDF extract failed for %s", path, exc_info=True)
        return ""


def _docx_text(path: Path, *, max_bytes: int) -> str:
    try:
        size = path.stat().st_size
    except OSError:
        return ""
    if size > max_bytes:
        return ""
    try:
        import mammoth
    except ImportError:
        return ""
    try:
        with path.open("rb") as fh:
            return mammoth.extract_raw_text(fh).value or ""
    except Exception:
        logger.debug("DOCX extract failed for %s", path, exc_info=True)
        return ""
