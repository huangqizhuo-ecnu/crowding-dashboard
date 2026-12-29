@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0" || (pause & exit /b 1)
echo ============================================================
echo   A股成交金额占比拥挤度看板 - 每日收盘一键更新与线上发布
echo ============================================================
echo.
python -u update_daily.py --push
echo.
if %errorlevel% neq 0 (
    echo [错误] 更新或推送过程出现异常，原线上快照未被破坏，请查看上方日志。
) else (
    echo [完成] 最新交易日数据已更新并同步推送至 GitHub Pages！
    echo        线上地址：https://huangqizhuo-ecnu.github.io/crowding-dashboard/
    echo        （GitHub Actions 约 30~60 秒自动刷新线上网页）
)
pause
