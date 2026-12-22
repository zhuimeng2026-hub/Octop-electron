@echo off
powershell.exe -NoProfile -File "%~dp0wechat-login\start-comparison.ps1" -Mode bridge
if errorlevel 1 pause
