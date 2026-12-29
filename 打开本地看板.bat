@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0" || (pause & exit /b 1)
echo 正在启动本地网页看板：http://127.0.0.1:8766
echo （关闭此窗口即可停止本地服务）
python scripts\serve.py --port 8766 --open
pause
