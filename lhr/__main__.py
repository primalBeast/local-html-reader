"""Let `runtime\\python\\python.exe -s -m lhr` import dependencies with no PYTHONPATH.

`-s` skips the interpreter site directory. When this repo ships a bundled
`runtime/site-packages`, put that directory first on `sys.path` before
`lhr.cli` imports those libraries. An entry that is already present is left
where it is, so an explicit PYTHONPATH is not duplicated.
"""

from __future__ import annotations

import sys
from pathlib import Path

_SITE_PACKAGES = Path(__file__).resolve().parent.parent / "runtime" / "site-packages"
if _SITE_PACKAGES.is_dir():
    _site_packages = str(_SITE_PACKAGES)
    if _site_packages not in sys.path:
        sys.path.insert(0, _site_packages)

from lhr.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
