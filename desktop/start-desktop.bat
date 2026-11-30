@echo off
rem Octop Electron desktop shell - development launch (Windows).
rem
rem The shell reads the remote Dashboard URL from the OCTOP_DESKTOP_URL user
rem environment variable (set once via:
rem   setx OCTOP_DESKTOP_URL https://ocbot.aixifs.com/videogen
rem or pass it inline before running this script). Do NOT hardcode it here, or
rem this script would override the system value.
rem
rem For the local-dashboard hot reload variant (Vite HMR), use the repo-root
rem dev-hot.ps1 instead — the Electron shell only enables HMR in an unpacked
rem build with OCTOP_DASHBOARD_DEV=1, which dev-hot.ps1 sets up for you.
rem
rem Requires: pnpm install in desktop\src (pnpm via `corepack enable pnpm`).
rem Double-click to launch; close the window or the tray icon to quit.

setlocal
set SCRIPTPATH=%~dp0
cd /d "%SCRIPTPATH%src"

if not exist "node_modules\electron\dist\electron.exe" (
  echo [start-desktop] Electron not installed. Run: cd desktop\src ^&^& pnpm install
  exit /b 1
)

if "%OCTOP_DESKTOP_URL%"=="" (
  echo [start-desktop] OCTOP_DESKTOP_URL is not set. Set it to the remote Dashboard,
  echo [start-desktop] e.g. setx OCTOP_DESKTOP_URL https://ocbot.aixifs.com/videogen
  exit /b 1
)

echo [start-desktop] Electron shell target: %OCTOP_DESKTOP_URL%
node_modules\electron\dist\electron.exe .

endlocal
