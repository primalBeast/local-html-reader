@echo off
setlocal EnableExtensions
rem The release zip is the minimal runtime bundle. Git is not required.
call "%~dp0..\make-dist-zip.cmd" %*
exit /b
