@echo off
rem Launch the built Windows green desktop client that lives in
rem desktop\src\release\win-unpacked\ (or release\green\<version>\).
rem
rem Use -Tail to follow the desktop log until the first paint:
rem   scripts\start-green.cmd -Tail
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-green.ps1" %*
if errorlevel 1 pause
