# -*- coding: utf-8 -*-
"""
A股行业与多指数成交金额占比拥挤度看板 - iFinDPy 增量取数与本地 SQLite 缓存模块

特性：
1. 本地 SQLite 缓存 (data/crowding_cache.sqlite)，按标的逐个提交，天然支持断点续跑；
2. 日常收盘更新仅拉取「缓存最后日期 + 1天」至目标截止日的增量行情，极省额度；
3. 严禁在代码中硬编码明文账密：优先读取环境变量 IFIND_USERNAME / IFIND_PASSWORD，
   其次支持读取上级目录本地文件 ifind.txt（不入库、不打印）；
4. 明确区分接口失败、权限/日期范围限制 (-4309)、额度耗尽 (-4318) 与正常无新交易日。
"""
import argparse
import datetime
import json
import os
import re
import sqlite3
import time
from pathlib import Path

import pandas as pd
from iFinDPy import THS_HQ, THS_iFinDLogin, THS_iFinDLogout

PROJECT_ROOT = Path(__file__).resolve().parent
CATALOG_PATH = PROJECT_ROOT / "config" / "indices_catalog.json"
CACHE_DB_PATH = PROJECT_ROOT / "data" / "crowding_cache.sqlite"
DEFAULT_IFIND_TXT = PROJECT_ROOT.parent / "ifind.txt"

HQ_PARAMS = "Interval:D,CPS:1,baseDate:1900-01-01,fill:Previous"


def load_catalog():
    with CATALOG_PATH.open("r", encoding="utf-8") as f:
        return json.load(f)


def list_all_codes(catalog):
    """Return deduplicated list of (code, name) with benchmark first."""
    seen = {}
    bm = catalog["benchmark"]
    seen[bm["code"]] = bm["name"]
    for grp in catalog["groups"]:
        for item in grp["items"]:
            seen.setdefault(item["code"], item["name"])
    return list(seen.items())


def resolve_credentials(account_index=1, ifind_txt_path=None):
    """Resolve iFinD credentials safely without logging or storing plaintext secrets."""
    u = os.getenv("IFIND_USERNAME", "").strip()
    p = os.getenv("IFIND_PASSWORD", "").strip()
    if u and p:
        return u, p, "environment"

    txt_path = Path(ifind_txt_path) if ifind_txt_path else DEFAULT_IFIND_TXT
    if txt_path.exists():
        raw = txt_path.read_text(encoding="utf-8", errors="ignore")
        pairs = re.findall(
            r"账号\s*\d*\s*[:：]\s*(\S+)[\s,，;；]+密码\s*[:：]\s*(\S+)",
            raw,
        )
        if len(pairs) >= account_index:
            return pairs[account_index - 1][0], pairs[account_index - 1][1], f"local_file(#{account_index})"

    raise RuntimeError(
        "未找到可用的 iFinD 凭据。请设置环境变量 IFIND_USERNAME / IFIND_PASSWORD，"
        f"或确认本地文件 {txt_path} 存在有效账号记录。"
    )


def default_end_date():
    """Return latest completed trading date (before 15:30 defaults to previous weekday)."""
    now = datetime.datetime.now()
    d = now.date()
    if now.hour < 15 or (now.hour == 15 and now.minute < 30):
        d -= datetime.timedelta(days=1)
    while d.weekday() > 4:
        d -= datetime.timedelta(days=1)
    return d.isoformat()


def default_start_date(end_date_str, years=5):
    """Compute safe 5-year start date respecting iFinD historical window boundary."""
    end_dt = pd.Timestamp(end_date_str)
    # Subtract years and add 1 day buffer so start date stays strictly within 5-year window
    start_dt = end_dt - pd.DateOffset(years=years) + pd.Timedelta(days=1)
    return start_dt.strftime("%Y-%m-%d")


class CrowdingCache:
    def __init__(self, db_path=CACHE_DB_PATH):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(self.db_path)
        self._init_schema()

    def _init_schema(self):
        with self.conn:
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS daily_quotes (
                    code TEXT NOT NULL,
                    day TEXT NOT NULL,
                    close REAL NOT NULL,
                    amount REAL NOT NULL,
                    PRIMARY KEY (code, day)
                ) WITHOUT ROWID
                """
            )
            self.conn.execute(
                """
                CREATE TABLE IF NOT EXISTS fetch_meta (
                    code TEXT PRIMARY KEY,
                    name TEXT,
                    first_day TEXT,
                    last_day TEXT,
                    row_count INTEGER,
                    updated_at TEXT
                )
                """
            )

    def get_last_day(self, code):
        row = self.conn.execute(
            "SELECT MAX(day) FROM daily_quotes WHERE code = ?", (code,)
        ).fetchone()
        return row[0] if row and row[0] else None

    def get_row_count(self, code):
        row = self.conn.execute(
            "SELECT COUNT(*) FROM daily_quotes WHERE code = ?", (code,)
        ).fetchone()
        return int(row[0]) if row else 0

    def upsert_rows(self, code, name, df):
        if df is None or df.empty:
            return 0
        records = [
            (code, row.day, float(row.close), float(row.amount))
            for row in df.itertuples(index=False)
        ]
        now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        with self.conn:
            self.conn.executemany(
                "INSERT OR REPLACE INTO daily_quotes (code, day, close, amount) VALUES (?, ?, ?, ?)",
                records,
            )
            stats = self.conn.execute(
                "SELECT MIN(day), MAX(day), COUNT(*) FROM daily_quotes WHERE code = ?",
                (code,),
            ).fetchone()
            self.conn.execute(
                """
                INSERT OR REPLACE INTO fetch_meta (code, name, first_day, last_day, row_count, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (code, name, stats[0], stats[1], stats[2], now_str),
            )
        return len(records)

    def load_code_df(self, code, start_day=None, end_day=None):
        sql = "SELECT day, close, amount FROM daily_quotes WHERE code = ?"
        params = [code]
        if start_day:
            sql += " AND day >= ?"
            params.append(start_day)
        if end_day:
            sql += " AND day <= ?"
            params.append(end_day)
        sql += " ORDER BY day"
        rows = self.conn.execute(sql, params).fetchall()
        if not rows:
            return pd.DataFrame(columns=["day", "close", "amount"])
        return pd.DataFrame(rows, columns=["day", "close", "amount"])

    def close(self):
        self.conn.close()


def _find_col(df, candidates):
    lowered = {str(c).strip().lower(): c for c in df.columns}
    for cand in candidates:
        if cand.lower() in lowered:
            return lowered[cand.lower()]
    for c in df.columns:
        cl = str(c).strip().lower()
        if any(cand.lower() in cl for cand in candidates):
            return c
    return None


def fetch_hq_range(code, start_date, end_date, max_retries=2):
    """Fetch daily close & amount from iFinD THS_HQ with explicit error classification."""
    cur_start = start_date
    for attempt in range(max_retries + 1):
        res = THS_HQ(code, "close;amount", HQ_PARAMS, cur_start, end_date, "format:dataframe")
        err = getattr(res, "errorcode", None)
        if err == 0:
            raw = res.data
            if raw is None or raw.empty:
                return pd.DataFrame(columns=["day", "close", "amount"])
            raw = raw.copy()
            raw.columns = [str(c).strip() for c in raw.columns]
            day_col = _find_col(raw, ["time", "date", "日期"])
            close_col = _find_col(raw, ["close"])
            amt_col = _find_col(raw, ["amount", "amt"])
            if not all([day_col, close_col, amt_col]):
                raise RuntimeError(f"{code} 返回字段缺失，实际列：{list(raw.columns)}")
            df = pd.DataFrame({
                "day": pd.to_datetime(raw[day_col], errors="coerce").dt.strftime("%Y-%m-%d"),
                "close": pd.to_numeric(raw[close_col], errors="coerce"),
                "amount": pd.to_numeric(raw[amt_col], errors="coerce"),
            })
            df = df.dropna(subset=["day", "close", "amount"])
            df = df[(df["close"] > 0) & (df["amount"] > 0)]
            df = df.drop_duplicates(subset=["day"], keep="last").sort_values("day").reset_index(drop=True)
            return df

        if err == -4318:
            raise RuntimeError(f"iFinD 本月数据额度已用尽 (-4318)，中断于 {code}（已完成标的已持久化，支持断点续跑）")
        if err == -4210:
            raise RuntimeError(f"{code} 代码无效或无行情权限 (-4210)")
        if err == -4309:
            # Usually either brief rate limit or start_date slightly outside permitted history window
            if attempt < max_retries:
                # Shift start forward by 5 days if initial backfill hit boundary, and sleep
                if attempt == 1:
                    cur_start = (pd.Timestamp(cur_start) + pd.Timedelta(days=5)).strftime("%Y-%m-%d")
                time.sleep(1.5 * (attempt + 1))
                continue
            raise RuntimeError(f"{code} 返回 -4309（可能超出历史起始日期权限或触发频控），起始={cur_start}")
        if err in (-4001, -4002):
            # Empty result / no trading days in requested window
            return pd.DataFrame(columns=["day", "close", "amount"])

        if attempt < max_retries:
            time.sleep(1.2)
            continue
        raise RuntimeError(f"{code} THS_HQ 请求失败，错误码={err}，信息={getattr(res, 'errmsg', '')}")

    return pd.DataFrame(columns=["day", "close", "amount"])


def run_fetch(end_date=None, full=False, account_index=1, pause_sec=0.25, only_codes=None, stop_if_holiday=False):
    catalog = load_catalog()
    end_date = end_date or default_end_date()
    history_years = int(catalog.get("history_years", 5))
    hist_start = default_start_date(end_date, years=history_years)
    bm_code = catalog["benchmark"]["code"]

    all_items = list_all_codes(catalog)
    if only_codes:
        allowed = set(only_codes)
        all_items = [(c, n) for c, n in all_items if c in allowed]

    cache = CrowdingCache()
    u, p, cred_src = resolve_credentials(account_index=account_index)
    print(f"使用凭据来源：{cred_src} | 目标截止日：{end_date} | 历史起点：{hist_start} | 标的数：{len(all_items)}")

    login_rc = THS_iFinDLogin(u, p)
    if login_rc not in (0, -201):
        cache.close()
        raise RuntimeError(f"iFinD 登录失败，返回码：{login_rc}")
    print(f"iFinD 登录成功 (rc={login_rc})")

    stats = {"updated": 0, "up_to_date": 0, "new_rows": 0, "empty": 0, "failed": []}
    try:
        for idx, (code, name) in enumerate(all_items, 1):
            last_day = None if full else cache.get_last_day(code)
            if last_day and last_day >= end_date:
                stats["up_to_date"] += 1
                print(f"[{idx:02d}/{len(all_items)}] {code:11s} {name:12s} | 已最新 ({last_day})，跳过")
                continue

            if last_day:
                fetch_start = (pd.Timestamp(last_day) + pd.Timedelta(days=1)).strftime("%Y-%m-%d")
                mode = "增量"
            else:
                fetch_start = hist_start
                mode = "全量"

            if fetch_start > end_date:
                stats["up_to_date"] += 1
                continue

            try:
                df = fetch_hq_range(code, fetch_start, end_date)
                if df.empty:
                    stats["empty"] += 1
                    print(f"[{idx:02d}/{len(all_items)}] {code:11s} {name:12s} | {mode} {fetch_start}~{end_date} | 无新增交易日")
                    if stop_if_holiday and code == bm_code and mode == "增量":
                        print("基准全A指数无新增交易日（今日休市或收盘数据尚未落地），提前结束以节省额度。")
                        break
                else:
                    n = cache.upsert_rows(code, name, df)
                    stats["updated"] += 1
                    stats["new_rows"] += n
                    print(
                        f"[{idx:02d}/{len(all_items)}] {code:11s} {name:12s} | {mode} +{n:4d}行 "
                        f"({df['day'].iloc[0]} ~ {df['day'].iloc[-1]})"
                    )
            except RuntimeError as exc:
                msg = str(exc)
                print(f"[{idx:02d}/{len(all_items)}] {code:11s} {name:12s} | 失败：{msg}")
                stats["failed"].append((code, name, msg))
                if "-4318" in msg:
                    # Stop immediately if monthly quota is exhausted
                    break

            time.sleep(pause_sec)
    finally:
        THS_iFinDLogout()
        cache.close()

    print(
        f"\n取数汇总：更新 {stats['updated']} 个（新增 {stats['new_rows']} 行），"
        f"已最新 {stats['up_to_date']} 个，无新增 {stats['empty']} 个，失败 {len(stats['failed'])} 个。"
    )
    if stats["failed"]:
        for c, n, m in stats["failed"]:
            print(f"  [失败] {c} ({n}): {m}")
        raise SystemExit(1)
    return stats


def main():
    parser = argparse.ArgumentParser(description="拉取全A及55个指数的日频收盘价与成交额并增量写入SQLite缓存")
    parser.add_argument("--end-date", default=None, help="截止日期 YYYY-MM-DD（默认最近已收盘交易日）")
    parser.add_argument("--full", action="store_true", help="忽略本地缓存最后日期，按5年窗口全量重拉")
    parser.add_argument("--account", type=int, default=1, help="若使用本地 ifind.txt，指定第几个账号（默认 1）")
    parser.add_argument("--pause", type=float, default=0.25, help="单次请求间隔秒数（默认 0.25）")
    parser.add_argument("--stop-if-holiday", action="store_true", help="若基准全A增量返回空则立即跳过其余标的（节假日省额度）")
    args = parser.parse_args()
    run_fetch(
        end_date=args.end_date,
        full=args.full,
        account_index=args.account,
        pause_sec=args.pause,
        stop_if_holiday=args.stop_if_holiday,
    )


if __name__ == "__main__":
    main()
