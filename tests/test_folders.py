"""Folder validation and the native folder-picker endpoint."""

from __future__ import annotations

import os
import sys
import threading
import time
import types
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from lhr import folder_dialog


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setenv("LHR_DATA_DIR", str(data))

    from lhr.config import AppConfig, set_config
    from lhr.settings import ensure_data_layout

    set_config(AppConfig(data_dir=data, host="127.0.0.1", port=8766))
    ensure_data_layout()

    from lhr.app import create_app

    with TestClient(create_app()) as test_client:
        yield test_client


def test_validate_folder_directory_file_missing_and_blank(client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    folder = tmp_path / "docs"
    folder.mkdir()
    notes = tmp_path / "notes.txt"
    notes.write_text("hello", encoding="utf-8")

    found = client.post("/api/validate-folder", json={"path": str(folder)})
    assert found.status_code == 200
    assert found.json() == {
        "valid": True,
        "exists": True,
        "is_dir": True,
        "resolved": str(folder.resolve()),
    }

    quoted = client.post("/api/validate-folder", json={"path": f'"{folder}"'})
    assert quoted.json()["valid"] is True
    assert quoted.json()["resolved"] == str(folder.resolve())

    as_file = client.post("/api/validate-folder", json={"path": str(notes)})
    assert as_file.json() == {
        "valid": False,
        "exists": True,
        "is_dir": False,
        "reason": "Path is a file, not a folder",
    }

    missing = client.post("/api/validate-folder", json={"path": str(tmp_path / "no-such-folder")})
    assert missing.json() == {
        "valid": False,
        "exists": False,
        "is_dir": False,
        "reason": "Folder not found",
    }

    blank = client.post("/api/validate-folder", json={"path": "  \t "})
    assert blank.json() == {"valid": False, "exists": False, "is_dir": False, "reason": "empty"}

    relative = client.post("/api/validate-folder", json={"path": "docs"})
    assert relative.json()["valid"] is False
    assert relative.json()["reason"] == "Path must be an absolute folder path"

    home = tmp_path / "home"
    (home / "docs").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    tilde = client.post("/api/validate-folder", json={"path": "~/docs"})
    assert tilde.json()["valid"] is True
    assert tilde.json()["resolved"] == str((home / "docs").resolve())


def test_quoted_folder_is_accepted_when_creating_a_project(client: TestClient, tmp_path: Path):
    created = client.post("/api/projects", json={"name": "Quoted", "path": f'"{tmp_path}"'})
    assert created.status_code == 201
    assert created.json()["folders"][0]["path"] == str(tmp_path.resolve())


def test_browse_folder_seeds_a_valid_directory_and_returns_the_choice(client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    seen: dict[str, str | None] = {}

    def fake(initial: str | None) -> dict[str, str | bool]:
        seen["initial"] = initial
        return {"cancelled": False, "path": str(tmp_path), "reason": ""}

    monkeypatch.setattr("lhr.api.folders.browse_directory", fake)
    missing = client.post("/api/browse-folder", json={"initial": str(tmp_path / "missing")})
    assert missing.status_code == 200
    assert seen["initial"] is None

    notes = tmp_path / "notes.txt"
    notes.write_text("x", encoding="utf-8")
    client.post("/api/browse-folder", json={"initial": str(notes)})
    assert seen["initial"] is None

    chosen = client.post("/api/browse-folder", json={"initial": f'"{tmp_path}"'})
    assert chosen.json() == {"cancelled": False, "path": str(tmp_path), "reason": ""}
    assert seen["initial"] == str(tmp_path.resolve())


def test_browse_folder_reports_a_missing_desktop(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(folder_dialog, "desktop_available", lambda: False)
    monkeypatch.setattr(folder_dialog, "_webview_window", lambda: None)
    body = client.post("/api/browse-folder", json={"initial": ""})
    assert body.status_code == 200
    payload = body.json()
    assert payload["cancelled"] is True
    assert payload["path"] == ""
    assert "not available" in payload["reason"].lower()


def test_browse_directory_without_a_desktop(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("DISPLAY", raising=False)
    monkeypatch.delenv("WAYLAND_DISPLAY", raising=False)
    monkeypatch.setattr(folder_dialog.sys, "platform", "linux")
    monkeypatch.setattr(folder_dialog, "_webview_window", lambda: None)
    result = folder_dialog.browse_directory("/tmp")
    assert result == {
        "cancelled": True,
        "path": "",
        "reason": "Folder picker is not available",
    }


def test_browse_directory_uses_the_webview_dialog_when_one_is_open(monkeypatch: pytest.MonkeyPatch):
    calls: dict[str, object] = {}

    class Window:
        def create_file_dialog(self, kind: int, directory: str = "") -> tuple[str, ...]:
            calls["kind"] = kind
            calls["directory"] = directory
            return ("D:\\Docs",)

    monkeypatch.setattr(folder_dialog, "_webview_window", lambda: Window())
    result = folder_dialog.browse_directory("D:\\Docs")
    assert result == {"cancelled": False, "path": "D:\\Docs", "reason": ""}
    assert calls["directory"] == "D:\\Docs"

    class Cancelled:
        def create_file_dialog(self, kind: int, directory: str = "") -> None:
            return None

    monkeypatch.setattr(folder_dialog, "_webview_window", lambda: Cancelled())
    cancelled = folder_dialog.browse_directory(None)
    assert cancelled == {"cancelled": True, "path": "", "reason": ""}


def test_browse_directory_runs_one_dialog_at_a_time(monkeypatch: pytest.MonkeyPatch):
    entered = threading.Event()
    release = threading.Event()
    calls: list[str | None] = []

    def fake(initial: str | None) -> str:
        calls.append(initial)
        entered.set()
        assert release.wait(2)
        return "D:\\docs"

    monkeypatch.setattr(folder_dialog, "_pick", fake)
    first = threading.Thread(target=lambda: folder_dialog.browse_directory("D:\\docs"))
    first.start()
    assert entered.wait(2)

    def run_second() -> None:
        folder_dialog.browse_directory(None)

    second = threading.Thread(target=run_second)
    second.start()
    time.sleep(0.05)
    assert calls == ["D:\\docs"]
    release.set()
    first.join(2)
    second.join(2)
    assert calls == ["D:\\docs", None]


def test_browse_directory_normalizes_a_non_empty_path(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(folder_dialog, "_pick", lambda initial: "D:/Docs/html")
    result = folder_dialog.browse_directory("D:/Docs")
    assert result == {
        "cancelled": False,
        "path": os.path.normpath("D:/Docs/html"),
        "reason": "",
    }

    monkeypatch.setattr(folder_dialog, "_pick", lambda initial: "")
    cancelled = folder_dialog.browse_directory(None)
    assert cancelled == {"cancelled": True, "path": "", "reason": ""}


def test_tk_folder_dialog_raises_itself_then_clears_topmost(monkeypatch: pytest.MonkeyPatch):
    events: list[object] = []

    class Root:
        def withdraw(self) -> None:
            events.append("withdraw")

        def update(self) -> None:
            events.append("update")

        def attributes(self, name: str, value: bool) -> None:
            events.append(("attributes", name, value))

        def lift(self) -> None:
            events.append("lift")

    def askdirectory(**kwargs: object) -> str:
        events.append(("askdirectory", kwargs.get("initialdir")))
        return "C:/Temp/Docs"

    tk_mod = types.ModuleType("tkinter")
    tk_mod.Tk = Root  # type: ignore[attr-defined]
    fd_mod = types.ModuleType("tkinter.filedialog")
    fd_mod.askdirectory = askdirectory  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "tkinter", tk_mod)
    monkeypatch.setitem(sys.modules, "tkinter.filedialog", fd_mod)
    monkeypatch.setattr(folder_dialog._TkFolderDialog, "_instance", None)

    dialog = folder_dialog._TkFolderDialog.shared()
    try:
        assert dialog.ask("C:/Temp") == "C:/Temp/Docs"
    finally:
        folder_dialog._TkFolderDialog._instance = None

    ask_at = events.index(("askdirectory", "C:/Temp"))
    assert events.index(("attributes", "-topmost", True)) < ask_at
    assert events.index("lift") < ask_at
    assert events.index(("attributes", "-topmost", False)) > ask_at


def test_tk_folder_dialog_still_returns_when_topmost_fails(monkeypatch: pytest.MonkeyPatch):
    events: list[object] = []

    class Root:
        def withdraw(self) -> None:
            return None

        def update(self) -> None:
            return None

        def attributes(self, name: str, value: bool) -> None:
            events.append(("attributes", name, value))
            if value:
                raise RuntimeError("topmost unsupported")

        def lift(self) -> None:
            events.append("lift")

    def askdirectory(**kwargs: object) -> str:
        events.append("askdirectory")
        return "C:/Temp/Docs"

    tk_mod = types.ModuleType("tkinter")
    tk_mod.Tk = Root  # type: ignore[attr-defined]
    fd_mod = types.ModuleType("tkinter.filedialog")
    fd_mod.askdirectory = askdirectory  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "tkinter", tk_mod)
    monkeypatch.setitem(sys.modules, "tkinter.filedialog", fd_mod)
    monkeypatch.setattr(folder_dialog._TkFolderDialog, "_instance", None)

    dialog = folder_dialog._TkFolderDialog.shared()
    try:
        assert dialog.ask(None) == "C:/Temp/Docs"
    finally:
        folder_dialog._TkFolderDialog._instance = None

    assert "askdirectory" in events
    assert ("attributes", "-topmost", False) in events
    assert "lift" not in events
