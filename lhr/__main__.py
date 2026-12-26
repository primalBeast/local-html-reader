"""Let `runtime\\python\\python.exe -s -m lhr` import dependencies with no PYTHONPATH.

`-s` skips the interpreter site directory. When this repo ships a bundled
`runtime/site-packages`, put that directory first on `sys.path` before
`lhr.cli` imports those libraries. An entry that is already present is left
where it is, so an explicit PYTHONPATH is not duplicated.

The insert runs only for the bundled Windows interpreter outside a virtual
environment (`sys.platform == "win32"` and `sys.prefix == sys.base_prefix`).
`runtime\\python\\python.exe -s -m lhr` matches that. `uv run` (a `.venv`,
so `sys.prefix != sys.base_prefix`) and Linux or macOS leave `sys.path`
alone. Their own wheels stay ahead of the Windows `.pyd` files in
`runtime/site-packages`.
"""

from __future__ import annotations

import os
import sys
import traceback
from pathlib import Path

_SITE_PACKAGES = Path(__file__).resolve().parent.parent / "runtime" / "site-packages"
# Bundled runtime\python\python.exe is a real prefix, not a venv. A developer
# .venv and non-Windows interpreters must not prepend Windows wheels.
_BUNDLED_WINDOWS = sys.platform == "win32" and sys.prefix == sys.base_prefix
if _BUNDLED_WINDOWS and _SITE_PACKAGES.is_dir():
    _site_packages = str(_SITE_PACKAGES)
    if _site_packages not in sys.path:
        sys.path.insert(0, _site_packages)


def _record_early_failure() -> None:
    """Append an import or startup traceback to LHR_WEBVIEW_LOG when the launcher set it.

    The webview log handler is not installed yet. A bad log path must not hide the original error.
    """
    raw = (os.environ.get("LHR_WEBVIEW_LOG") or "").strip()
    if not raw:
        return
    try:
        log_path = Path(raw)
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as log_file:
            log_file.write(traceback.format_exc())
    except Exception:
        return


try:
    from lhr.cli import main
except Exception:
    _record_early_failure()
    raise

if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        _record_early_failure()
        raise
