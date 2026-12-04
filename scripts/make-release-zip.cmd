@echo off
setlocal EnableExtensions
cd /d "%~dp0.."

rem Build a clean zip from a committed revision with git archive.
rem Usage: scripts\make-release-zip.cmd [revision]
rem The default revision is HEAD. Uncommitted and untracked files are not included.
rem If tracked files are modified, the script refuses unless you pass a revision.

set "REV_GIVEN=%~1"
if not defined REV_GIVEN (
  set "REV=HEAD"
) else (
  set "REV=%REV_GIVEN%"
)

git --version >nul 2>&1
if errorlevel 1 (
  echo This script needs Git to build a clean zip from a commit.
  exit /b 1
)

git rev-parse --verify "%REV%" >nul 2>&1
if errorlevel 1 (
  echo Unknown revision: %REV%
  exit /b 1
)

for /f "usebackq delims=" %%H in (`git rev-parse --short "%REV%"`) do set "SHORT=%%H"
if not defined SHORT (
  echo Could not read the short hash for %REV%.
  exit /b 1
)

set "VERSION="
for /f "usebackq tokens=3 delims= " %%V in (`findstr /b /c:"version = " pyproject.toml`) do set "VERSION=%%~V"
if not defined VERSION (
  echo Could not read the version from pyproject.toml.
  exit /b 1
)

set "DIRTY_TRACKED="
set "UNTRACKED="
rem Porcelain lines other than untracked "??" mean a tracked file was changed.
for /f "usebackq delims=" %%L in (`git status --porcelain --untracked-files=no`) do set "DIRTY_TRACKED=1"
for /f "usebackq delims=" %%L in (`git ls-files --others --exclude-standard`) do set "UNTRACKED=1"

if defined DIRTY_TRACKED if not defined REV_GIVEN (
  echo [FAIL] Tracked files have uncommitted changes.
  echo        Commit or stash them first. To zip a specific commit anyway, pass that revision as an argument.
  exit /b 1
)
if defined DIRTY_TRACKED (
  echo [WARN] Tracked files have uncommitted changes.
  echo        This zip is built from %REV% at %SHORT% only, so those changes are not included.
)
if defined UNTRACKED (
  echo [WARN] The working tree has untracked files.
  echo        This zip is built from %REV% at %SHORT% only, so those local files are not included.
)

set "BASENAME=local-html-reader-%VERSION%-%SHORT%"
set "OUT=%CD%\%BASENAME%.zip"
if exist "%OUT%" del "%OUT%"

git archive --format=zip --prefix="%BASENAME%/" -o "%OUT%" --worktree-attributes "%REV%"
if errorlevel 1 (
  echo git archive failed.
  exit /b 1
)

echo Created %OUT%
echo It contains the committed files from %REV% at %SHORT% and does not include .venv, node_modules, or other local files.
exit /b 0
