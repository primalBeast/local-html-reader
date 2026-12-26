"""sys.path bootstrap in lhr/__main__.py for the bundled Windows runtime."""

from __future__ import annotations

import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MAIN_SOURCE = (ROOT / "lhr" / "__main__.py").read_text(encoding="utf-8")


def _write_package(repo: Path, *, with_site: bool) -> Path:
    package = repo / "lhr"
    package.mkdir(parents=True)
    (package / "__init__.py").write_text("", encoding="utf-8")
    (package / "cli.py").write_text(
        "import sys\nSEEN = list(sys.path)\n\ndef main():\n    return 0\n",
        encoding="utf-8",
    )
    (package / "__main__.py").write_text(MAIN_SOURCE, encoding="utf-8")
    site = repo / "runtime" / "site-packages"
    if with_site:
        site.mkdir(parents=True)
        (site / "lhr_bundled_marker.py").write_text("TOKEN = 'site'\n", encoding="utf-8")
    return site.resolve()


def _run(
    repo: Path,
    site: Path,
    body: str,
    extra_env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    script = repo.parent / "check_bootstrap.py"
    script.write_text(textwrap.dedent(body), encoding="utf-8")
    env = os.environ.copy()
    env.pop("PYTHONPATH", None)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    if extra_env:
        env.update(extra_env)
    return subprocess.run(
        [sys.executable, "-s", str(script), str(repo.resolve()), str(site), str(ROOT)],
        cwd=repo.parent,
        env=env,
        capture_output=True,
        text=True,
    )


def test_main_source_inserts_site_packages_at_front():
    gate = '_BUNDLED_WINDOWS = sys.platform == "win32" and sys.prefix == sys.base_prefix'
    assert gate in MAIN_SOURCE
    assert "if _BUNDLED_WINDOWS and _SITE_PACKAGES.is_dir():" in MAIN_SOURCE
    assert "sys.path.insert(0, _site_packages)" in MAIN_SOURCE
    assert "if _site_packages not in sys.path:" in MAIN_SOURCE
    gate_at = MAIN_SOURCE.index(gate)
    insert_at = MAIN_SOURCE.index("sys.path.insert(0, _site_packages)")
    import_at = MAIN_SOURCE.index("from lhr.cli import main")
    assert gate_at < insert_at < import_at


def test_windows_non_venv_inserts_runtime_site_packages_at_front(tmp_path: Path):
    repo = tmp_path / "repo"
    site = _write_package(repo, with_site=True)
    result = _run(
        repo,
        site,
        """
        import sys
        from pathlib import Path

        sys.platform = "win32"
        sys.prefix = sys.base_prefix
        assert sys.prefix == sys.base_prefix

        repo, site, root = (Path(p).resolve() for p in sys.argv[1:4])
        sys.path = [
            p for p in sys.path
            if p and Path(p).resolve() not in {repo, site, root}
        ]
        sys.path.insert(0, str(repo))
        assert str(site) not in sys.path
        import runpy
        runpy.run_module("lhr", run_name="__main__")
        import lhr.cli as cli
        import lhr_bundled_marker
        assert Path(sys.path[0]).resolve() == site
        assert Path(cli.SEEN[0]).resolve() == site
        assert [Path(p).resolve() for p in sys.path].count(site) == 1
        assert lhr_bundled_marker.TOKEN == "site"
        """,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_main_leaves_site_packages_in_place_when_already_on_sys_path(tmp_path: Path):
    repo = tmp_path / "repo"
    site = _write_package(repo, with_site=True)
    result = _run(
        repo,
        site,
        """
        import sys
        from pathlib import Path

        sys.platform = "win32"
        sys.prefix = sys.base_prefix
        assert sys.prefix == sys.base_prefix

        repo, site, root = (Path(p).resolve() for p in sys.argv[1:4])
        sys.path = [
            p for p in sys.path
            if p and Path(p).resolve() not in {repo, site, root}
        ]
        sys.path.insert(0, str(repo))
        sys.path.append(str(site))
        import runpy
        runpy.run_module("lhr", run_name="__main__")
        import lhr.cli as cli
        assert Path(sys.path[0]).resolve() == repo
        assert Path(cli.SEEN[0]).resolve() == repo
        assert [Path(p).resolve() for p in sys.path].count(site) == 1
        """,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_main_skips_bootstrap_when_runtime_site_packages_is_absent(tmp_path: Path):
    repo = tmp_path / "repo"
    site = _write_package(repo, with_site=False)
    result = _run(
        repo,
        site,
        """
        import sys
        from pathlib import Path

        sys.platform = "win32"
        sys.prefix = sys.base_prefix
        assert sys.prefix == sys.base_prefix

        repo, site, root = (Path(p).resolve() for p in sys.argv[1:4])
        sys.path = [
            p for p in sys.path
            if p and Path(p).resolve() not in {repo, site, root}
        ]
        sys.path.insert(0, str(repo))
        import runpy
        runpy.run_module("lhr", run_name="__main__")
        import lhr.cli as cli
        assert all(Path(p).resolve() != site for p in sys.path if p)
        assert Path(cli.SEEN[0]).resolve() == repo
        """,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_non_windows_skips_runtime_site_packages(tmp_path: Path):
    repo = tmp_path / "repo"
    site = _write_package(repo, with_site=True)
    result = _run(
        repo,
        site,
        """
        import importlib.util
        import sys
        from pathlib import Path

        sys.platform = "linux"
        sys.prefix = sys.base_prefix
        assert sys.prefix == sys.base_prefix

        repo, site, root = (Path(p).resolve() for p in sys.argv[1:4])
        sys.path = [
            p for p in sys.path
            if p and Path(p).resolve() not in {repo, site, root}
        ]
        sys.path.insert(0, str(repo))
        assert str(site) not in sys.path
        import runpy
        runpy.run_module("lhr", run_name="__main__")
        import lhr.cli as cli
        assert all(Path(p).resolve() != site for p in sys.path if p)
        assert Path(cli.SEEN[0]).resolve() == repo
        assert importlib.util.find_spec("lhr_bundled_marker") is None
        """,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def test_windows_venv_skips_runtime_site_packages(tmp_path: Path):
    repo = tmp_path / "repo"
    site = _write_package(repo, with_site=True)
    result = _run(
        repo,
        site,
        """
        import importlib.util
        import sys
        from pathlib import Path

        sys.platform = "win32"
        sys.prefix = sys.base_prefix + "-venv"
        assert sys.prefix != sys.base_prefix

        repo, site, root = (Path(p).resolve() for p in sys.argv[1:4])
        sys.path = [
            p for p in sys.path
            if p and Path(p).resolve() not in {repo, site, root}
        ]
        sys.path.insert(0, str(repo))
        assert str(site) not in sys.path
        import runpy
        runpy.run_module("lhr", run_name="__main__")
        import lhr.cli as cli
        assert all(Path(p).resolve() != site for p in sys.path if p)
        assert Path(cli.SEEN[0]).resolve() == repo
        assert importlib.util.find_spec("lhr_bundled_marker") is None
        """,
    )
    assert result.returncode == 0, result.stdout + result.stderr


_RUNTIME_BOOTSTRAP = """
import sys
from pathlib import Path

repo, site, root = (Path(p).resolve() for p in sys.argv[1:4])
sys.path.insert(0, str(repo))
import runpy
runpy.run_module("lhr", run_name="__main__")
"""


def test_required_runtime_pyds_exist_on_disk():
    dlls = ROOT / "runtime" / "python" / "DLLs"
    for name in ("_tkinter.pyd", "_socket.pyd", "_ssl.pyd", "_sqlite3.pyd"):
        assert (dlls / name).is_file(), name
    site = ROOT / "runtime" / "site-packages"
    assert list(site.glob("pydantic_core/_pydantic_core*.pyd"))
    assert (site / "cryptography" / "hazmat" / "bindings" / "_rust.pyd").is_file()
    assert list(site.glob("_cffi_backend*.pyd"))


def test_runtime_pyds_are_not_gitignored():
    if not (ROOT / ".git").exists():
        pytest.skip(".git is absent")
    paths = [
        "runtime/python/DLLs/_tkinter.pyd",
        "runtime/site-packages/cryptography/hazmat/bindings/_rust.pyd",
    ]
    result = subprocess.run(
        ["git", "check-ignore", "--no-index", "--", *paths],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 1, result.stdout + result.stderr
    assert result.stdout == ""


def test_import_exception_is_appended_to_webview_log(tmp_path: Path):
    repo = tmp_path / "repo"
    site = _write_package(repo, with_site=False)
    (repo / "lhr" / "cli.py").write_text("raise RuntimeError('boom-import')\n", encoding="utf-8")
    log_path = tmp_path / "nested" / "logs" / "webview.log"
    assert not log_path.parent.exists()
    env = {"LHR_WEBVIEW_LOG": str(log_path)}
    first = _run(repo, site, _RUNTIME_BOOTSTRAP, extra_env=env)
    assert first.returncode != 0, first.stdout + first.stderr
    assert "boom-import" in first.stderr
    text = log_path.read_text(encoding="utf-8")
    assert "Traceback (most recent call last):" in text
    assert "RuntimeError: boom-import" in text
    second = _run(repo, site, _RUNTIME_BOOTSTRAP, extra_env=env)
    assert second.returncode != 0
    appended = log_path.read_text(encoding="utf-8")
    assert appended.startswith(text)
    assert appended.count("RuntimeError: boom-import") == 2


def test_main_exception_is_appended_to_webview_log(tmp_path: Path):
    repo = tmp_path / "repo"
    site = _write_package(repo, with_site=False)
    (repo / "lhr" / "cli.py").write_text(
        "def main():\n    raise RuntimeError('boom-main')\n",
        encoding="utf-8",
    )
    log_path = tmp_path / "webview.log"
    result = _run(
        repo,
        site,
        _RUNTIME_BOOTSTRAP,
        extra_env={"LHR_WEBVIEW_LOG": str(log_path)},
    )
    assert result.returncode != 0, result.stdout + result.stderr
    assert "boom-main" in result.stderr
    text = log_path.read_text(encoding="utf-8")
    assert "Traceback (most recent call last):" in text
    assert "RuntimeError: boom-main" in text


def test_webview_log_write_errors_do_not_mask_startup_failure(tmp_path: Path):
    repo = tmp_path / "repo"
    site = _write_package(repo, with_site=False)
    (repo / "lhr" / "cli.py").write_text("raise RuntimeError('boom-import')\n", encoding="utf-8")
    blocker = tmp_path / "not-a-directory"
    blocker.write_text("x", encoding="utf-8")
    result = _run(
        repo,
        site,
        _RUNTIME_BOOTSTRAP,
        extra_env={"LHR_WEBVIEW_LOG": str(blocker / "webview.log")},
    )
    assert result.returncode != 0, result.stdout + result.stderr
    assert "boom-import" in result.stderr
    assert "Traceback (most recent call last):" in result.stderr
