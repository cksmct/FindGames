@echo off
rem Keyword Radar 本地看板 —— 双击这个文件即可（关掉窗口 = 停止看板）
rem 只监听 127.0.0.1：同一 WiFi 下的其它设备看不到（要给别人看再加 --host 0.0.0.0）
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   Keyword Radar 看板即将启动 ...
echo     地址 : http://127.0.0.1:8787/
echo     停止 : 关掉这个窗口（或按 Ctrl+C）
echo     日志 : logs\serve.log
echo.
node src\run-logged.mjs serve src\serve.mjs
if errorlevel 1 (
  echo.
  echo   [!] 看板退出（可能是 8787 端口已被占用）。日志见 logs\serve.log
)
pause
