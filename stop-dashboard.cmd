@echo off
rem 停掉静默后台的本地看板 —— 双击即可（看板没有窗口，所以用这个来关）
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\dashboard-stop.ps1"
echo.
pause
