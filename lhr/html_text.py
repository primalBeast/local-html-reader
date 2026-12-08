"""Extract searchable document text (page body, including collapsed sections)."""

from __future__ import annotations

from html.parser import HTMLParser

SKIP_TAGS = frozenset({"script", "style", "noscript", "template", "head"})
HEAD_CHILD_TAGS = frozenset({"title", "meta", "link", "base", "style", "script", "noscript", "template"})
VOID_TAGS = frozenset(
    {
        "area",
        "base",
        "br",
        "col",
        "embed",
        "hr",
        "img",
        "input",
        "link",
        "meta",
        "param",
        "source",
        "track",
        "wbr",
    }
)
# Block boxes and table structure. A line break here keeps adjacent blocks from
# gluing ("ab") and gives hit context a paragraph boundary.
BLOCK_TAGS = frozenset(
    {
        "address",
        "article",
        "aside",
        "blockquote",
        "caption",
        "center",
        "colgroup",
        "dd",
        "details",
        "dialog",
        "dir",
        "div",
        "dl",
        "dt",
        "fieldset",
        "figcaption",
        "figure",
        "footer",
        "form",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "header",
        "hgroup",
        "li",
        "main",
        "menu",
        "nav",
        "ol",
        "p",
        "pre",
        "search",
        "section",
        "summary",
        "table",
        "tbody",
        "td",
        "tfoot",
        "th",
        "thead",
        "tr",
        "ul",
    }
)
_BREAK_TAGS = frozenset({"br", "hr"})


def _is_inert_hidden(tag: str, attrs: list[tuple[str, str | None]]) -> bool:
    """True for non-collapsible hidden nodes (not CSS-collapsed sections)."""
    ad = {k.lower(): (v or "") for k, v in attrs}
    if tag == "input" and ad.get("type", "").lower() == "hidden":
        return True
    if "hidden" in ad:
        return True
    if ad.get("aria-hidden", "").lower() == "true":
        return True
    return False


class VisibleTextParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._stack: list[tuple[str, bool, bool]] = []
        self.chunks: list[str] = []

    def _blocked(self) -> bool:
        return any(skip or hid for _tag, skip, hid in self._stack)

    def _in_head(self) -> bool:
        return any(name == "head" and skip for name, skip, _hid in self._stack)

    def _pop_tag(self, tag: str) -> None:
        for i in range(len(self._stack) - 1, -1, -1):
            if self._stack[i][0] == tag:
                del self._stack[i:]
                return

    def _ends_with_break(self) -> bool:
        """True when there is no content yet, or the buffer already ends on a new line."""
        for chunk in reversed(self.chunks):
            stripped = chunk.rstrip(" \t")
            if not stripped:
                continue
            return stripped.endswith("\n")
        return True

    def _break(self) -> None:
        """One line break. Nested blocks and repeated <br> do not stack blank lines."""
        if self._blocked() or self._ends_with_break():
            return
        self.chunks.append("\n")

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        # Browsers close <head> when body content starts. Without this, an
        # unclosed </head> makes every later text node look like head content.
        if self._in_head() and tag not in HEAD_CHILD_TAGS and tag not in {"html", "head"}:
            self._pop_tag("head")
        if tag in VOID_TAGS:
            if tag in _BREAK_TAGS:
                self._break()
            return
        if tag in BLOCK_TAGS:
            self._break()
        skip = tag in SKIP_TAGS
        hid = _is_inert_hidden(tag, attrs)
        self._stack.append((tag, skip, hid))

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        for i in range(len(self._stack) - 1, -1, -1):
            if self._stack[i][0] == tag:
                del self._stack[i:]
                break
        if tag in BLOCK_TAGS:
            self._break()

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if tag in _BREAK_TAGS or tag in BLOCK_TAGS:
            self._break()

    def handle_data(self, data: str) -> None:
        if data and not self._blocked():
            self.chunks.append(data)

    def handle_comment(self, _data: str) -> None:
        return


def _normalize_breaks(text: str) -> str:
    """At most one blank line. Whitespace-only lines count as blank."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = text.split("\n")
    cleaned: list[str] = []
    blank_run = 0
    for line in lines:
        if not line.strip(" \t"):
            blank_run += 1
            if blank_run <= 1:
                cleaned.append("")
            continue
        blank_run = 0
        cleaned.append(line)
    return "\n".join(cleaned)


def html_visible_text(raw: str, html_path: object | None = None, root: object | None = None) -> str:
    """Body text including collapsed/disclosure sections; not scripts, tags, or comments.

    Block tags and <br> insert a line break so adjacent blocks stay apart.
    """
    parser = VisibleTextParser()
    try:
        parser.feed(raw)
        parser.close()
    except Exception:
        return ""
    return _normalize_breaks("".join(parser.chunks))
