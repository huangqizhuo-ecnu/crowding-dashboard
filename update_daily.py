# -*- coding: utf-8 -*-
"""
A股行业与多指数成交金额占比拥挤度看板 - 每日收盘一键更新编排脚本
用法：
  python update_daily.py                   # 增量拉取至最近已收盘交易日 + 重算快照
  python update_daily.py --end-date 2026-12-28
  python update_daily.py --no-fetch        # 跳过取数，仅基于本地缓存重算 JSON
  python update_daily.py --excel           # 同步导出汇总 Excel
  python update_daily.py --push            # （后续配置好 Git 仓库后）自动推送到 GitHub Pages
"""
import argparse
import shutil
import subprocess
import sys
from pathlib import Path

from fetch_data import default_end_date

PROJECT_ROOT = Path(__file__).resolve().parent


def find_git():
    g = shutil.which("git")
    if g:
        return g
    cand = Path.home() / "AppData" / "Local" / "Programs" / "Git" / "cmd" / "git.exe"
    if cand.exists():
        return str(cand)
    raise FileNotFoundError("未找到 git.exe")


def run_step(cmd, desc):
    print(f"\n>>> {desc}")
    res = subprocess.run(cmd, cwd=PROJECT_ROOT)
    if res.returncode != 0:
        raise RuntimeError(f"步骤失败 ({desc})，退出码 {res.returncode}")


def main():
    parser = argparse.ArgumentParser(description="每日收盘一键更新成交金额占比拥挤度看板")
    parser.add_argument("--end-date", default=default_end_date(), help="目标截止日期 YYYY-MM-DD")
    parser.add_argument("--full", action="store_true", help="全量重拉近5年历史")
    parser.add_argument("--no-fetch", action="store_true", help="跳过 iFinD 取数，仅重算快照")
    parser.add_argument("--account", type=int, default=1, help="本地 ifind.txt 账号序号（默认 1）")
    parser.add_argument("--excel", action="store_true", help="同时导出汇总 Excel")
    parser.add_argument("--push", action="store_true", help="校验通过后自动 git commit & push")
    args = parser.parse_args()

    py = sys.executable
    total_steps = 3 if args.push else 2
    if not args.no_fetch:
        fetch_cmd = [
            py, "-u", "fetch_data.py",
            "--end-date", args.end_date,
            "--account", str(args.account),
        ]
        if args.full:
            fetch_cmd.append("--full")
        run_step(fetch_cmd, f"1/{total_steps} 通过 iFinDPy 增量拉取全A及55个指数行情至 {args.end_date}")

    comp_cmd = [py, "-u", "compute_metrics.py", "--end-date", args.end_date]
    if args.excel:
        comp_cmd.append("--excel")
    run_step(comp_cmd, f"2/{total_steps} 计算成交金额占比拥挤度、质量校验并更新静态快照")

    if args.push:
        print(f"\n>>> 3/{total_steps} 自动免密推送最新快照至 GitHub Pages")
        git = find_git()
        tracked_targets = ["public/api/crowding.json", "config/indices_catalog.json"]
        status = subprocess.check_output(
            [git, "status", "--porcelain", *tracked_targets],
            cwd=PROJECT_ROOT,
            text=True,
        ).strip()
        if not status:
            print("公开快照与配置无实质变化（no-op），无需重复提交推送。")
        else:
            run_step([git, "add", *tracked_targets], "暂存最新数据快照")
            msg = f"data: daily crowding update through {args.end_date}"
            run_step([git, "commit", "-m", msg], "提交收盘更新")
            run_step([git, "push", "origin", "main"], "推送至远端 GitHub 仓库（SSH Deploy Key 免密）")
            print("推送成功！GitHub Pages 将在 30~60 秒内自动刷新线上网页。")
    else:
        print("\n本地更新已完成！如需同步线上，请加 --push 或直接双击「收盘一键更新.bat」。")


if __name__ == "__main__":
    main()
