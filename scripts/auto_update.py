# -*- coding: utf-8 -*-
"""
A股成交金额占比拥挤度看板 - 后台静默自动更新脚本（供 Windows 任务计划程序于工作日 17:00 调用）

设计特性：
1. 由 pythonw.exe 静默启动，子进程均设置 CREATE_NO_WINDOW，不弹黑框不打扰工作；
2. 文件锁防并发冲突；自动记录 UTF-8 日志到 data/logs/auto_update.log（超过 2MB 自动轮转）；
3. 节假日智能跳过：先查全A基准（883957.TI），若当日休市无新数据立即结束，仅耗 1 次查询，不产生空提交；
4. 网络抖动自动重试：非额度耗尽（-4318）的临时失败间隔 60 秒自动重试最多 2 次；
5. 仅在本地缓存出现新交易日或线上快照落后时，才重算并免密 git push 至 GitHub Pages。
"""
import argparse
import datetime
import json
import msvcrt
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from fetch_data import CACHE_DB_PATH, default_end_date, load_catalog

LOG_DIR = PROJECT_ROOT / "data" / "logs"
LOG_FILE = LOG_DIR / "auto_update.log"
LOCK_FILE = LOG_DIR / "auto_update.lock"
PUBLIC_JSON = PROJECT_ROOT / "public" / "api" / "crowding.json"
MAX_LOG_BYTES = 2 * 1024 * 1024

CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def find_python_exe():
    py = Path(sys.executable)
    if py.name.lower() == "pythonw.exe":
        cand = py.with_name("python.exe")
        if cand.exists():
            return str(cand)
    return str(py)


def find_git():
    g = shutil.which("git")
    if g:
        return g
    cand = Path.home() / "AppData" / "Local" / "Programs" / "Git" / "cmd" / "git.exe"
    if cand.exists():
        return str(cand)
    raise FileNotFoundError("未找到 git.exe")


def rotate_log_if_needed():
    if LOG_FILE.exists() and LOG_FILE.stat().st_size > MAX_LOG_BYTES:
        old = LOG_FILE.with_suffix(".log.old")
        if old.exists():
            old.unlink()
        LOG_FILE.replace(old)


def get_cache_last_day(code):
    if not CACHE_DB_PATH.exists():
        return None
    conn = sqlite3.connect(CACHE_DB_PATH)
    try:
        row = conn.execute("SELECT MAX(day) FROM daily_quotes WHERE code = ?", (code,)).fetchone()
        return row[0] if row and row[0] else None
    finally:
        conn.close()


def get_published_through():
    if not PUBLIC_JSON.exists():
        return None
    try:
        with PUBLIC_JSON.open("r", encoding="utf-8") as f:
            data = json.load(f)
        return data.get("meta", {}).get("through")
    except Exception:
        return None


def run_silent(cmd, log_fn):
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
    proc = subprocess.run(
        cmd,
        cwd=PROJECT_ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=CREATE_NO_WINDOW,
    )
    out = (proc.stdout or "").strip()
    if out:
        for line in out.splitlines():
            # Never log credential-like lines if any ever appeared
            if "IFIND_PASSWORD" in line or "密码" in line:
                continue
            log_fn(f"  | {line}")
    return proc.returncode, out


def main():
    parser = argparse.ArgumentParser(description="后台静默定时更新并推送拥挤度看板")
    parser.add_argument("--end-date", default=None, help="覆盖目标截止日 YYYY-MM-DD（默认按当前时间自动判定）")
    parser.add_argument("--account", type=int, default=1, help="ifind.txt 账号序号（默认 1）")
    parser.add_argument("--retries", type=int, default=2, help="临时失败重试次数（默认 2）")
    parser.add_argument("--retry-wait", type=int, default=60, help="重试等待秒数（默认 60）")
    args = parser.parse_args()

    LOG_DIR.mkdir(parents=True, exist_ok=True)
    rotate_log_if_needed()

    with LOCK_FILE.open("a+", encoding="utf-8") as lock_fp:
        try:
            msvcrt.locking(lock_fp.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            return 0

        with LOG_FILE.open("a", encoding="utf-8") as log_fp:
            def log(msg):
                ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                log_fp.write(f"[{ts}] {msg}\n")
                log_fp.flush()

            end_date = args.end_date or default_end_date()
            bm_code = load_catalog()["benchmark"]["code"]
            py = find_python_exe()

            log("=" * 56)
            log(f"定时自动更新启动 | 目标截止日：{end_date}")

            before_day = get_cache_last_day(bm_code)
            pub_through = get_published_through()
            log(f"当前状态：本地缓存最新={before_day} | 已发布快照最新={pub_through}")

            # Step 1: Fetch with retry on transient errors
            fetch_cmd = [
                py, "-u", "fetch_data.py",
                "--end-date", end_date,
                "--account", str(args.account),
                "--stop-if-holiday",
            ]
            fetch_ok = False
            for attempt in range(args.retries + 1):
                if attempt > 0:
                    log(f"等待 {args.retry_wait} 秒后进行第 {attempt}/{args.retries} 次重试…")
                    time.sleep(args.retry_wait)
                log("步骤 1/3：通过 iFinDPy 增量拉取行情")
                rc, out = run_silent(fetch_cmd, log)
                if rc == 0:
                    fetch_ok = True
                    break
                if "-4318" in out:
                    log("检测到 iFinD 月度额度已用尽 (-4318)，停止重试并保留现有线上快照。")
                    return 1
                log(f"取数返回异常退出码 {rc}")

            if not fetch_ok:
                log("多次重试仍取数失败，本次退出（保留原有线上快照）。")
                return 1

            after_day = get_cache_last_day(bm_code)
            if after_day == before_day and pub_through == after_day:
                log(f"今日无新增交易日（休市或已更新至 {after_day}），跳过重算与推送。")
                return 0

            # Step 2: Recompute & validate
            log(f"检测到新交易日数据（{before_day} -> {after_day}），步骤 2/3：重算指标并校验")
            rc, _ = run_silent([py, "-u", "compute_metrics.py", "--end-date", after_day], log)
            if rc != 0:
                log(f"指标计算/校验失败（退出码 {rc}），已保留上一版快照，中止推送。")
                return 1

            # Step 3: Commit & push via SSH Deploy Key
            log("步骤 3/3：免密推送至 GitHub Pages")
            try:
                git = find_git()
            except Exception as exc:
                log(f"Git 查找失败：{exc}")
                return 1

            rc_st, st_out = run_silent([git, "status", "--porcelain", "public/api/crowding.json"], log)
            if rc_st != 0:
                log("git status 检查失败")
                return 1
            if not st_out.strip():
                log("快照文件无实质变动，无需提交推送。")
                return 0

            for desc, gcmd in [
                ("暂存快照", [git, "add", "public/api/crowding.json"]),
                ("提交更新", [git, "commit", "-m", f"data: auto daily crowding update through {after_day}"]),
                ("推送远端", [git, "push", "origin", "main"]),
            ]:
                rc_g, _ = run_silent(gcmd, log)
                if rc_g != 0:
                    log(f"Git {desc} 失败（退出码 {rc_g}）")
                    return 1

            log(f"自动更新与推送全部完成！最新数据日期：{after_day}（GitHub Pages 约 30 秒生效）")
            return 0


if __name__ == "__main__":
    sys.exit(main())
