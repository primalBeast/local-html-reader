"""Extract searchable document text (page body, including collapsed sections)."""

from __future__ import annotations

import re
from html.parser import HTMLParser

# Outside <pre>, a browser collapses these runs to one space. Newlines in the
# paragraph then come only from block tags or <br>.
_WS_RUN = re.compile(r"[ \t\n\r\f]+")
# A single <br> is a line inside the paragraph, not a paragraph break.
_SOFT_BREAK = "\u2028"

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

    def _in_pre(self) -> bool:
        return any(name == "pre" for name, _skip, _hid in self._stack)

    def _tail(self) -> str:
        """A few trailing characters, with spaces and tabs removed."""
        acc: list[str] = []
        size = 0
        for chunk in reversed(self.chunks):
            acc.append(chunk)
            size += len(chunk)
            if size >= 8:
                break
        return "".join(reversed(acc)).rstrip(" \t")

    def _ends_with_break(self) -> bool:
        """True when a block break would not change the text.

        No content yet counts as a break, so the extract does not start with a
        newline. One hard newline is enough for a block tag. A soft break from
        a single <br> does not count: a second <br> still has to make a blank line.
        """
        tail = self._tail()
        if not tail:
            return True
        return tail.endswith("\n")

    def _ends_with_blank(self) -> bool:
        return self._tail().endswith("\n\n")

    def _ends_with_space(self) -> bool:
        for chunk in reversed(self.chunks):
            if chunk:
                return chunk[-1] in " \t"
        return False

    def _break(self) -> None:
        """Hard line break from a block tag or <hr>. Nested blocks do not stack."""
        if self._blocked() or self._ends_with_break():
            return
        self.chunks.append("\n")

    def _strip_trailing_soft(self) -> None:
        """Remove one trailing <br> and any spaces that followed it."""
        while self.chunks:
            trimmed = self.chunks[-1].rstrip(" \t")
            if not trimmed:
                self.chunks.pop()
                continue
            if trimmed.endswith(_SOFT_BREAK):
                kept = trimmed[: -len(_SOFT_BREAK)]
                if kept:
                    self.chunks[-1] = kept
                else:
                    self.chunks.pop()
            return

    def _break_br(self) -> None:
        """One <br> stays inside the paragraph. <br><br> is a blank line."""
        if self._blocked() or self._ends_with_blank():
            return
        tail = self._tail()
        if tail.endswith(_SOFT_BREAK):
            self._strip_trailing_soft()
            self.chunks.append("\n\n")
            return
        if tail.endswith("\n"):
            self.chunks.append("\n")
            return
        self.chunks.append(_SOFT_BREAK)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        # Browsers close <head> when body content starts. Without this, an
        # unclosed </head> makes every later text node look like head content.
        if self._in_head() and tag not in HEAD_CHILD_TAGS and tag not in {"html", "head"}:
            self._pop_tag("head")
        if tag in VOID_TAGS:
            if tag == "br":
                self._break_br()
            elif tag in _BREAK_TAGS:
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
        if tag == "br":
            self._break_br()
        elif tag in _BREAK_TAGS or tag in BLOCK_TAGS:
            self._break()

    def handle_data(self, data: str) -> None:
        if not data or self._blocked():
            return
        if not self._in_pre():
            # One space, including where two text nodes meet. A browser does that.
            data = _WS_RUN.sub(" ", data)
            if data[:1] == " " and self._ends_with_space():
                data = data[1:]
        if data:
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

    Outside <pre>, whitespace runs collapse to one space, the way a browser lays
    out a paragraph. Block tags insert one hard line break. A single <br> stays
    inside the paragraph; <br><br> is a blank line.
    """
    parser = VisibleTextParser()
    try:
        parser.feed(raw)
        parser.close()
    except Exception:
        return ""
    return _normalize_breaks("".join(parser.chunks))
