"""Native folder picker. One dialog at a time. No GUI means a clean cancel."""

from __future__ import annotations

import logging
import os
import queue
import sys
import threading
from typing import Any

logger = logging.getLogger("lhr.folders")

_picker_lock = threading.Lock()
_UNAVAILABLE = "Folder picker is not available"


class FolderPickerUnavailable(RuntimeError):
    """The desktop cannot show a folder dialog."""


def desktop_available() -> bool:
    """True when this process can reasonably open a native dialog."""
    if sys.platform in {"win32", "darwin"}:
        return True
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def browse_directory(initial: str | None = None) -> dict[str, Any]:
    """Open one folder dialog.

    ``initial`` is a directory to start in, or None. The result is always a
    dict: ``cancelled``, ``path``, and ``reason``. Missing GUI, a headless
    session, and dialog failures cancel instead of raising.
    """
    with _picker_lock:
        try:
            chosen = _pick(initial)
        except FolderPickerUnavailable as exc:
            return {"cancelled": True, "path": "", "reason": str(exc) or _UNAVAILABLE}
        except Exception:
            logger.exception("Folder picker failed")
            return {"cancelled": True, "path": "", "reason": _UNAVAILABLE}
    if not chosen:
        return {"cancelled": True, "path": "", "reason": ""}
    # Tk returns forward slashes on Windows. Store the native form.
    return {"cancelled": False, "path": os.path.normpath(str(chosen)), "reason": ""}


def _pick(initial: str | None) -> str | None:
    window = _webview_window()
    if window is not None:
        try:
            return _pick_webview(window, initial)
        except Exception:
            logger.exception("WebView folder dialog failed")
    if not desktop_available():
        raise FolderPickerUnavailable(_UNAVAILABLE)
    return _TkFolderDialog.shared().ask(initial)


def _webview_window() -> Any | None:
    try:
        from lhr.webview_host import active_window
    except Exception:
        return None
    return active_window()


def _pick_webview(window: Any, initial: str | None) -> str | None:
    import webview

    result = window.create_file_dialog(webview.FileDialog.FOLDER, directory=initial or "")
    if not result:
        return None
    return str(result[0])


class _TkFolderDialog:
    """Tk file dialog on its own thread so the API thread never touches Tk."""

    _instance: _TkFolderDialog | None = None
    _instance_lock = threading.Lock()

    def __init__(self) -> None:
        self._requests: queue.Queue[tuple[str | None, queue.Queue[str | BaseException]]] = queue.Queue()
        self._ready = threading.Event()
        self._error: BaseException | None = None
        thread = threading.Thread(target=self._run, name="lhr-folder-dialog", daemon=True)
        thread.start()
        if not self._ready.wait(5) or self._error is not None:
            raise FolderPickerUnavailable(_UNAVAILABLE) from self._error

    @classmethod
    def shared(cls) -> _TkFolderDialog:
        with cls._instance_lock:
            if cls._instance is None:
                cls._instance = cls()
            return cls._instance

    def ask(self, initial: str | None) -> str | None:
        reply: queue.Queue[str | BaseException] = queue.Queue(1)
        self._requests.put((initial, reply))
        result = reply.get()
        if isinstance(result, BaseException):
            raise FolderPickerUnavailable(_UNAVAILABLE) from result
        return result or None

    def _run(self) -> None:
        try:
            import tkinter as tk
            from tkinter import filedialog
        except Exception as exc:
            self._error = exc
            self._ready.set()
            return
        try:
            root = tk.Tk()
            root.withdraw()
            root.update()
        except Exception as exc:
            self._error = exc
            self._ready.set()
            return
        self._ready.set()
        while True:
            initial, reply = self._requests.get()
            try:
                kwargs: dict[str, Any] = {
                    "parent": root,
                    "title": "Choose a folder",
                    "mustexist": True,
                }
                if initial:
                    kwargs["initialdir"] = initial
                # A withdrawn Tk root otherwise opens behind the browser on Windows.
                try:
                    root.attributes("-topmost", True)
                    root.lift()
                except Exception:
                    logger.debug("Could not raise the folder dialog", exc_info=True)
                try:
                    chosen = filedialog.askdirectory(**kwargs)
                except Exception as exc:
                    reply.put(exc)
                else:
                    reply.put(chosen or "")
                finally:
                    try:
                        root.attributes("-topmost", False)
                    except Exception:
                        logger.debug("Could not clear folder dialog topmost", exc_info=True)
            except Exception as exc:
                reply.put(exc)
