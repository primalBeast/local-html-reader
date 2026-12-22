@echo off
setlocal EnableExtensions
cd /d "%~dp0"

rem Minimal Windows runtime zip. Git is not required.
rem Usage: make-dist-zip.cmd
rem Output: local-html-reader-v<VERSION>.zip in this folder.
rem Files are staged under %%TEMP%% and that folder is removed on success or failure.

set "RC=1"
set "STAGE="

if not exist "frontend\dist\index.html" (
  echo [FAIL] frontend\dist\index.html is missing.
  echo        Build the UI before making this zip.
  exit /b 1
)
dir /b "frontend\dist\assets\*.js" >nul 2>&1
if errorlevel 1 (
  echo [FAIL] No JS files in frontend\dist\assets. The UI bundle is incomplete.
  exit /b 1
)

set "VERSION="
for /f "usebackq tokens=3 delims= " %%V in (`findstr /b /c:"version = " pyproject.toml`) do set "VERSION=%%~V"
if not defined VERSION (
  echo [FAIL] Could not read version = "..." from pyproject.toml.
  exit /b 1
)

call :require "README.md"
if errorlevel 1 exit /b 1
call :require "pyproject.toml"
if errorlevel 1 exit /b 1
call :require "uv.lock"
if errorlevel 1 exit /b 1
call :require ".python-version"
if errorlevel 1 exit /b 1
call :require "LICENSE"
if errorlevel 1 exit /b 1
call :require "install.cmd"
if errorlevel 1 exit /b 1
call :require "start.cmd"
if errorlevel 1 exit /b 1
call :require "start.vbs"
if errorlevel 1 exit /b 1
call :require "start-webview.cmd"
if errorlevel 1 exit /b 1
call :require "start-webview.vbs"
if errorlevel 1 exit /b 1
call :require "side-by-side.html"
if errorlevel 1 exit /b 1
call :require "scripts\find-uv.cmd"
if errorlevel 1 exit /b 1
call :require "scripts\minimize-console.ps1"
if errorlevel 1 exit /b 1
call :require "lhr\cli.py"
if errorlevel 1 exit /b 1

set "OUT=%CD%\local-html-reader-v%VERSION%.zip"
set "STAGE=%TEMP%\lhr-dist-%RANDOM%%RANDOM%"
mkdir "%STAGE%"
if errorlevel 1 (
  echo [FAIL] Could not create staging folder %STAGE%
  goto :cleanup
)

call :stage_runtime
if errorlevel 1 (
  echo [FAIL] Could not copy the runtime files.
  goto :cleanup
)

if exist "%OUT%" del /f "%OUT%"
call :zip_stage
if errorlevel 1 (
  echo [FAIL] Could not create %OUT%
  if exist "%OUT%" del /f "%OUT%"
  goto :cleanup
)
if not exist "%OUT%" (
  echo [FAIL] %OUT% was not created.
  goto :cleanup
)

echo Created %OUT%
set "RC=0"
goto :cleanup

:require
if exist "%~1" exit /b 0
echo [FAIL] Required file is missing: %~1
exit /b 1

:stage_runtime
rem Explicit allowlist. Anything not named here is left out of the zip.
call :copy_one "README.md" "%STAGE%"
if errorlevel 1 exit /b 1
call :copy_one "pyproject.toml" "%STAGE%"
if errorlevel 1 exit /b 1
call :copy_one "uv.lock" "%STAGE%"
if errorlevel 1 exit /b 1
call :copy_one ".python-version" "%STAGE%"
if errorlevel 1 exit /b 1
call :copy_one "LICENSE" "%STAGE%"
if errorlevel 1 exit /b 1
call :copy_one "install.cmd" "%STAGE%"
if errorlevel 1 exit /b 1
call :copy_one "start.cmd" "%STAGE%"
if errorlevel 1 exit /b 1
call :copy_one "start.vbs" "%STAGE%"
if errorlevel 1 exit /b 1
call :copy_one "start-webview.cmd" "%STAGE%"
if errorlevel 1 exit /b 1
call :copy_one "start-webview.vbs" "%STAGE%"
if errorlevel 1 exit /b 1
call :copy_one "side-by-side.html" "%STAGE%"
if errorlevel 1 exit /b 1
mkdir "%STAGE%\scripts"
if errorlevel 1 exit /b 1
call :copy_one "scripts\find-uv.cmd" "%STAGE%\scripts"
if errorlevel 1 exit /b 1
call :copy_one "scripts\minimize-console.ps1" "%STAGE%\scripts"
if errorlevel 1 exit /b 1
robocopy "lhr" "%STAGE%\lhr" /E /XD __pycache__ /XF *.pyc *.pyo *.log *.zip /R:1 /W:1 /NFL /NDL /NJH /NJS /nc /ns /np
if errorlevel 8 exit /b 1
robocopy "frontend\dist" "%STAGE%\frontend\dist" /E /XD __pycache__ /XF *.pyc *.pyo *.log *.zip /R:1 /W:1 /NFL /NDL /NJH /NJS /nc /ns /np
if errorlevel 8 exit /b 1
exit /b 0

:copy_one
copy /Y "%~1" "%~2" >nul
if errorlevel 1 (
  echo [FAIL] Could not copy %~1
  exit /b 1
)
exit /b 0

:zip_stage
if not exist "%SystemRoot%\System32\tar.exe" goto :zip_powershell
"%SystemRoot%\System32\tar.exe" -a -cf "%OUT%" -C "%STAGE%" .
exit /b

:zip_powershell
echo [WARN] %SystemRoot%\System32\tar.exe is missing. Using Compress-Archive.
powershell -NoProfile -NonInteractive -Command "Compress-Archive -LiteralPath (Join-Path $env:STAGE '*') -DestinationPath $env:OUT -Force"
exit /b

:cleanup
if defined STAGE if exist "%STAGE%\" rd /s /q "%STAGE%"
exit /b %RC%
