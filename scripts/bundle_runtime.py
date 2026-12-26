"""Build a reproducible Windows runtime under runtime/python and runtime/site-packages.

Reads the locked CPython 3.12 line from .python-version and pyproject.toml, downloads
a pinned astral-sh/python-build-standalone install_only_stripped archive, and unpacks
the Windows (win_amd64, cp312) runtime wheels recorded in uv.lock. Dev dependencies
and packages that cannot install on Windows (uvloop, pyobjc-*, qtpy) are left out.
"""

from __future__ import annotations

import hashlib
import re
import shutil
import sys
import tarfile
import tomllib
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]
LOCK_PATH = ROOT / "uv.lock"
PYPROJECT_PATH = ROOT / "pyproject.toml"
PYTHON_VERSION_PATH = ROOT / ".python-version"
RUNTIME = ROOT / "runtime"
PYTHON_DIR = RUNTIME / "python"
SITE_PACKAGES = RUNTIME / "site-packages"

# Pinned from astral-sh/python-build-standalone release 20261215.
# install_only_stripped for CPython 3.12.16 x86_64-pc-windows-msvc includes
# python.exe, _tkinter.pyd, DLLs/tcl86t.dll, DLLs/tk86t.dll, and tcl/.
PYTHON_BUILD = {
    "version": "3.12.16",
    "filename": "cpython-3.12.16+20261215-x86_64-pc-windows-msvc-install_only_stripped.tar.gz",
    "sha256": "51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da",
    "url": (
        "https://github.com/astral-sh/python-build-standalone/releases/download/"
        "20261215/cpython-3.12.16%2B20261215-x86_64-pc-windows-msvc-install_only_stripped.tar.gz"
    ),
}

TARGET_PYTHON = (3, 12)
TARGET_PLATFORM = "win_amd64"
MAX_FILE_BYTES = 50 * 1024 * 1024
USER_AGENT = "local-html-reader-bundle-runtime"
ROOT_PACKAGE = "local-html-reader"

# Not part of the Windows runtime closure. A hit means the resolver walked the wrong edge.
FORBIDDEN_PACKAGES = {
    "uvloop",
    "qtpy",
    "httpx",
    "pytest",
    "colorama",
    "certifi",
    "httpcore",
    "iniconfig",
    "packaging",
    "pluggy",
    "pygments",
}
FORBIDDEN_PREFIXES = ("pyobjc",)

ENV_MARKER = {
    "python_version": "3.12",
    "python_full_version": PYTHON_BUILD["version"],
    "implementation_name": "cpython",
    "platform_python_implementation": "CPython",
    "sys_platform": "win32",
    "platform_system": "Windows",
    "os_name": "nt",
    "platform_machine": "AMD64",
    "extra": "",
}

_TOKEN = re.compile(
    r"\s*(<=|>=|===|==|!=|~=|<|>|\(|\)|,|not in|and|or|not|in|"
    r"[A-Za-z_][A-Za-z0-9_]*|'[^']*'|\"[^\"]*\")"
)
_CMP_OPS = {"<=", ">=", "===", "==", "!=", "~=", "<", ">", "in", "not in"}


def fail(message: str) -> None:
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(1)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def version_tuple(text: str) -> tuple[int, ...]:
    numbers: list[int] = []
    for part in str(text).split("+", 1)[0].split("."):
        if not part.isdigit():
            break
        numbers.append(int(part))
    if not numbers:
        fail(f"not a numeric version: {text}")
    return tuple(numbers)


def version_cmp(left: tuple[int, ...], op: str, right: tuple[int, ...]) -> bool:
    width = max(len(left), len(right))
    a = left + (0,) * (width - len(left))
    b = right + (0,) * (width - len(right))
    if op == "==":
        return a == b
    if op == "!=":
        return a != b
    if op == "<":
        return a < b
    if op == "<=":
        return a <= b
    if op == ">":
        return a > b
    if op == ">=":
        return a >= b
    fail(f"unsupported version operator {op}")
    return False


def read_locked_python() -> str:
    declared = PYTHON_VERSION_PATH.read_text(encoding="utf-8").strip()
    if not declared:
        fail(".python-version is empty")
    declared_tuple = version_tuple(declared)
    if declared_tuple[:2] != TARGET_PYTHON:
        fail(f".python-version is {declared}, expected a 3.12 release")

    project = tomllib.loads(PYPROJECT_PATH.read_text(encoding="utf-8"))
    requires = str(project["project"]["requires-python"]).strip()
    pinned = PYTHON_BUILD["version"]
    pinned_tuple = version_tuple(pinned)
    if pinned_tuple[:2] != TARGET_PYTHON:
        fail(f"pinned archive {pinned} is not Python 3.12")
    # .python-version is either "3.12" or a full 3.12.x that must match the pin.
    if pinned_tuple[: len(declared_tuple)] != declared_tuple:
        fail(f"pinned CPython {pinned} does not match .python-version {declared}")
    for clause in [part.strip() for part in requires.split(",") if part.strip()]:
        match = re.fullmatch(r"(>=|<=|==|!=|>|<)\s*([0-9]+(?:\.[0-9]+)*)", clause)
        if not match:
            fail(f"unsupported requires-python clause: {clause}")
        if not version_cmp(pinned_tuple, match.group(1), version_tuple(match.group(2))):
            fail(f"pinned CPython {pinned} does not satisfy requires-python {requires}")
    return declared


def tokenize_marker(text: str) -> list[str]:
    tokens: list[str] = []
    pos = 0
    while pos < len(text):
        match = _TOKEN.match(text, pos)
        if not match:
            fail(f"cannot parse environment marker at {text[pos:]!r} in {text!r}")
        tokens.append(match.group(1))
        pos = match.end()
    return tokens


class MarkerParser:
    def __init__(self, tokens: list[str]) -> None:
        self.tokens = tokens
        self.index = 0

    def peek(self) -> str | None:
        if self.index >= len(self.tokens):
            return None
        return self.tokens[self.index]

    def pop(self) -> str:
        token = self.peek()
        if token is None:
            fail("environment marker ended early")
        self.index += 1
        return token

    def parse(self) -> bool:
        value = self.parse_or()
        if self.peek() is not None:
            fail(f"trailing marker token {self.peek()}")
        return value

    def parse_or(self) -> bool:
        value = self.parse_and()
        while self.peek() == "or":
            self.pop()
            value = value or self.parse_and()
        return value

    def parse_and(self) -> bool:
        value = self.parse_not()
        while self.peek() == "and":
            self.pop()
            value = value and self.parse_not()
        return value

    def parse_not(self) -> bool:
        if self.peek() == "not":
            self.pop()
            return not self.parse_not()
        return self.parse_comparison()

    def parse_comparison(self) -> bool:
        left = self.parse_primary()
        op = self.peek()
        if op not in _CMP_OPS:
            fail(f"expected a comparison, found {op!r}")
        self.pop()
        right = self.parse_primary()
        return compare_marker(left, op, right)

    def parse_primary(self) -> str:
        token = self.pop()
        if token == "(":
            # Nested marker. The caller only needs the boolean, so evaluate in place
            # by returning a sentinel string. Comparisons never see this path because
            # a parenthesized marker is a full expression, not a value.
            value = self.parse_or()
            if self.pop() != ")":
                fail("environment marker is missing ')'")
            return "1" if value else "0"
        if token[:1] in {"'", '"'}:
            return token[1:-1]
        if token not in ENV_MARKER:
            fail(f"unknown environment marker variable {token}")
        return ENV_MARKER[token]


def compare_marker(left: str, op: str, right: str) -> bool:
    # Parenthesized subexpressions collapse to "1" / "0".
    if left in {"0", "1"} and right in {"0", "1"} and op == "==":
        return left == right
    ordering = op in {"<", "<=", ">", ">="}
    version_like = bool(re.fullmatch(r"\d+(?:\.\d+)*", left) and re.fullmatch(r"\d+(?:\.\d+)*", right))
    if ordering or (version_like and op in {"==", "!=", "~="}):
        if op == "~=":
            fail("compatible-release markers are not used by uv.lock")
        return version_cmp(version_tuple(left), op, version_tuple(right))
    if op == "==":
        return left == right
    if op == "!=":
        return left != right
    if op == "in":
        return left in right
    if op == "not in":
        return left not in right
    fail(f"unsupported marker operator {op}")
    return False


def marker_matches(marker: str | None) -> bool:
    if not marker:
        return True
    return MarkerParser(tokenize_marker(marker)).parse()


def self_check_markers() -> None:
    checks = [
        (None, True),
        ("sys_platform == 'win32'", True),
        ("sys_platform == 'darwin'", False),
        ("sys_platform == 'openbsd6'", False),
        ("implementation_name != 'PyPy'", True),
        ("platform_python_implementation != 'PyPy'", True),
        ("python_full_version < '3.13'", True),
        ("python_full_version < '3.15'", True),
        ("extra == 'dev'", False),
        (
            "platform_python_implementation != 'PyPy' and sys_platform != 'cygwin' and sys_platform != 'win32'",
            False,
        ),
    ]
    for marker, expected in checks:
        got = marker_matches(marker)
        if got is not expected:
            fail(f"marker self-check failed for {marker!r}: got {got}, expected {expected}")


def load_packages() -> dict[str, dict]:
    lock = tomllib.loads(LOCK_PATH.read_text(encoding="utf-8"))
    packages = {}
    for package in lock["package"]:
        packages[package["name"]] = package
    if ROOT_PACKAGE not in packages:
        fail(f"{ROOT_PACKAGE} is not in uv.lock")
    return packages


def resolve_windows_runtime(packages: dict[str, dict]) -> list[dict]:
    selected: dict[str, dict] = {}
    seen: set[tuple[str, tuple[str, ...]]] = set()

    def visit(name: str, extras: tuple[str, ...]) -> None:
        extras = tuple(sorted(set(extras)))
        key = (name, extras)
        if key in seen:
            return
        seen.add(key)
        try:
            package = packages[name]
        except KeyError:
            fail(f"uv.lock dependency {name} has no package entry")
        if name != ROOT_PACKAGE:
            selected[name] = package
        deps = list(package.get("dependencies") or [])
        optional = package.get("optional-dependencies") or {}
        for extra in extras:
            deps.extend(optional.get(extra) or [])
        for dep in deps:
            if not marker_matches(dep.get("marker")):
                continue
            child_extras = tuple(dep.get("extra") or ())
            visit(dep["name"], child_extras)

    visit(ROOT_PACKAGE, ())
    names = sorted(selected)
    forbidden = [
        name
        for name in names
        if name in FORBIDDEN_PACKAGES or name.startswith(FORBIDDEN_PREFIXES)
    ]
    if forbidden:
        fail("Windows runtime closure includes excluded packages: " + ", ".join(forbidden))
    if not 25 <= len(names) <= 45:
        fail(
            "expected about 34 Windows runtime packages, resolved "
            f"{len(names)}: {', '.join(names)}"
        )
    return [selected[name] for name in names]


def parse_wheel_tags(filename: str) -> tuple[list[str], list[str], list[str]]:
    if not filename.endswith(".whl"):
        fail(f"not a wheel: {filename}")
    stem = filename[:-4]
    dashes = stem.count("-")
    if dashes not in {4, 5}:
        fail(f"unexpected wheel name: {filename}")
    parts = stem.split("-", dashes - 2)
    python_tag, abi_tag, platform_tag = parts[-1].split("-")
    return python_tag.split("."), abi_tag.split("."), platform_tag.split(".")


def tag_score(python_tag: str, abi_tag: str, platform_tag: str) -> int | None:
    """Higher is a better Windows cp312 match. None means incompatible."""
    py_exact = "cp312"
    if platform_tag == "win_amd64":
        platform_score = 1000
    elif platform_tag == "any":
        platform_score = 100
    else:
        return None

    if python_tag in {py_exact, "cp3", "py3"}:
        python_ok = True
        python_score = 30 if python_tag == py_exact else 10
    elif abi_tag == "abi3" and python_tag.startswith("cp") and python_tag[2:].isdigit():
        minor = int(python_tag[3:]) if python_tag.startswith("cp3") else None
        # abi3 wheels built for an older 3.x still run on 3.12. cp3N is "cp" + major + minor.
        digits = python_tag[2:]
        if len(digits) < 2 or int(digits[0]) != 3:
            return None
        minor = int(digits[1:])
        if minor > 12:
            return None
        python_ok = True
        python_score = 20
    else:
        return None

    if not python_ok:
        return None
    if abi_tag == py_exact:
        abi_score = 300
    elif abi_tag == "abi3" and python_tag.startswith("cp"):
        abi_score = 200
    elif abi_tag == "none" and python_tag in {py_exact, "cp3", "py3"}:
        abi_score = 100
    else:
        return None
    return platform_score + abi_score + python_score


def tag_rank(python_tag: str, abi_tag: str, platform_tag: str) -> tuple[int, int] | None:
    """Rank a tag triple. The second key prefers cp312, then the newest abi3 build."""
    score = tag_score(python_tag, abi_tag, platform_tag)
    if score is None:
        return None
    if python_tag == "cp312":
        generation = 100
    elif python_tag.startswith("cp") and python_tag[2:].isdigit() and len(python_tag) > 3:
        generation = int(python_tag[3:])
    else:
        generation = 0
    return (score, generation)


def best_wheel(package: dict) -> dict | None:
    best: tuple[tuple[int, int], dict] | None = None
    for wheel in package.get("wheels") or []:
        filename = unquote(wheel["url"].rstrip("/").rsplit("/", 1)[-1])
        pythons, abis, platforms = parse_wheel_tags(filename)
        rank: tuple[int, int] | None = None
        for python_tag in pythons:
            for abi_tag in abis:
                for platform_tag in platforms:
                    candidate = tag_rank(python_tag, abi_tag, platform_tag)
                    if candidate is None:
                        continue
                    if rank is None or candidate > rank:
                        rank = candidate
        if rank is None:
            continue
        if best is not None and best[0] == rank and best[1]["url"] != wheel["url"]:
            fail(f"{package['name']} has two equally specific wheels: {filename}")
        if best is None or rank > best[0]:
            best = (rank, wheel)
    return None if best is None else best[1]


def download(url: str, sha256: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_file() and sha256_file(dest) == sha256:
        print(f"cached {dest.name}")
        return
    partial = dest.with_suffix(dest.suffix + ".partial")
    if partial.exists():
        partial.unlink()
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    print(f"download {url}")
    try:
        with urllib.request.urlopen(request, timeout=180) as response, partial.open("wb") as handle:
            shutil.copyfileobj(response, handle)
    except Exception as exc:
        if partial.exists():
            partial.unlink()
        fail(f"download failed for {url}: {exc}")
    digest = sha256_file(partial)
    if digest != sha256:
        partial.unlink()
        fail(f"SHA256 mismatch for {url}: got {digest}, expected {sha256}")
    partial.replace(dest)


def hash_hex(record: dict) -> str:
    text = str(record["hash"])
    prefix = "sha256:"
    if not text.startswith(prefix):
        fail(f"unsupported hash {text}")
    return text[len(prefix) :]


def reset_dir(path: Path) -> None:
    if path.exists():
        shutil.rmtree(path)
    path.mkdir(parents=True)


def extract_python(archive: Path) -> None:
    reset_dir(PYTHON_DIR)
    with tarfile.open(archive, "r:gz") as tar:
        tar.extractall(PYTHON_DIR, filter="data")
    nested = PYTHON_DIR / "python" / "python.exe"
    if nested.is_file() and not (PYTHON_DIR / "python.exe").is_file():
        inner = PYTHON_DIR / "python"
        for child in list(inner.iterdir()):
            shutil.move(str(child), str(PYTHON_DIR / child.name))
        inner.rmdir()
    if not (PYTHON_DIR / "python.exe").is_file():
        found = next(PYTHON_DIR.rglob("python.exe"), None)
        fail(f"archive has no runtime python.exe at the top (found {found})")


def lean_python() -> None:
    for relative in ("include", "libs"):
        path = PYTHON_DIR / relative
        if path.exists():
            shutil.rmtree(path)
    library = PYTHON_DIR / "Lib"
    for name in ("test", "idlelib", "turtledemo"):
        path = library / name
        if path.exists():
            shutil.rmtree(path)
    scripts = PYTHON_DIR / "Scripts"
    if scripts.exists():
        for path in list(scripts.iterdir()):
            if path.name.lower().startswith("pip"):
                if path.is_dir():
                    shutil.rmtree(path)
                else:
                    path.unlink()
        remaining = [path for path in scripts.iterdir() if path.name != ".empty"]
        if not remaining:
            shutil.rmtree(scripts)
    strip_bytecode(PYTHON_DIR)


def strip_bytecode(root: Path) -> None:
    cache_dirs = [path for path in root.rglob("__pycache__") if path.is_dir()]
    for path in cache_dirs:
        shutil.rmtree(path, ignore_errors=True)
    for path in list(root.rglob("*")):
        if path.is_file() and path.suffix in {".pyc", ".pyo"}:
            path.unlink()


def install_wheel(wheel_path: Path) -> None:
    with zipfile.ZipFile(wheel_path) as archive:
        for info in archive.infolist():
            if info.is_dir():
                continue
            rel = PurePosixPath(info.filename)
            if any(part == ".." for part in rel.parts):
                fail(f"wheel path escapes target: {info.filename}")
            parts = rel.parts
            if parts and parts[0].endswith(".data"):
                if len(parts) < 3 or parts[1] not in {"purelib", "platlib"}:
                    continue
                out_rel = Path(*parts[2:])
            else:
                out_rel = Path(*parts)
            if not out_rel.parts:
                continue
            destination = SITE_PACKAGES / out_rel
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(info) as source, destination.open("wb") as target:
                shutil.copyfileobj(source, target)


def install_pure_sdist(sdist_path: Path, package: dict) -> None:
    """proxy-tools is locked as an sdist only. Copy its pure-Python package."""
    import tempfile

    with tempfile.TemporaryDirectory() as temporary:
        temp_root = Path(temporary)
        with tarfile.open(sdist_path, "r:*") as archive:
            archive.extractall(temp_root, filter="data")
        children = [path for path in temp_root.iterdir() if path.name != "pax_global_header"]
        source_root = children[0] if len(children) == 1 and children[0].is_dir() else temp_root
        copied: list[str] = []
        for child in source_root.iterdir():
            if child.name.endswith(".egg-info") or child.name in {"setup.py", "setup.cfg", "PKG-INFO"}:
                continue
            if child.name.upper().startswith("README"):
                continue
            if child.is_dir() and (child / "__init__.py").is_file():
                shutil.copytree(child, SITE_PACKAGES / child.name)
                copied.append(child.name)
            elif child.is_file() and child.suffix == ".py":
                shutil.copy2(child, SITE_PACKAGES / child.name)
                copied.append(child.name)
        if not copied:
            fail(f"{package['name']} sdist has no pure-Python modules")
        dist_name = package["name"].replace("-", "_")
        info_dir = SITE_PACKAGES / f"{dist_name}-{package['version']}.dist-info"
        info_dir.mkdir()
        metadata = source_root / "PKG-INFO"
        if not metadata.is_file():
            found = list(source_root.glob("*.egg-info/PKG-INFO"))
            metadata = found[0] if found else None
        if metadata and metadata.is_file():
            shutil.copyfile(metadata, info_dir / "METADATA")
        else:
            (info_dir / "METADATA").write_text(
                f"Metadata-Version: 2.1\nName: {package['name']}\nVersion: {package['version']}\n",
                encoding="utf-8",
            )
        (info_dir / "WHEEL").write_text(
            "Wheel-Version: 1.0\nGenerator: bundle_runtime.py\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
            encoding="utf-8",
        )
        (info_dir / "INSTALLER").write_text(
            "bundle_runtime.py\n",
            encoding="utf-8",
        )


def install_packages(packages: list[dict], cache: Path) -> list[str]:
    reset_dir(SITE_PACKAGES)
    chosen: list[str] = []
    for package in packages:
        wheel = best_wheel(package)
        if wheel is not None:
            filename = unquote(wheel["url"].rstrip("/").rsplit("/", 1)[-1])
            path = cache / filename
            download(wheel["url"], hash_hex(wheel), path)
            install_wheel(path)
            chosen.append(f"{package['name']}=={package['version']}  {filename}")
            continue
        sdist = package.get("sdist")
        if not sdist:
            fail(f"{package['name']} has no win_amd64/cp312/py3 wheel and no sdist")
        filename = unquote(sdist["url"].rstrip("/").rsplit("/", 1)[-1])
        path = cache / filename
        download(sdist["url"], hash_hex(sdist), path)
        install_pure_sdist(path, package)
        chosen.append(f"{package['name']}=={package['version']}  {filename} (pure sdist, no wheel)")
    strip_bytecode(SITE_PACKAGES)
    return chosen


def require_present(root: Path, label: str, names: list[str]) -> Path:
    wanted = {name.lower() for name in names}
    for path in root.rglob("*"):
        if path.name.lower() in wanted:
            return path
    fail(f"missing {label} (looked for {', '.join(names)})")
    raise AssertionError


def dist_info_present(prefix: str) -> Path | None:
    needle = prefix.lower().replace("-", "_")
    for path in SITE_PACKAGES.glob("*.dist-info"):
        normalized = path.name.lower().replace("-", "_")
        if normalized.startswith(needle + "_") or normalized.startswith(needle + "."):
            return path
    return None


def tree_stats(roots: list[Path]) -> tuple[int, int, tuple[int, Path] | None, list[Path]]:
    total = 0
    files = 0
    largest: tuple[int, Path] | None = None
    oversized: list[Path] = []
    for root in roots:
        for path in root.rglob("*"):
            if not path.is_file():
                continue
            size = path.stat().st_size
            files += 1
            total += size
            if largest is None or size > largest[0]:
                largest = (size, path)
            if size > MAX_FILE_BYTES:
                oversized.append(path)
    return total, files, largest, oversized


def fmt_bytes(size: int) -> str:
    return f"{size / (1024 * 1024):.2f} MiB ({size} bytes)"


def rel(path: Path) -> str:
    try:
        return path.relative_to(ROOT).as_posix()
    except ValueError:
        return path.as_posix()


def report(declared_python: str, chosen: list[str]) -> None:
    python_exe = PYTHON_DIR / "python.exe"
    pythonw = PYTHON_DIR / "pythonw.exe"
    tkinter_pyd = require_present(PYTHON_DIR, "_tkinter.pyd", ["_tkinter.pyd"])
    require_present(PYTHON_DIR, "ssl", ["_ssl.pyd"])
    require_present(PYTHON_DIR, "sqlite3", ["_sqlite3.pyd"])
    tcl_dir = next((path for path in PYTHON_DIR.rglob("tcl*") if path.is_dir() and path.name.lower().startswith("tcl")), None)
    tk_dir = next((path for path in PYTHON_DIR.rglob("*") if path.is_dir() and path.name.lower().startswith("tk")), None)
    tcl_dll = next(PYTHON_DIR.rglob("tcl86t.dll"), None)
    tk_dll = next(PYTHON_DIR.rglob("tk86t.dll"), None)
    if tcl_dir is None and tcl_dll is None:
        fail("Tcl is missing (no tcl/ directory and no tcl86t.dll)")
    if tk_dir is None and tk_dll is None:
        fail("Tk is missing (no tk/ directory and no tk86t.dll)")
    if not python_exe.is_file():
        fail("runtime/python/python.exe is missing")
    if not pythonw.is_file():
        fail("runtime/python/pythonw.exe is missing")
    for kept in ("python312.dll", "python3.dll", "vcruntime140.dll"):
        if not (PYTHON_DIR / kept).is_file():
            fail(f"runtime/python/{kept} is missing")
    if not (PYTHON_DIR / "DLLs").is_dir() or not (PYTHON_DIR / "Lib").is_dir():
        fail("runtime/python is missing DLLs/ or Lib/")
    if not (PYTHON_DIR / "Lib" / "tkinter").is_dir():
        fail("runtime/python/Lib/tkinter is missing")
    for removed in ("include", "libs", "Lib/test", "Lib/idlelib", "Lib/turtledemo"):
        if (PYTHON_DIR / removed).exists():
            fail(f"lean pass left {removed} in place")

    checks = {
        "python.exe": python_exe,
        "_tkinter.pyd": tkinter_pyd,
        "pdfium.dll": require_present(SITE_PACKAGES, "pdfium.dll", ["pdfium.dll"]),
        "pydantic_core": require_present(SITE_PACKAGES, "pydantic_core", ["pydantic_core"]),
        "cryptography": require_present(SITE_PACKAGES, "cryptography", ["cryptography"]),
        "pythonnet": dist_info_present("pythonnet"),
        "clr_loader": dist_info_present("clr_loader"),
        "fastapi": require_present(SITE_PACKAGES, "fastapi", ["fastapi"]),
        "uvicorn": require_present(SITE_PACKAGES, "uvicorn", ["uvicorn"]),
        "mammoth": require_present(SITE_PACKAGES, "mammoth", ["mammoth"]),
        "webview": require_present(SITE_PACKAGES, "webview", ["webview"]),
    }
    for label, path in checks.items():
        if path is None or not Path(path).exists():
            fail(f"missing {label} under the runtime tree")

    for banned in ("pytest", "httpx", "uvloop", "_pytest", "pyobjc"):
        hit = next((path for path in SITE_PACKAGES.rglob("*") if path.name.lower() == banned or path.name.lower().startswith(banned + "-")), None)
        if hit is not None and hit.suffix != ".py":
            # import names and dist-info. A module named inside another package is unlikely at top.
            if hit.parent == SITE_PACKAGES or hit.name.endswith(".dist-info"):
                fail(f"excluded package leaked into site-packages: {rel(hit)}")

    total, file_count, largest, oversized = tree_stats([PYTHON_DIR, SITE_PACKAGES])
    py_total, _, _, _ = tree_stats([PYTHON_DIR])
    site_total, _, _, _ = tree_stats([SITE_PACKAGES])
    if oversized:
        listed = ", ".join(f"{rel(path)} ({path.stat().st_size} bytes)" for path in oversized)
        fail(f"files over 50 MB: {listed}")
    if largest is None:
        fail("runtime tree is empty")

    print("")
    print("Windows runtime bundle")
    print(f"  .python-version: {declared_python}")
    print(f"  requires-python: >=3.12")
    print(f"  CPython:         {PYTHON_BUILD['version']} x86_64-pc-windows-msvc install_only_stripped")
    print(f"  archive URL:     {PYTHON_BUILD['url']}")
    print(f"  archive SHA256:  {PYTHON_BUILD['sha256']}")
    print(f"  packages:        {len(chosen)}")
    for line in chosen:
        print(f"    {line}")
    print(f"  files:           {file_count}")
    print(f"  unpacked size:   {fmt_bytes(total)}")
    print(f"    runtime/python:       {fmt_bytes(py_total)}")
    print(f"    runtime/site-packages:{fmt_bytes(site_total)}")
    print(f"  largest file:    {fmt_bytes(largest[0])}  {rel(largest[1])}")
    print("  files over 50 MB: 0")
    print("  presence:")
    for label, path in checks.items():
        print(f"    {label}: yes  {rel(Path(path))}")
    print(f"    tcl: yes  {rel(tcl_dir) if tcl_dir else rel(tcl_dll)}")
    print(f"    tk: yes  {rel(tk_dir) if tk_dir else rel(tk_dll)}")
    print(f"    tcl86t.dll: {'yes  ' + rel(tcl_dll) if tcl_dll else 'no'}")
    print(f"    tk86t.dll: {'yes  ' + rel(tk_dll) if tk_dll else 'no'}")
    print(f"    ssl (_ssl.pyd): yes")
    print(f"    sqlite3 (_sqlite3.pyd): yes")
    print(f"    pythonw.exe: yes  {rel(pythonw)}")


def main() -> None:
    self_check_markers()
    declared = read_locked_python()
    packages = resolve_windows_runtime(load_packages())
    cache = Path("/tmp/lhr-bundle-cache")
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / PYTHON_BUILD["filename"]
    download(PYTHON_BUILD["url"], PYTHON_BUILD["sha256"], archive)
    extract_python(archive)
    lean_python()
    chosen = install_packages(packages, cache)
    report(declared, chosen)


if __name__ == "__main__":
    main()
