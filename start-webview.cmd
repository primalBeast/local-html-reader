@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title Local HTML Reader
REM Splash is started by start-webview.vbs, or by Python if this cmd is run alone.
REM Starting it here as well closed the first splash and opened a second one.

REM Minimize THIS console (do not hide it). Logs stay in the window; restore from the taskbar.
rem Group Policy can block this script. That only leaves the console unminimized.
powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0scripts\minimize-console.ps1" >nul 2>&1

echo.
echo ============================================
echo  Local HTML Reader  (WebView2 window)
echo ============================================
echo.

if not defined SystemRoot set "SystemRoot=C:\Windows"
if not defined PATHEXT set "PATHEXT=.COM;.EXE;.BAT;.CMD"
set "PATH=%SystemRoot%\System32;%SystemRoot%\System32\WindowsPowerShell\v1.0;%PATH%"
rem Find uv by full path. install.cmd puts its own copy in .tools\uv.
call "%~dp0scripts\find-uv.cmd"
rem The .vbs launcher hides this console, so the app also writes webview.log next to this file.
set "LHR_WEBVIEW_LOG=%~dp0webview.log"
> "%LHR_WEBVIEW_LOG%" echo start-webview.cmd  %DATE% %TIME%
>> "%LHR_WEBVIEW_LOG%" echo uv: %UV_EXE%
>> "%LHR_WEBVIEW_LOG%" echo LHR_WEBVIEW_GPU=%LHR_WEBVIEW_GPU%
if not defined UV_EXE (
  >> "%LHR_WEBVIEW_LOG%" echo uv.exe not found. Run install.cmd.
  echo uv is not installed. Double-click install.cmd first.
  echo.
  pause
  exit /b 1
)

if not exist ".venv\" (
  echo App is not installed yet. Double-click install.cmd first.
  echo.
  pause
  exit /b 1
)

if not exist "frontend\dist\index.html" (
  echo frontend\dist is missing. Double-click install.cmd, or run: git pull
  echo.
  pause
  exit /b 1
)

echo Starting the local server in a WebView2 window (not a browser tab).
echo Close the app window to stop. You can still use start.cmd for the browser.
echo This console is minimized — restore "Local HTML Reader" from the taskbar for logs.
echo.
echo http://127.0.0.1:8766
echo.

rem Use python -m lhr. Application Control blocks the unsigned lhr.exe stub (os error 4551).
"%UV_EXE%" run python -m lhr serve --webview
set "RC=%ERRORLEVEL%"
>> "%LHR_WEBVIEW_LOG%" echo start-webview.cmd: app exited with code %RC%
exit /b %RC%
