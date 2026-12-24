@echo off
powershell.exe -NoProfile -File "%~dp0wechat-login\start-comparison.ps1" -Mode qr
if errorlevel 1 pause
