@echo off
rem Stop the green desktop client and release its file locks.
rem Add -Force to actually terminate; without it the helper only lists.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0kill-octop.ps1" -Force %*
if errorlevel 1 pause
