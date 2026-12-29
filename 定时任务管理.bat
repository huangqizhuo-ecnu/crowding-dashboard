@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "TASK_NAME=CrowdingDashboardDaily1700"

:MENU
cls
echo ============================================================
echo   A股成交金额占比拥挤度看板 - 每日 17:00 自动更新管理
echo ============================================================
echo   [1] 查看定时任务当前状态与下次运行时间
echo   [2] 查看自动更新日志（最近 40 行）
echo   [3] 立即后台试跑一次自动更新
echo   [4] 启用 / 恢复 17:00 自动更新
echo   [5] 暂停 / 禁用 17:00 自动更新
echo   [0] 退出
echo ============================================================
set /p choice=请输入序号并回车：

if "%choice%"=="1" goto STATUS
if "%choice%"=="2" goto LOG
if "%choice%"=="3" goto RUNNOW
if "%choice%"=="4" goto ENABLE
if "%choice%"=="5" goto DISABLE
if "%choice%"=="0" exit /b 0
goto MENU

:STATUS
echo.
powershell -NoProfile -Command "Get-ScheduledTask -TaskName '%TASK_NAME%' | Select-Object TaskName, State; Get-ScheduledTaskInfo -TaskName '%TASK_NAME%' | Select-Object LastRunTime, LastTaskResult, NextRunTime"
echo.
pause
goto MENU

:LOG
echo.
if exist "data\logs\auto_update.log" (
    powershell -NoProfile -Command "Get-Content -LiteralPath 'data\logs\auto_update.log' -Encoding UTF8 -Tail 40"
) else (
    echo 尚无自动更新日志。
)
echo.
pause
goto MENU

:RUNNOW
echo.
echo 正在后台触发定时任务执行（静默运行，结果写入 data\logs\auto_update.log）...
powershell -NoProfile -Command "Start-ScheduledTask -TaskName '%TASK_NAME%'"
echo 已触发！等待约 10~30 秒后可按 [2] 查看运行日志。
echo.
pause
goto MENU

:ENABLE
echo.
powershell -NoProfile -Command "Enable-ScheduledTask -TaskName '%TASK_NAME%' | Select-Object TaskName, State"
echo 已启用每个工作日 17:00 自动更新。
echo.
pause
goto MENU

:DISABLE
echo.
powershell -NoProfile -Command "Disable-ScheduledTask -TaskName '%TASK_NAME%' | Select-Object TaskName, State"
echo 已暂停自动更新（可随时按 [4] 重新启用）。
echo.
pause
goto MENU
