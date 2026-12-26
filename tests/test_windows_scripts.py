"""Static checks for the Windows entrypoints. They cannot run cmd.exe on Linux,
so they pin the rules that broke install.cmd on Nov 18 2026."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
CMD_FILES = [
    "install.cmd",
    "scripts/find-uv.cmd",
    "scripts/make-release-zip.cmd",
    "make-dist-zip.cmd",
]
VBS_FILES = [
    "start-browser.vbs",
    "start-webview.vbs",
]


def _text(name: str) -> str:
    return (ROOT / name).read_bytes().decode("utf-8")


def _code_lines(name: str) -> list[str]:
    lines = []
    for raw in _text(name).splitlines():
        line = raw.strip()
        if not line or line.lower().startswith("rem ") or line.lower() == "rem" or line.startswith("::"):
            continue
        lines.append(line)
    return lines


def test_gitattributes_forces_crlf_for_batch_files():
    attrs = (ROOT / ".gitattributes").read_text()
    assert "*.cmd text eol=crlf" in attrs
    assert "*.vbs text eol=crlf" in attrs


@pytest.mark.parametrize("name", CMD_FILES)
def test_batch_file_uses_crlf_in_checkout(name):
    data = (ROOT / name).read_bytes()
    assert b"\r\n" in data
    assert data.count(b"\n") == data.count(b"\r\n"), f"{name} has bare LF line endings"


@pytest.mark.parametrize("name", CMD_FILES)
def test_every_called_label_exists(name):
    text = _text(name)
    labels = {m.group(1).lower() for m in re.finditer(r"(?m)^:([A-Za-z_][\w]*)", text)}
    defined = [m.group(1).lower() for m in re.finditer(r"(?m)^:([A-Za-z_][\w]*)", text)]
    assert len(defined) == len(set(defined)), f"{name}: duplicate labels"
    labels.add("eof")
    for m in re.finditer(r"(?i)\b(?:call|goto)\s+:([A-Za-z_]\w*)", "\n".join(_code_lines(name))):
        assert m.group(1).lower() in labels, f"{name}: missing label :{m.group(1)}"


@pytest.mark.parametrize("name", CMD_FILES)
def test_parentheses_balance_outside_quotes(name):
    depth = 0
    for line in _code_lines(name):
        line = re.sub(r"(?i)\becho\(", "echo ", line)  # echo( prints a line; it opens no block
        in_quote = False
        prev = ""
        for ch in line:
            if ch == '"':
                in_quote = not in_quote
            elif not in_quote and prev != "^":
                if ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
                    assert depth >= 0, f"{name}: stray ) in {line!r}"
            prev = ch
        assert not in_quote, f"{name}: unbalanced quote in {line!r}"
    assert depth == 0, f"{name}: unclosed ( block"


@pytest.mark.parametrize("name", CMD_FILES)
def test_no_where_for_pass_fail(name):
    # `where` fails when PATHEXT or PATH is damaged, even though the file exists.
    for line in _code_lines(name):
        assert not re.search(r"(?i)(^|[\s(&])where(\.exe)?\s", line), f"{name}: uses where: {line!r}"


def test_install_never_needs_powershell_scripts():
    # Group Policy blocked -ExecutionPolicy Bypass, so script modules and .ps1 installers fail.
    code = "\n".join(_code_lines("install.cmd"))
    for banned in ("Expand-Archive", "install.ps1", "| iex", "irm ", "-ExecutionPolicy Bypass"):
        assert banned not in code, banned


def test_install_unpacks_with_tar_then_dotnet():
    code = _text("install.cmd")
    tar = code.index(r'"%SystemRoot%\System32\tar.exe" -xf')
    dotnet = code.index("[IO.Compression.ZipFile]::ExtractToDirectory")
    assert tar < dotnet


def test_install_checks_download_is_a_real_zip():
    code = _text("install.cmd")
    assert "1048576" in code
    assert '"!UV_ZIP_HEAD:~0,2!"=="PK"' in code
    assert "proxy or security software" in code


def test_install_writes_log_and_downloads_into_tools():
    code = _text("install.cmd")
    assert 'set "LOG=%LHR_HERE%install.log"' in code
    assert 'set "TOOLS_UV=%LHR_HERE%.tools\\uv"' in code
    ignore = (ROOT / ".gitignore").read_text().splitlines()
    assert ".tools/" in ignore and "install.log" in ignore


def test_find_uv_search_order():
    text = _text("scripts/find-uv.cmd")
    order = [
        r"\.tools\uv\uv.exe",
        "%%~$PATH:I",
        r"%USERPROFILE%\.local\bin\uv.exe",
        r"%USERPROFILE%\.cargo\bin\uv.exe",
        r"%LOCALAPPDATA%\Microsoft\WinGet\Links\uv.exe",
        r"%LOCALAPPDATA%\Microsoft\WinGet\Packages\astral-sh.uv*",
        'call :try_dir "%%~D"',
        r'dir /s /b "%%~fD\uv.exe"',
    ]
    positions = [text.index(item) for item in order]
    assert positions == sorted(positions)
    code = [line.lower() for line in _code_lines("scripts/find-uv.cmd")]
    assert not any(line.startswith("setlocal") for line in code), "find-uv.cmd must hand UV_EXE back"


@pytest.mark.parametrize("name", ["install.cmd"])
def test_uv_is_called_by_full_path(name):
    code = _code_lines(name)
    assert any(re.search(r'call "%(~dp0|LHR_HERE%)scripts\\find-uv.cmd"', line) for line in code)
    for line in code:
        if line.startswith("echo") or "call :say" in line:
            continue
        assert not re.match(r"(?i)^uv\s", line), f"{name}: bare uv call: {line!r}"
    assert any('"%UV_EXE%" ' in line for line in code)


@pytest.mark.parametrize("name", ["install.cmd"])
def test_pathext_gets_a_default(name):
    assert 'if not defined PATHEXT set "PATHEXT=.COM;.EXE;.BAT;.CMD"' in _text(name)


def test_find_uv_never_rebuilds_path_from_registry():
    # 4974879 added `call set "PATH=%%B;%PATH%"` from reg query; after it `where` missed curl and winget.
    code = "\n".join(_code_lines("scripts/find-uv.cmd") + _code_lines("install.cmd"))
    assert not re.search(r'(?i)set "PATH=[^"]*(USER_PATH|%%B)', code)
    assert not re.search(r'(?i)call set "(LHR_USER_PATH|PATH)=', code)
    assert 'call :try_dir "%%~D"' in code  # each saved folder is checked on its own

INCOMPLETE_COPY_MESSAGE = "This copy is incomplete. Re-extract a fresh copy of the app ZIP."
REQUIRED_REPO_FILES = ("README.md", "pyproject.toml", "uv.lock", "lhr")


def test_install_checks_required_repo_files_before_uv_sync():
    text = _text("install.cmd")
    check_end = text.index("[OK]   repo files present")
    sync_at = text.index('"%UV_EXE%" sync --system-certs')
    assert check_end < sync_at
    check = text[:check_end]
    assert 'if not exist "README.md"' in check
    assert 'if not exist "pyproject.toml"' in check
    assert 'if not exist "uv.lock"' in check
    assert 'if not exist "lhr\\cli.py"' in check
    assert 'if not exist "frontend\\dist\\index.html"' in check
    for name in REQUIRED_REPO_FILES:
        assert f"set MISSING=%MISSING% {name}" in check
    assert "set MISSING=%MISSING% frontend\\dist\\index.html" in check
    assert f'call :say "{INCOMPLETE_COPY_MESSAGE}"' in check
    missing_block = check[check.index("if defined MISSING"):]
    assert 'set "FAILED=1"' in missing_block
    assert "goto :summary" in missing_block
    # The later frontend bundle check can stay as a second safety net.
    later = text[sync_at:]
    assert 'if not exist "frontend\\dist\\index.html"' in later


def test_install_does_not_assume_a_git_clone():
    text = _text("install.cmd")
    assert "Git is assumed already installed because you cloned the repo." not in text
    assert "Git is not required to install from a ZIP or a folder copy." in text


def test_install_uses_system_certs():
    text = _text("install.cmd")
    assert 'set "UV_SYSTEM_CERTS=1"' in text
    assert "--system-certs" in text
    assert "UV_NATIVE_TLS" not in text
    assert "--native-tls" not in text


@pytest.mark.parametrize("name", ["install.cmd", *VBS_FILES])
def test_launchers_use_python_module_not_lhr_exe(name):
    """Application Control blocks unsigned .venv\\Scripts\\lhr.exe (os error 4551)."""
    text = _text(name)
    assert "-m lhr" in text
    assert "run lhr " not in text
    if name.endswith(".vbs"):
        assert r"runtime\python\python.exe" in text
        assert "-s -m lhr" in text


def test_python_m_lhr_invokes_cli_main():
    """`python -m lhr` must call lhr.cli.main through the signed interpreter."""
    code = (
        "import runpy\n"
        "from unittest.mock import patch\n"
        "with patch('lhr.cli.main', return_value=0) as main:\n"
        "    try:\n"
        "        runpy.run_module('lhr', run_name='__main__')\n"
        "    except SystemExit as exc:\n"
        "        assert exc.code == 0, exc.code\n"
        "    else:\n"
        "        raise SystemExit('python -m lhr did not exit')\n"
        "    assert main.call_count == 1\n"
        "    assert main.call_args.args == ()\n"
        "    assert main.call_args.kwargs == {}\n"
    )
    env = os.environ.copy()
    env["PYTHONPATH"] = str(ROOT) + os.pathsep + env.get("PYTHONPATH", "")
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def _label_body(text: str, start: str, end: str) -> str:
    """Body of a batch label, from the line after :start through the line before :end."""
    match = re.search(rf"(?m)^:{re.escape(start)}\b", text)
    assert match, f"missing label :{start}"
    rest = text[match.end() :]
    end_match = re.search(rf"(?m)^:{re.escape(end)}\b", rest)
    assert end_match, f"missing label :{end} after :{start}"
    return rest[: end_match.start()]


def test_install_falls_back_when_application_control_blocks_uv_python():
    """Error 4551 is Smart App Control / WDAC blocking uv's unsigned Python.

    cmd.exe cannot run here, so this pins the fallback: detect 4551, prefer a
    signed Python 3.12+, optionally install Python.Python.3.12 with winget,
    drop the partial .venv, and retry uv sync without downloading a Python.
    """
    text = _text("install.cmd")
    code = "\n".join(_code_lines("install.cmd"))

    handler = _label_body(text, "uv_sync_app_control", "find_signed_python312")
    assert 'findstr /C:"4551" /C:"Application Control" "%STEP_OUT%"' in handler
    assert "if errorlevel 1 exit /b 1" in handler
    assert "Application Control blocked uv's Python, error 4551." in handler

    # A non-4551 failure still uses the original message and summary exit.
    main = text[: re.search(r"(?m)^:say\b", text).start()]
    assert 'call :run "%UV_EXE%" sync --system-certs' in main
    assert "call :uv_sync_app_control" in main
    assert 'call :say "[FAIL] uv sync failed."' in main
    assert main.index("call :uv_sync_app_control") < main.index('call :say "[FAIL] uv sync failed."')
    fail_tail = main.split('call :say "[FAIL] uv sync failed."', 1)[1]
    assert 'set "FAILED=1"' in fail_tail
    assert "goto :summary" in fail_tail

    finder = _label_body(text, "find_signed_python312", "try_py_tag")
    py_order = [
        "call :try_py_tag 3.12",
        "call :try_py_tag 3.13",
        "call :try_py_tag 3.14",
        r"%LOCALAPPDATA%\Programs\Python\Python312\python.exe",
        r"%LOCALAPPDATA%\Programs\Python\Python313\python.exe",
        r"%LOCALAPPDATA%\Programs\Python\Python314\python.exe",
        r"C:\Program Files\Python312\python.exe",
        r"C:\Program Files\Python313\python.exe",
        r"C:\Program Files\Python314\python.exe",
    ]
    positions = [finder.index(item) for item in py_order]
    assert positions == sorted(positions)
    assert 'py -%PY_TAG% -c "import sys;print(sys.executable)"' in _label_body(
        text, "try_py_tag", "try_signed_python"
    )

    # Python 3.10 / 3.11 and a Python31* glob must not be treated as 3.12+.
    assert "Python310" not in text
    assert "Python311" not in text
    assert "Python31*" not in text
    assert not re.search(r"Python3\d?\*", code)
    assert "3.10" not in code
    assert "3.11" not in code
    assert "py -3.10" not in text
    assert "py -3.11" not in text

    checker = _label_body(text, "try_signed_python", "winget_python312")
    # findstr treats \" inside /C:"..." as an escaped quote, so the trailing
    # backslash never matches. /L keeps \WindowsApps literal.
    assert r'findstr /I /L /C:"\WindowsApps"' in checker
    assert r'\WindowsApps\"' not in text
    assert "Skipping WindowsApps Python stub" in checker
    assert '"%PY_CANDIDATE%" --version' in checker
    assert 'sys.version_info>=(3,12)' in checker
    assert checker.index('"%PY_CANDIDATE%" --version') < checker.index("sys.version_info>=(3,12)")
    for line in _code_lines("install.cmd"):
        lowered = line.lower()
        if "windowsapps" not in lowered:
            continue
        assert (
            "winget.exe" in lowered or "findstr" in lowered or "call :say" in lowered
        ), line

    winget = _label_body(text, "winget_python312", "uv_sync_retry_system")
    # `where winget` is not used: where fails when PATHEXT is damaged.
    assert not re.search(r"(?i)(^|[\s(&])where(\.exe)?\s", "\n".join(_code_lines("install.cmd")))
    assert r"%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe" in winget
    assert "winget --version" in winget
    assert (
        "install --id Python.Python.3.12 -e --source winget "
        "--accept-package-agreements --accept-source-agreements"
    ) in winget
    assert r"%LOCALAPPDATA%\Programs\Python\Python312\python.exe" in winget
    assert r"C:\Program Files\Python312\python.exe" in winget
    assert "Python313" not in winget
    assert "Python314" not in winget

    retry = _label_body(text, "uv_sync_retry_system", "uv_sync_system_failed")
    assert 'if exist ".venv" rd /s /q ".venv"' in retry
    assert 'set "UV_PYTHON_DOWNLOADS=never"' in retry
    assert (
        'call :run "%UV_EXE%" sync --system-certs --python-preference only-system --python "%SIGNED_PYTHON%"'
        in retry
    )
    assert retry.index('set "UV_PYTHON_DOWNLOADS=never"') < retry.index("--python-preference only-system")
    assert "--native-tls" not in retry
    assert "UV_NATIVE_TLS" not in retry

    failed = _label_body(text, "uv_sync_system_failed", "uv_sync_need_python_org")
    assert 'set "UV_PYTHON_DOWNLOADS="' in failed
    assert "goto :uv_sync_need_python_org" in failed

    message = text.split("\n:uv_sync_need_python_org", 1)[1]
    assert "https://www.python.org/downloads/windows/" in message
    assert "re-run install.cmd" in message
    assert text.count("goto :uv_sync_need_python_org") >= 2


def test_make_release_zip_delegates_to_make_dist_zip():
    text = _text("scripts/make-release-zip.cmd")
    data = (ROOT / "scripts/make-release-zip.cmd").read_bytes()
    assert b"\r\n" in data
    assert data.count(b"\n") == data.count(b"\r\n")
    assert r'call "%~dp0..\make-dist-zip.cmd" %*' in text
    code = "\n".join(_code_lines("scripts/make-release-zip.cmd"))
    assert "make-dist-zip.cmd" in code
    assert "%*" in code
    assert "git archive" not in code
    assert "git " not in code


def test_git_archive_includes_required_repo_files(tmp_path):
    import subprocess
    import zipfile

    out = tmp_path / "release.zip"
    subprocess.run(
        ["git", "archive", "--format=zip", "-o", str(out), "HEAD"],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    assert out.is_file() and out.stat().st_size > 0
    with zipfile.ZipFile(out) as zf:
        names = set(zf.namelist())
    assert "README.md" in names
    assert "pyproject.toml" in names
    assert "uv.lock" in names
    assert "frontend/dist/index.html" in names or any(
        name.endswith("frontend/dist/index.html") for name in names
    )
    assert any(name == "lhr/" or name.startswith("lhr/") for name in names)
    assert not any(name.startswith(".venv/") or name.startswith("node_modules/") for name in names)


def _pyproject_version() -> str:
    lines = [
        line
        for line in (ROOT / "pyproject.toml").read_text().splitlines()
        if line.startswith("version = ")
    ]
    assert len(lines) == 1, lines
    match = re.fullmatch(r'version = "([^"]+)"', lines[0])
    assert match, lines[0]
    return match.group(1)


def test_version_sources_stay_in_sync():
    """pyproject.toml is the version. The other release files must match it."""
    version = _pyproject_version()
    assert version != "0.1.0"
    assert f'__version__ = "{version}"' in (ROOT / "lhr" / "__init__.py").read_text(encoding="utf-8")

    package = json.loads((ROOT / "frontend" / "package.json").read_text(encoding="utf-8"))
    lock = json.loads((ROOT / "frontend" / "package-lock.json").read_text(encoding="utf-8"))
    assert package["version"] == version
    assert lock["version"] == version
    assert lock["packages"][""]["version"] == version

    uv_lock = (ROOT / "uv.lock").read_text(encoding="utf-8")
    match = re.search(r'(?m)^name = "local-html-reader"\nversion = "([^"]+)"\n', uv_lock)
    assert match is not None
    assert match.group(1) == version

    from fastapi.testclient import TestClient

    from lhr import __version__
    from lhr.app import create_app

    assert __version__ == version
    health = TestClient(create_app()).get("/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok", "version": version}


def _dist_zip_sources() -> list[str]:
    sources: list[str] = []
    for line in _code_lines("make-dist-zip.cmd"):
        copied = re.search(r'(?i)call :copy_one "([^"]+)"', line)
        if copied:
            sources.append(copied.group(1))
        staged = re.search(r'(?i)^robocopy "([^"]+)"', line)
        if staged:
            sources.append(staged.group(1))
    return sources


DIST_TEXT_FILES = (
    "README.md",
    "pyproject.toml",
    "LICENSE",
    "start-browser.vbs",
    "start-webview.vbs",
)

# Top-level names :zip_stage passes to tar.exe. A trailing "." makes tar store a literal "." folder.
DIST_ZIP_TAR_NAMES = (
    "LICENSE",
    "README.md",
    "frontend",
    "lhr",
    "pyproject.toml",
    "runtime",
    "start-browser.vbs",
    "start-webview.vbs",
)


def _distributed_text_files() -> list[Path]:
    files = [ROOT / name for name in DIST_TEXT_FILES]
    files.extend(sorted((ROOT / "lhr").rglob("*.py")))
    return files


def test_distributed_files_omit_this_projects_github_repo():
    """ZIP users must not be sent back to this project's GitHub repository."""
    patterns = (
        re.compile(r"primalbeast", re.IGNORECASE),
        re.compile(r"github\.com/primalBeast"),
        re.compile(r"ZIP from GitHub"),
    )
    for path in _distributed_text_files():
        text = path.read_text(encoding="utf-8")
        for pattern in patterns:
            match = pattern.search(text)
            assert match is None, f"{path.relative_to(ROOT)} contains {match.group(0)!r}"


def test_zip_stage_lists_explicit_names_not_dot():
    text = _text("make-dist-zip.cmd")
    body = _label_body(text, "zip_stage", "zip_powershell")
    tar_lines = [
        line.strip()
        for line in body.splitlines()
        if "tar.exe" in line.lower() and "-cf" in line
    ]
    assert len(tar_lines) == 1, tar_lines
    line = tar_lines[0]
    assert line.startswith('"%SystemRoot%\\System32\\tar.exe" -a -cf "%OUT%" -C "%STAGE%" ')
    names = line.split()[6:]
    assert names == list(DIST_ZIP_TAR_NAMES)
    assert "." not in names
    assert not line.endswith(" .")


def test_make_dist_zip_is_an_explicit_runtime_allowlist():
    path = ROOT / "make-dist-zip.cmd"
    data = path.read_bytes()
    assert b"\r\n" in data
    assert data.count(b"\n") == data.count(b"\r\n"), "make-dist-zip.cmd has bare LF line endings"
    text = _text("make-dist-zip.cmd")
    code = "\n".join(_code_lines("make-dist-zip.cmd"))

    assert 'findstr /b /c:"version = "' in text
    assert "%%~V" in text
    assert r"set " + '"OUT=%CD%\\local-html-reader-v%VERSION%.zip"' in text
    assert "%TEMP%" in code
    assert "rd /s /q" in code
    assert r"%SystemRoot%\System32\tar.exe" in code
    assert "-a -cf" in code
    assert "Compress-Archive" in code
    assert "Get-ChildItem -Force -LiteralPath $env:STAGE" in code
    assert "Join-Path $env:STAGE '*'" not in code
    assert "git " not in code

    assert 'if not exist "frontend\\dist\\index.html"' in code
    assert "[FAIL] frontend\\dist\\index.html is missing." in text
    assert "/XD __pycache__" in code
    assert "/XF *.pyc *.pyo *.log *.zip" in code

    sources = _dist_zip_sources()
    assert sources == [
        "README.md",
        "pyproject.toml",
        "LICENSE",
        "start-browser.vbs",
        "start-webview.vbs",
        "lhr",
        r"frontend\dist",
        "runtime",
    ]
    for required in (
        "README.md",
        "pyproject.toml",
        "LICENSE",
        "start-browser.vbs",
        "start-webview.vbs",
        r"lhr\cli.py",
        r"frontend\dist\index.html",
        r"runtime\python\python.exe",
        r"runtime\site-packages",
    ):
        assert required in code
    for dropped in ("install.cmd", "uv.lock", ".python-version", "find-uv.cmd", "scripts\\"):
        assert dropped not in code, dropped
        assert dropped not in sources
    assert "side-by-side.html" not in text

    for banned in (
        ".git\\",
        ".gitignore",
        ".gitattributes",
        "RELEASE-NOTES.html",
        "AGENTS.md",
        "docs\\",
        "tests\\",
        "frontend\\src",
        "node_modules",
        "frontend\\package",
        ".venv\\",
        "make-dist-zip.cmd",
        "make-release-zip.cmd",
    ):
        assert banned not in code, banned
        assert banned not in sources
    for gone in ("start.cmd", "start.vbs", "start-webview.cmd", "minimize-console.ps1"):
        assert f'"{gone}"' not in text
        assert gone not in sources


def _vbs_code(name: str) -> str:
    """VBScript with comment lines removed, so assertions hit real statements."""
    lines = []
    for raw in _text(name).splitlines():
        line = raw.strip()
        if not line or line.startswith("'"):
            continue
        lines.append(line)
    return "\n".join(lines)


@pytest.mark.parametrize("name", VBS_FILES)
def test_vbs_launcher_uses_crlf_and_option_explicit(name):
    data = (ROOT / name).read_bytes()
    assert b"\r\n" in data
    assert data.count(b"\n") == data.count(b"\r\n"), f"{name} has bare LF line endings"
    text = _text(name)
    assert "Option Explicit" in text
    assert re.search(r"(?m)^Const SW_SHOWMINNOACTIVE = 7\r?$", text)
    assert re.search(
        r'sh\.Run\(q & dir & "\\runtime\\python\\python\.exe" & q & " -s -m lhr serve --(open|webview)", SW_SHOWMINNOACTIVE, True\)',
        text,
    )
    assert 'sh.Environment("PROCESS")("PYTHONPATH") = dir & ";" & dir & "\\runtime\\site-packages"' in text


@pytest.mark.parametrize("name", VBS_FILES)
def test_vbs_launchers_are_self_contained(name):
    text = _text(name)
    code = _vbs_code(name)
    assert "start.cmd" not in text
    assert "start-webview.cmd" not in text
    assert "minimize-console.ps1" not in text
    # uv.exe is resolved in VBScript. find-uv.cmd stays for install.cmd only.
    assert "find-uv.cmd" not in code
    assert "FindUv" not in text
    assert "cmd.exe /v:on" not in code.lower()
    assert "lhr-find-uv-" not in code
    assert "-s -m lhr" in code
    assert "run lhr" not in text
    assert ".venv" not in text
    assert "uv.exe" not in text.lower()
    assert "install.cmd" not in text
    assert "primalBeast" not in text
    assert "github.com" not in text.lower()
    assert r"runtime\python\python.exe" in code
    assert r"runtime\site-packages" in code
    assert r"frontend\dist\index.html" in code
    assert "FolderExists" in code and "FileExists" in code
    assert 'sh.Environment("PROCESS")("PYTHONPATH") = dir & ";" & dir & "\\runtime\\site-packages"' in code
    assert "MsgBox" in code
    assert "WScript.Quit 1" in code
    # A missing bundled runtime quits before python.exe is started.
    ready = code.index("RuntimeReady()")
    quit_missing = code.index("WScript.Quit 1")
    launch = code.index("-s -m lhr serve")
    assert ready < quit_missing < launch


def test_deleted_windows_launchers_are_gone():
    for name in ("start.cmd", "start.vbs", "start-webview.cmd", "scripts/minimize-console.ps1"):
        assert not (ROOT / name).exists(), name
    assert (ROOT / "scripts" / "find-uv.cmd").is_file()


def test_start_browser_vbs_opens_an_existing_listener():
    text = _text("start-browser.vbs")
    code = _vbs_code("start-browser.vbs")
    assert "-s -m lhr serve --open" in code
    assert r"runtime\python\python.exe" in code
    assert "serve --webview" not in text
    assert ":8766" in code
    assert "LISTENING" in code
    assert "netstat.exe" in code
    assert "findstr.exe" in code
    assert "http://127.0.0.1:8766" in code
    assert "WScript.Quit 0" in code
    # Probe first, then open the browser, and do not start the server on that path.
    probe = code.index('q & ":8766"')
    opened = code.index('sh.Run "http://127.0.0.1:8766", 1, False')
    assert "WScript.Quit 0" in code[opened:probe]


def test_start_browser_vbs_checks_health_version_before_reusing_port():
    """Reuse :8766 only when GET /health version matches pyproject.toml."""
    text = _text("start-browser.vbs")
    code = _vbs_code("start-browser.vbs")
    assert "http://127.0.0.1:8766/health" in code
    assert "pyproject.toml" in code
    assert 'version = "' in code

    gate = code.index("If PortListening() Then")
    opened = code.index('sh.Run "http://127.0.0.1:8766", 1, False')
    between = code[gate:opened]
    assert "HealthVersionMatches()" in between
    assert "WScript.Quit 0" not in between

    after = code[opened:]
    quit_ok = after.index("WScript.Quit 0")
    box = after.index("MsgBox")
    quit_bad = after.index("WScript.Quit 1")
    assert quit_ok < box < quit_bad
    warning = after[box:quit_bad]
    assert "port 8766" in warning
    assert "older" in warning.lower() and "different" in warning.lower()
    assert "Local HTML Reader window" in warning
    assert "minimized console" in warning
    assert "ServerCommand()" not in after[:quit_bad]

    match_fn = code.index("Function HealthVersionMatches()")
    match_body = code[match_fn:code.index("End Function", match_fn)]
    assert "http://127.0.0.1:8766/health" in match_body
    assert "PackagedVersion()" in match_body

    packaged = code.index("Function PackagedVersion()")
    packaged_body = code[packaged:code.index("End Function", packaged)]
    assert "pyproject.toml" in packaged_body
    assert 'version = "' in packaged_body

    # The running copy's version comes from the /health JSON, not from the open port alone.
    assert "JsonVersion(" in match_body
    assert code.index("Function JsonVersion(") > match_fn


def test_start_webview_vbs_keeps_splash_and_log():
    text = _text("start-webview.vbs")
    code = _vbs_code("start-webview.vbs")
    assert "-s -m lhr serve --webview" in code
    assert "serve --open" not in code
    assert r"lhr\assets\splash.hta" in code
    assert "lhr-splash.owner" in code
    assert "age < 30" in code
    assert "mshta.exe" in code
    assert 'env("LHR_WEBVIEW_LOG") = logPath' in code
    assert "webview.log" in code
    assert "LHR_WEBVIEW_GPU=" in code
    assert "python: " in code
    assert "The bundled Python runtime or the app page is missing." in code
    assert "start-webview.vbs: app exited with code" in code
    assert "install.cmd" not in text
    assert "uv.exe" not in text.lower()
    # A second window is allowed. Only the browser launcher treats :8766 as "already running".
    assert "LISTENING" not in code
    assert "netstat.exe" not in code


def _vbs_function(code: str, name: str) -> str:
    marker = f"Function {name}("
    start = code.index(marker)
    end = code.index("End Function", start)
    return code[start : end + len("End Function")]


def _cmd_exe_payloads(code: str) -> list[str]:
    """Blocks that build a cmd.exe command, quotes included."""
    lines = code.splitlines()
    payloads: list[str] = []
    buf: list[str] = []
    active = False
    for line in lines:
        stripped = line.strip()
        starts_build = bool(re.match(r"(?i)(inner|cmd)\s*=", stripped))
        has_cmd = "cmd.exe" in stripped.lower()
        if starts_build or (active and stripped.lower().startswith("inner")):
            active = True
            buf.append(stripped)
            continue
        if active and has_cmd:
            buf.append(stripped)
            payloads.append("\n".join(buf))
            buf = []
            active = False
            continue
        if active:
            if any("cmd.exe" in part.lower() for part in buf):
                payloads.append("\n".join(buf))
            buf = []
            active = False
        if has_cmd:
            payloads.append(stripped)
    if buf and any("cmd.exe" in part.lower() for part in buf):
        payloads.append("\n".join(buf))
    return payloads


def _has_unparenthesized_if_and(text: str) -> bool:
    """cmd.exe treats every `&` after an unparenthesized `if` as part of that if."""
    for match in re.finditer(r"(?i)\bif\b", text):
        rest = text[match.end() :]
        for ch in rest:
            if ch in "\r\n)":
                break
            if ch == "&":
                return True
    return False


@pytest.mark.parametrize("name", VBS_FILES)
def test_vbs_launches_bundled_python_without_uv(name):
    """The Windows app starts runtime\\python\\python.exe directly.

    PYTHONPATH is replaced for this process so an ambient value cannot hide the
    bundled site-packages. The port probe is the only cmd.exe use, and it must
    not chain an unparenthesized `if` with `&`.
    """
    code = _vbs_code(name)
    assert "find-uv.cmd" not in code
    assert "FindUv" not in code
    assert "cmd.exe /v:on" not in code.lower()
    assert "lhr-find-uv-" not in code
    assert "UV_EXE=" not in code
    assert ".venv" not in code
    assert "uv.exe" not in code.lower()
    assert "install.cmd" not in code
    for block in _cmd_exe_payloads(code):
        payload = "".join(re.findall(r'"([^"]*)"', block))
        assert not _has_unparenthesized_if_and(payload), block
        assert not _has_unparenthesized_if_and(block), block
        assert "find-uv.cmd" not in block
        assert "uv.exe" not in payload.lower()

    assert r'runtime\python\python.exe' in code
    assert r'runtime\site-packages' in code
    assert r'frontend\dist\index.html' in code
    assert 'sh.Environment("PROCESS")("PYTHONPATH") = dir & ";" & dir & "\\runtime\\site-packages"' in code
    assert not re.search(r'Environment\("PROCESS"\)\("PATH"\)\s*=', code)
    assert not re.search(r'Environment\("PROCESS"\)\("PYTHONPATH"\)\s*=\s*sh\.', code)
    # No recursive `dir /s` walk. That stays in install.cmd only.
    assert "dir /s" not in code

    direct = re.search(
        r'sh\.Run\(q & dir & "\\runtime\\python\\python\.exe" & q & " -s -m lhr serve --(open|webview)", SW_SHOWMINNOACTIVE, True\)',
        code,
    )
    assert direct, code
    py_assign = code.index('sh.Environment("PROCESS")("PYTHONPATH")')
    assert py_assign < code.index(direct.group(0))
    if name == "start-browser.vbs":
        assert direct.group(1) == "open"
        assert "cmd.exe" in code  # port probe only
        assert code.count("cmd.exe") == 1
    else:
        assert direct.group(1) == "webview"
        assert "cmd.exe" not in code.lower()
        assert 'env("LHR_WEBVIEW_LOG") = logPath' in code


def test_vbs_runtime_checks_match():
    browser = _vbs_code("start-browser.vbs")
    webview = _vbs_code("start-webview.vbs")
    for name in ("RuntimeReady", "MissingRuntimeText"):
        assert _vbs_function(browser, name) == _vbs_function(webview, name)


def test_readme_windows_start_is_double_click_without_install_cmd():
    text = _text("README.md")
    assert "install.cmd" not in text
    assert "primalBeast" not in text
    assert "github.com/primalBeast" not in text
    assert "start-webview.vbs" in text
    assert "start-browser.vbs" in text
    assert "double-click" in text.lower()
    assert "runtime\\" in text or "runtime/" in text


def test_unparenthesized_if_and_detector_catches_the_old_launcher():
    old = (
        'inner = "if not defined SystemRoot set " & q & "SystemRoot=C:\\Windows" & q\n'
        'inner = inner & "& call " & q & finder & q\n'
        'cmd = "cmd.exe /v:on /c " & q & inner & q'
    )
    blocks = _cmd_exe_payloads(old)
    assert blocks
    payload = "".join(re.findall(r'"([^"]*)"', "\n".join(blocks)))
    assert _has_unparenthesized_if_and(payload)
    safe = 'cmd = "cmd.exe /c " & q & inner & q'
    assert not _has_unparenthesized_if_and("".join(re.findall(r'"([^"]*)"', safe)))

