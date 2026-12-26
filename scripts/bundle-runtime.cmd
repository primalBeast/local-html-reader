@echo off
setlocal EnableExtensions
rem Populate runtime\python and runtime\site-packages from the locked Windows deps.
cd /d "%~dp0.."
call "%~dp0find-uv.cmd"
if not defined UV_EXE (
  echo [FAIL] uv could not be found.
  exit /b 1
)
"%UV_EXE%" run python "%~dp0bundle_runtime.py" %*
set "RC=%ERRORLEVEL%"
exit /b %RC%
