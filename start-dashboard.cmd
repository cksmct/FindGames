@echo off
rem Keyword Radar 本地看板 —— 双击这个文件即可（关掉这个窗口 = 停止看板）
rem 只监听 127.0.0.1：同一 WiFi 下的其它设备看不到（要给别人看再加 --host 0.0.0.0）
rem
rem 🆕 2026-10-03（用户口径「还是有一个窗口吧，方便我管理」）：
rem   · 标题写死 → 任务栏/Alt+Tab 里一眼认出，关掉它就是停服务
rem   · **幂等**：已经在跑就不再起第二个实例（避免 EADDRINUSE 报错吓人），只把浏览器打开
rem   · 带 --open → 启动后自动打开浏览器（桌面快捷方式用它；登录自启用的是不带参数的版本）
chcp 65001 >nul
cd /d "%~dp0"
title Keyword Radar 看板 —— 关掉这个窗口 = 停止服务

set "OPEN="
if /i "%~1"=="--open" set "OPEN=1"

rem ── 已经在跑？打开浏览器就退出（用 node 探一下，约 100ms；/data 首页由 serve.mjs 返回 200）──
node -e "fetch('http://127.0.0.1:8787/',{signal:AbortSignal.timeout(2000)}).then(()=>process.exit(0),()=>process.exit(1))" >nul 2>nul
if not errorlevel 1 (
  echo.
  echo   Keyword Radar 看板**已经在跑了** —— 只打开浏览器，不再起第二个实例
  echo     地址 : http://127.0.0.1:8787/
  echo     停止 : 关掉那个标题为「Keyword Radar 看板」的窗口
  echo.
  start "" http://127.0.0.1:8787/
  timeout /t 3 >nul
  exit /b 0
)

echo.
echo   Keyword Radar 看板即将启动 ...
echo     地址 : http://127.0.0.1:8787/
echo     停止 : 关掉这个窗口（或按 Ctrl+C）
echo     日志 : logs\serve.log
echo.
if defined OPEN (
  rem 等 4 秒再开浏览器（那时已经 listening）。🛑 必须走 wscript：/b + powershell -WindowStyle Hidden
  rem 会附着到本窗口的控制台，可能把**这个服务器窗口**一起隐藏掉（有先例）→ 用 GUI 宿主的 vbs，不碰控制台。
  start "" /b wscript.exe "%~dp0tools\open-url-later.vbs" "http://127.0.0.1:8787/" 4000
)
node src\run-logged.mjs serve src\serve.mjs
if errorlevel 1 (
  echo.
  echo   [!] 看板退出（可能是 8787 端口已被占用）。日志见 logs\serve.log
)
pause
