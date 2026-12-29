# -*- coding: utf-8 -*-
"""
A股行业与多指数成交金额占比拥挤度看板 - 指标计算、质量校验与静态 JSON 生成模块

核心口径（严格对标原周报数据库体系，核心底层指标由换手率替换为成交金额占比）：
1. 分母：同花顺全A(沪深京) (883957.TI) 日成交额（元）
2. 日度成交金额占比 (%) = (指数日成交额 / 全A日成交额) * 100
3. 拥挤度平滑曲线：
   - 20日MA（默认，与原周报 20日MA 口径一致）：share.rolling(20, min_periods=1).mean()
   - 5日MA（周度高频平滑）：share.rolling(5, min_periods=1).mean()
   - 日度原始值（1日）
4. 扩展均值与上下轨（与原周报一致，基于近5年样本区间）：
   - 均值 = share.expanding().mean()
   - 标准差 = share.expanding().std()
   - 上轨 = 均值 + 1σ，下轨 = 均值 - 1σ
5. 申万一级行业四象限（32个行业：30个一级 + 证券Ⅱ/保险Ⅱ拆分非银）：
   - 横轴：拥挤度历史分位数 (%) = (count_le - 1) / (n - 1) * 100
   - 纵轴：周度环比变动 (百分点) = crowding[T] - crowding[T-5]
   - 象限划分：底部回升(<50, >=0) / 强者恒强(>=50, >=0) / 重点关注(<50, <0) / 高位回落(>=50, <0)
"""
import argparse
import datetime
import json
import math
import os
import shutil
from pathlib import Path

import numpy as np
import pandas as pd

from fetch_data import CACHE_DB_PATH, CrowdingCache, load_catalog

PROJECT_ROOT = Path(__file__).resolve().parent
PUBLIC_JSON = PROJECT_ROOT / "public" / "api" / "crowding.json"
BACKUP_DIR = PROJECT_ROOT / "data" / "backups"


def _round_or_none(v, digits=4):
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return None
    return round(float(v), digits)


def _calc_percentile(series_vals, target_val):
    valid = np.asarray([x for x in series_vals if x is not None and not math.isnan(x)], dtype=float)
    if len(valid) == 0 or target_val is None or math.isnan(target_val):
        return None
    if len(valid) == 1:
        return 50.0
    sorted_vals = np.sort(valid)
    count_le = np.searchsorted(sorted_vals, target_val, side="right")
    pct = (count_le - 1) / (len(sorted_vals) - 1) * 100.0
    return max(0.0, min(100.0, float(pct)))


def _quadrant_name(pct, wow_diff):
    if pct is None or wow_diff is None:
        return "未知"
    if pct < 50.0 and wow_diff >= 0.0:
        return "底部回升"
    if pct >= 50.0 and wow_diff >= 0.0:
        return "强者恒强"
    if pct < 50.0 and wow_diff < 0.0:
        return "重点关注"
    return "高位回落"


def compute_series_metrics(code_df, bm_df):
    """Align a single index with All-A benchmark and compute crowding metrics."""
    merged = pd.merge(
        code_df[["day", "close", "amount"]],
        bm_df[["day", "amount"]].rename(columns={"amount": "bm_amount"}),
        on="day",
        how="inner",
    ).sort_values("day").reset_index(drop=True)

    if merged.empty:
        return pd.DataFrame()

    merged["amount_yi"] = merged["amount"] / 1e8
    merged["share"] = (merged["amount"] / merged["bm_amount"]) * 100.0
    merged["ma5"] = merged["share"].rolling(window=5, min_periods=1).mean()
    merged["ma20"] = merged["share"].rolling(window=20, min_periods=1).mean()
    merged["exp_mean"] = merged["share"].expanding().mean()
    merged["exp_std"] = merged["share"].expanding().std()
    merged["exp_upper"] = merged["exp_mean"] + merged["exp_std"]
    merged["exp_lower"] = merged["exp_mean"] - merged["exp_std"]
    return merged


def validate_snapshot(snapshot):
    today = datetime.date.today().isoformat()
    errors = []
    dates = snapshot.get("dates", [])
    if not dates:
        errors.append("Global dates list is empty")
        return errors
    if dates != sorted(set(dates)):
        errors.append("Global dates are not strictly increasing")
    if dates[-1] > today:
        errors.append(f"Snapshot contains future date {dates[-1]} > {today}")

    ok_count = 0
    for s in snapshot["series"]:
        if s["status"] != "ok":
            continue
        ok_count += 1
        n = len(s["d_idx"])
        if n < 20:
            errors.append(f"{s['code']} has too few observations ({n})")
        for key in ("close", "amount_yi", "share", "ma5", "ma20", "mean", "upper", "lower"):
            if len(s[key]) != n:
                errors.append(f"{s['code']} array length mismatch on {key}")
        if any(v is not None and v <= 0 for v in s["share"]):
            errors.append(f"{s['code']} has non-positive share value")
        if any(v is not None and v > 105.0 for v in s["share"]):
            errors.append(f"{s['code']} has share > 105% (possible unit mismatch!)")

    if ok_count < 50:
        errors.append(f"Only {ok_count} valid series (expected >= 50)")
    return errors


def build_snapshot(end_date=None, export_excel=False):
    catalog = load_catalog()
    cache = CrowdingCache(CACHE_DB_PATH)
    try:
        bm_cfg = catalog["benchmark"]
        bm_df = cache.load_code_df(bm_cfg["code"], end_day=end_date)
        if bm_df.empty:
            raise RuntimeError(f"基准指数 {bm_cfg['code']} ({bm_cfg['name']}) 缓存为空，请先运行 fetch_data.py")

        latest_day = bm_df["day"].iloc[-1]
        years = int(catalog.get("history_years", 5))
        cutoff_day = (pd.Timestamp(latest_day) - pd.DateOffset(years=years)).strftime("%Y-%m-%d")
        bm_df = bm_df[bm_df["day"] >= cutoff_day].reset_index(drop=True)

        global_dates = bm_df["day"].tolist()
        date_to_idx = {d: i for i, d in enumerate(global_dates)}
        bm_amount_yi = [_round_or_none(v / 1e8, 2) for v in bm_df["amount"].tolist()]
        bm_close = [_round_or_none(v, 2) for v in bm_df["close"].tolist()]

        sw1_set = set(catalog["sw1_quadrant_codes"])
        series_out = []
        computed_dfs = {}
        seen_codes = set()

        for grp in catalog["groups"]:
            for item in grp["items"]:
                code = item["code"]
                if code in seen_codes:
                    continue
                seen_codes.add(code)

                raw_df = cache.load_code_df(code, start_day=cutoff_day, end_day=latest_day)
                mdf = compute_series_metrics(raw_df, bm_df)
                if mdf.empty:
                    series_out.append({
                        "code": code,
                        "name": item["name"],
                        "group_id": grp["id"],
                        "section": grp["section"],
                        "subsection": grp["subsection"],
                        "is_sw1_quadrant": code in sw1_set,
                        "status": "missing",
                        "d_idx": [],
                        "close": [],
                        "amount_yi": [],
                        "share": [],
                        "ma5": [],
                        "ma20": [],
                        "mean": [],
                        "upper": [],
                        "lower": [],
                    })
                    continue

                computed_dfs[code] = (item["name"], mdf)
                d_idx = [date_to_idx[d] for d in mdf["day"].tolist()]

                # Summary metrics on latest date
                last_row = mdf.iloc[-1]
                prev5_ma20 = mdf["ma20"].iloc[-6] if len(mdf) >= 6 else np.nan
                prev5_ma5 = mdf["ma5"].iloc[-6] if len(mdf) >= 6 else np.nan
                pct_ma20 = _calc_percentile(mdf["ma20"].tolist(), last_row["ma20"])
                pct_ma5 = _calc_percentile(mdf["ma5"].tolist(), last_row["ma5"])
                wow_ma20 = float(last_row["ma20"] - prev5_ma20) if pd.notna(prev5_ma20) else None
                wow_ma5 = float(last_row["ma5"] - prev5_ma5) if pd.notna(prev5_ma5) else None

                series_out.append({
                    "code": code,
                    "name": item["name"],
                    "group_id": grp["id"],
                    "section": grp["section"],
                    "subsection": grp["subsection"],
                    "is_sw1_quadrant": code in sw1_set,
                    "status": "ok",
                    "as_of": str(last_row["day"]),
                    "first_day": str(mdf["day"].iloc[0]),
                    "n_obs": int(len(mdf)),
                    "latest": {
                        "close": _round_or_none(last_row["close"], 2),
                        "amount_yi": _round_or_none(last_row["amount_yi"], 2),
                        "share": _round_or_none(last_row["share"], 4),
                        "ma5": _round_or_none(last_row["ma5"], 4),
                        "ma20": _round_or_none(last_row["ma20"], 4),
                        "mean": _round_or_none(last_row["exp_mean"], 4),
                        "upper": _round_or_none(last_row["exp_upper"], 4),
                        "lower": _round_or_none(last_row["exp_lower"], 4),
                        "pct_ma20": _round_or_none(pct_ma20, 2),
                        "pct_ma5": _round_or_none(pct_ma5, 2),
                        "wow_ma20": _round_or_none(wow_ma20, 4),
                        "wow_ma5": _round_or_none(wow_ma5, 4),
                        "quadrant_ma20": _quadrant_name(pct_ma20, wow_ma20),
                        "quadrant_ma5": _quadrant_name(pct_ma5, wow_ma5),
                    },
                    "d_idx": d_idx,
                    "close": [_round_or_none(v, 2) for v in mdf["close"].tolist()],
                    "amount_yi": [_round_or_none(v, 2) for v in mdf["amount_yi"].tolist()],
                    "share": [_round_or_none(v, 4) for v in mdf["share"].tolist()],
                    "ma5": [_round_or_none(v, 4) for v in mdf["ma5"].tolist()],
                    "ma20": [_round_or_none(v, 4) for v in mdf["ma20"].tolist()],
                    "mean": [_round_or_none(v, 4) for v in mdf["exp_mean"].tolist()],
                    "upper": [_round_or_none(v, 4) for v in mdf["exp_upper"].tolist()],
                    "lower": [_round_or_none(v, 4) for v in mdf["exp_lower"].tolist()],
                })
    finally:
        cache.close()

    # Cross-check economic consistency
    sw1_series = [s for s in series_out if s["is_sw1_quadrant"] and s["status"] == "ok"]
    sw1_sum_share = sum(s["latest"]["share"] for s in sw1_series)
    sw1_sum_ma20 = sum(s["latest"]["ma20"] for s in sw1_series)
    quad_counts = {}
    for s in sw1_series:
        q = s["latest"]["quadrant_ma20"]
        quad_counts[q] = quad_counts.get(q, 0) + 1

    # Subsector consistency check: 电子 >= 半导体, 医药生物 >= 中药, 电力设备 >= 电池
    code_lookup = {s["code"]: s for s in series_out if s["status"] == "ok"}
    consistency_notes = []
    for parent, child in [("801080.SL", "801081.SL"), ("801150.SL", "801155.SL"), ("801730.SL", "801737.SL")]:
        if parent in code_lookup and child in code_lookup:
            ps = code_lookup[parent]["latest"]["share"]
            cs = code_lookup[child]["latest"]["share"]
            consistency_notes.append(
                f"{code_lookup[parent]['name']}({ps:.2f}%) >= {code_lookup[child]['name']}({cs:.2f}%): {'OK' if ps >= cs else 'FAIL'}"
            )

    groups_meta = [
        {"id": g["id"], "section": g["section"], "subsection": g["subsection"], "count": len(g["items"])}
        for g in catalog["groups"]
    ]

    snapshot = {
        "meta": {
            "schema_version": 1,
            "timezone": "Asia/Shanghai",
            "published_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"),
            "through": latest_day,
            "history_start": global_dates[0],
            "trading_days": len(global_dates),
            "total_indices": len(series_out),
            "ready_indices": sum(1 for s in series_out if s["status"] == "ok"),
            "sw1_count": len(sw1_series),
            "sw1_sum_share_pct": round(sw1_sum_share, 2),
            "default_ma_window": catalog.get("default_ma_window", 20),
            "benchmark": {
                "code": bm_cfg["code"],
                "name": bm_cfg["name"],
                "latest_amount_yi": bm_amount_yi[-1],
                "latest_close": bm_close[-1],
            },
            "quadrant_counts_ma20": quad_counts,
            "source": "同花顺 iFinD（日频收盘价与成交额）",
        },
        "groups": groups_meta,
        "dates": global_dates,
        "benchmark_series": {
            "close": bm_close,
            "amount_yi": bm_amount_yi,
        },
        "series": series_out,
    }

    errors = validate_snapshot(snapshot)
    if errors:
        print("校验失败！保留原快照不变：")
        for e in errors:
            print("  -", e)
        raise SystemExit(1)

    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    if PUBLIC_JSON.exists():
        ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        shutil.copy2(PUBLIC_JSON, BACKUP_DIR / f"crowding_{ts}.json")

    PUBLIC_JSON.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = PUBLIC_JSON.with_suffix(".json.tmp")
    with tmp_path.open("w", encoding="utf-8") as f:
        json.dump(snapshot, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_path, PUBLIC_JSON)

    size_kb = PUBLIC_JSON.stat().st_size / 1024.0
    print("=" * 60)
    print(f"快照发布成功：{PUBLIC_JSON} ({size_kb:.1f} KB)")
    print(f"数据区间：{global_dates[0]} ~ {latest_day}（共 {len(global_dates)} 个交易日）")
    print(f"全A最新成交额 ({bm_cfg['code']}): {bm_amount_yi[-1]:,.2f} 亿元")
    print(f"就绪标的：{snapshot['meta']['ready_indices']}/{snapshot['meta']['total_indices']} | 申万四象限行业：{len(sw1_series)}")
    print(f"交叉校验 - 32个申万行业成交额占比合计：日度={sw1_sum_share:.2f}%, 20日MA={sw1_sum_ma20:.2f}%（扣除多元金融Ⅱ后接近100%）")
    for note in consistency_notes:
        print(f"交叉校验 - 父子行业包含关系：{note}")
    print(f"四象限分布 (20日MA)：{quad_counts}")

    sw1_sorted = sorted(sw1_series, key=lambda x: x["latest"]["pct_ma20"], reverse=True)
    print("\n申万行业 20日MA 历史分位数 TOP 5（最拥挤）：")
    for s in sw1_sorted[:5]:
        lt = s["latest"]
        print(f"  {s['name']:6s} ({s['code']}) | 20日MA={lt['ma20']:.2f}% | 日度={lt['share']:.2f}% | 分位={lt['pct_ma20']:.1f}% | 周变动={lt['wow_ma20']:+.3f}pct | {lt['quadrant_ma20']}")
    print("申万行业 20日MA 历史分位数 BOTTOM 5（最冷清）：")
    for s in sw1_sorted[-5:]:
        lt = s["latest"]
        print(f"  {s['name']:6s} ({s['code']}) | 20日MA={lt['ma20']:.2f}% | 日度={lt['share']:.2f}% | 分位={lt['pct_ma20']:.1f}% | 周变动={lt['wow_ma20']:+.3f}pct | {lt['quadrant_ma20']}")
    print("=" * 60)

    if export_excel:
        out_xlsx = PROJECT_ROOT / "data" / "成交金额占比拥挤度汇总.xlsx"
        summary_rows = []
        for s in series_out:
            if s["status"] != "ok":
                continue
            lt = s["latest"]
            summary_rows.append({
                "代码": s["code"],
                "名称": s["name"],
                "板块": s["subsection"],
                "四象限标的": "是" if s["is_sw1_quadrant"] else "否",
                "最新日期": s["as_of"],
                "收盘价": lt["close"],
                "成交额(亿元)": lt["amount_yi"],
                "日度成交额占比(%)": lt["share"],
                "5日MA(%)": lt["ma5"],
                "20日MA(%)": lt["ma20"],
                "扩展均值(%)": lt["mean"],
                "上轨+1σ(%)": lt["upper"],
                "下轨-1σ(%)": lt["lower"],
                "20日MA分位数(%)": lt["pct_ma20"],
                "20日MA周变动(pct)": lt["wow_ma20"],
                "所处象限(20日MA)": lt["quadrant_ma20"],
            })
        pd.DataFrame(summary_rows).to_excel(out_xlsx, index=False)
        print(f"汇总 Excel 已导出：{out_xlsx}")

    return snapshot


def main():
    parser = argparse.ArgumentParser(description="计算成交金额占比拥挤度指标并生成静态 JSON 快照")
    parser.add_argument("--end-date", default=None, help="截断日期 YYYY-MM-DD（默认使用缓存最新日）")
    parser.add_argument("--excel", action="store_true", help="同时导出汇总 Excel 文件")
    args = parser.parse_args()
    build_snapshot(end_date=args.end_date, export_excel=args.excel)


if __name__ == "__main__":
    main()
