@echo off
setlocal
cd /d "%~dp0"
if not exist "%~dp0almanac-desktop.exe" (
  echo Please extract the entire ZIP before running.
  pause
  exit /b 1
)
set "ALMANAC_DATA_DIR=%~dp0data"
set "WEBVIEW2_USER_DATA_FOLDER=%~dp0webview"
start "" "%~dp0almanac-desktop.exe"
