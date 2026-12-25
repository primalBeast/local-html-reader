"""Folder path check and native folder picker."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from lhr.folder_dialog import browse_directory
from lhr.folders import inspect_folder

router = APIRouter(prefix="/api", tags=["folders"])


class FolderValidateBody(BaseModel):
    path: str = ""


class FolderBrowseBody(BaseModel):
    initial: str = ""


def _seed_directory(raw: str) -> str | None:
    """Initial directory for the picker, only when the text is already a folder."""
    info = inspect_folder(raw)
    if not info.get("valid"):
        return None
    resolved = info.get("resolved")
    return str(resolved) if resolved else None


@router.post("/validate-folder")
def validate_folder(body: FolderValidateBody) -> dict[str, Any]:
    return inspect_folder(body.path)


@router.post("/browse-folder")
def browse_folder(body: FolderBrowseBody) -> dict[str, Any]:
    return browse_directory(_seed_directory(body.initial))
