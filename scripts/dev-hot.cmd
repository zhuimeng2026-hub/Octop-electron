@echo off
chcp 65001 >nul
cd /d "%~dp0"
REM 热加载调试启动器（未打包模式，直跑 desktop/src 源码）
REM   改 dashboard\ 源码            -> Vite HMR，浏览器即时更新，不重启 Electron
REM   改 desktop\src 下 main/preload/shared/renderer -> 1.5s debounce 后 electron-vite build，
REM                                    然后自动重启 Electron（PID 会变，这就是「已生效」的判据）
REM 产物 out\、node_modules\、logs\、.octop\ 不监听，写它们不会触发重启。
REM 只查前置不启动：scripts\dev-hot.ps1 -Check；只启动不监听：加 -NoWatch
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0dev-hot.ps1"
pause
