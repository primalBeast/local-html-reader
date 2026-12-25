"""Normalize and check a folder path the user typed or picked."""

from __future__ import annotations

from pathlib import Path
from typing import Any


def normalize_folder_input(raw: str | None) -> str:
    """Strip whitespace and one pair of surrounding quotes.

    Root paths already go through ``strip`` and ``Path.expanduser``. Quotes are
    removed here so a path copied as ``"D:\\Docs"`` matches that same folder.
    ``~`` is expanded by the caller via ``Path.expanduser``.
    """
    text = (raw or "").strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        text = text[1:-1].strip()
    return text


def inspect_folder(raw: str | None) -> dict[str, Any]:
    """Classify a folder path without raising.

    Empty input is not a server error. An existing directory is valid. A file,
    a missing path, and a path that cannot be read are not.
    """
    text = normalize_folder_input(raw)
    if not text:
        return {"valid": False, "exists": False, "is_dir": False, "reason": "empty"}
    try:
        path = Path(text).expanduser()
    except (OSError, ValueError):
        return {"valid": False, "exists": False, "is_dir": False, "reason": "Folder not found"}
    if not path.is_absolute():
        return {
            "valid": False,
            "exists": False,
            "is_dir": False,
            "reason": "Path must be an absolute folder path",
        }
    try:
        is_dir = path.is_dir()
        is_file = path.is_file()
    except OSError:
        return {"valid": False, "exists": False, "is_dir": False, "reason": "Folder not found"}
    if is_dir:
        try:
            resolved = str(path.resolve())
        except OSError:
            resolved = str(path)
        return {"valid": True, "exists": True, "is_dir": True, "resolved": resolved}
    if is_file:
        return {
            "valid": False,
            "exists": True,
            "is_dir": False,
            "reason": "Path is a file, not a folder",
        }
    return {"valid": False, "exists": False, "is_dir": False, "reason": "Folder not found"}
