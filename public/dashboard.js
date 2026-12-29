(() => {
  'use strict';

  const QUAD_COLORS = {
    '强者恒强': { fill: '#dc2626', badge: 'qb-strong' },
    '底部回升': { fill: '#2563eb', badge: 'qb-rebound' },
    '高位回落': { fill: '#d97706', badge: 'qb-fall' },
    '重点关注': { fill: '#16a34a', badge: 'qb-watch' },
  };

  const MA_LABELS = {
    ma20: '成交额占比 20日MA',
    ma5: '成交额占比 5日MA',
    share: '日度成交额占比',
  };

  const state = {
    data: null,
    maKey: 'ma20',
    dateIdx: -1,      // index into data.dates
    winMode: 'all',   // all | 3y | 1y | ytd
    groupId: '',      // '' | 'sw1' | group.id
    quadFilter: '',   // '' | quadrant name
    sortBy: 'default',
    search: '',
    quadPoints: [],
    hoveredQuadCode: null,
  };

  const els = {
    through: document.getElementById('meta-through'),
    published: document.getElementById('meta-published'),
    kpiAllA: document.getElementById('kpi-all-a'),
    kpiAllASub: document.getElementById('kpi-all-a-sub'),
    kpiQuadTop: document.getElementById('kpi-quad-top'),
    kpiQuadBot: document.getElementById('kpi-quad-bot'),
    kpiHot: document.getElementById('kpi-hot'),
    kpiHotSub: document.getElementById('kpi-hot-sub'),
    kpiCold: document.getElementById('kpi-cold'),
    kpiColdSub: document.getElementById('kpi-cold-sub'),
    maSwitcher: document.getElementById('ma-switcher'),
    winSwitcher: document.getElementById('window-switcher'),
    dateSelect: document.getElementById('filter-date'),
    btnLatest: document.getElementById('btn-latest'),
    groupSelect: document.getElementById('filter-group'),
    sortSelect: document.getElementById('filter-sort'),
    searchInput: document.getElementById('filter-search'),
    btnReset: document.getElementById('btn-reset'),
    quadFilter: document.getElementById('quad-filter'),
    quadCanvas: document.getElementById('quad-canvas'),
    quadTbody: document.getElementById('quad-tbody'),
    quadSumNote: document.getElementById('quad-sum-note'),
    legendCrowdLabel: document.getElementById('legend-crowd-label'),
    rangeInfo: document.getElementById('range-info'),
    countInfo: document.getElementById('count-info'),
    grid: document.getElementById('charts-grid'),
    tooltip: document.getElementById('tooltip'),
  };

  function fmtPct(v, digits = 2) {
    if (v === null || v === undefined || Number.isNaN(v)) return '--';
    return v.toFixed(digits) + '%';
  }

  function fmtSigned(v, digits = 3, unit = '') {
    if (v === null || v === undefined || Number.isNaN(v)) return '--';
    return (v > 0 ? '+' : '') + v.toFixed(digits) + unit;
  }

  function fmtYi(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return '--';
    return v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' 亿';
  }

  function fmtClose(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return '--';
    return v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function getSeriesLocalIdx(series, targetGlobalIdx) {
    const arr = series.d_idx;
    if (!arr || !arr.length) return -1;
    // Binary search for largest local index with d_idx[i] <= targetGlobalIdx
    let lo = 0, hi = arr.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] <= targetGlobalIdx) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function calcPercentileUpTo(arr, endLocalIdx) {
    if (endLocalIdx < 0) return null;
    const target = arr[endLocalIdx];
    if (target === null || target === undefined) return null;
    let countLe = 0, valid = 0;
    for (let i = 0; i <= endLocalIdx; i++) {
      const v = arr[i];
      if (v === null || v === undefined) continue;
      valid++;
      if (v <= target) countLe++;
    }
    if (valid <= 1) return 50.0;
    const pct = ((countLe - 1) / (valid - 1)) * 100.0;
    return Math.max(0, Math.min(100, pct));
  }

  function getQuadrantName(pct, wow) {
    if (pct === null || wow === null) return '未知';
    if (pct < 50 && wow >= 0) return '底部回升';
    if (pct >= 50 && wow >= 0) return '强者恒强';
    if (pct < 50 && wow < 0) return '重点关注';
    return '高位回落';
  }

  function computeSnapshotStats(series, targetGlobalIdx, maKey) {
    const idx = getSeriesLocalIdx(series, targetGlobalIdx);
    if (idx < 0) return null;
    const arr = series[maKey];
    const val = arr[idx];
    const prev5 = idx >= 5 ? arr[idx - 5] : null;
    const wow = (val !== null && prev5 !== null) ? (val - prev5) : null;
    const pct = calcPercentileUpTo(arr, idx);
    return {
      localIdx: idx,
      date: state.data.dates[series.d_idx[idx]],
      val,
      share: series.share[idx],
      amountYi: series.amount_yi[idx],
      close: series.close[idx],
      mean: series.mean[idx],
      upper: series.upper[idx],
      lower: series.lower[idx],
      wow,
      pct,
      quadrant: getQuadrantName(pct, wow),
    };
  }

  function getWindowStartGlobalIdx() {
    const dates = state.data.dates;
    const curDate = dates[state.dateIdx];
    if (state.winMode === 'all') return 0;
    const [y, m, d] = curDate.split('-').map(Number);
    let cutoffStr = dates[0];
    if (state.winMode === 'ytd') {
      cutoffStr = `${y}-01-01`;
    } else if (state.winMode === '1y') {
      cutoffStr = `${y - 1}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    } else if (state.winMode === '3y') {
      cutoffStr = `${y - 3}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    let lo = 0, hi = dates.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (dates[mid] >= cutoffStr) {
        ans = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    return ans;
  }

  function computeSw1QuadrantData() {
    const sw1 = state.data.series.filter(s => s.is_sw1_quadrant && s.status === 'ok');
    const items = [];
    for (const s of sw1) {
      const st = computeSnapshotStats(s, state.dateIdx, state.maKey);
      if (!st || st.pct === null || st.wow === null) continue;
      items.push({ series: s, ...st });
    }
    return items;
  }

  function updateKPIs(quadItems) {
    const dStr = state.data.dates[state.dateIdx];
    const allAAmt = state.data.benchmark_series.amount_yi[state.dateIdx];
    const allAClose = state.data.benchmark_series.close[state.dateIdx];
    const prevAllA = state.dateIdx > 0 ? state.data.benchmark_series.amount_yi[state.dateIdx - 1] : null;
    const amtChg = prevAllA ? ((allAAmt / prevAllA - 1) * 100) : null;

    els.kpiAllA.textContent = fmtYi(allAAmt);
    els.kpiAllASub.textContent = `${dStr} · 较前日 ${amtChg !== null ? fmtSigned(amtChg, 2, '%') : '--'} · 点位 ${fmtClose(allAClose)}`;

    const counts = { '强者恒强': 0, '底部回升': 0, '高位回落': 0, '重点关注': 0 };
    let sumVal = 0;
    quadItems.forEach(it => {
      if (counts[it.quadrant] !== undefined) counts[it.quadrant]++;
      if (it.val !== null) sumVal += it.val;
    });
    els.kpiQuadTop.textContent = `强 ${counts['强者恒强']} · 升 ${counts['底部回升']}`;
    els.kpiQuadBot.textContent = `回落 ${counts['高位回落']} · 关注 ${counts['重点关注']}（${MA_LABELS[state.maKey]}）`;
    els.quadSumNote.textContent = `32行业合计 ${sumVal.toFixed(1)}%`;

    if (quadItems.length) {
      const byPct = quadItems.slice().sort((a, b) => b.pct - a.pct);
      const hot = byPct[0];
      const cold = byPct[byPct.length - 1];
      els.kpiHot.textContent = `${hot.series.name} ${hot.pct.toFixed(1)}%`;
      els.kpiHotSub.textContent = `${MA_LABELS[state.maKey]} ${fmtPct(hot.val)} · 周变动 ${fmtSigned(hot.wow, 3, 'pct')}`;
      els.kpiCold.textContent = `${cold.series.name} ${cold.pct.toFixed(1)}%`;
      els.kpiColdSub.textContent = `${MA_LABELS[state.maKey]} ${fmtPct(cold.val)} · 周变动 ${fmtSigned(cold.wow, 3, 'pct')}`;
    }

    // Update quadrant pill counts
    const pills = els.quadFilter.querySelectorAll('.qpill');
    pills.forEach(btn => {
      const q = btn.dataset.quad;
      if (!q) btn.textContent = `全部 (${quadItems.length})`;
      else btn.textContent = `${q} (${counts[q] || 0})`;
    });
  }

  function renderQuadTable(quadItems) {
    const filtered = state.quadFilter
      ? quadItems.filter(it => it.quadrant === state.quadFilter)
      : quadItems.slice();
    filtered.sort((a, b) => b.pct - a.pct);

    els.quadTbody.innerHTML = filtered.map(it => {
      const qb = (QUAD_COLORS[it.quadrant] || {}).badge || '';
      const wowCls = it.wow > 0 ? 'chg-up' : (it.wow < 0 ? 'chg-down' : 'chg-flat');
      return `<tr data-code="${it.series.code}">
        <td><strong>${it.series.name}</strong></td>
        <td class="num">${fmtPct(it.val)}</td>
        <td class="num">${it.pct.toFixed(1)}%</td>
        <td class="num ${wowCls}">${fmtSigned(it.wow, 2)}</td>
        <td><span class="qbadge ${qb}">${it.quadrant}</span></td>
      </tr>`;
    }).join('');

    els.quadTbody.querySelectorAll('tr').forEach(tr => {
      tr.addEventListener('click', () => jumpToSeriesCard(tr.dataset.code));
      tr.addEventListener('mouseenter', () => {
        state.hoveredQuadCode = tr.dataset.code;
        drawQuadChart(quadItems);
      });
      tr.addEventListener('mouseleave', () => {
        state.hoveredQuadCode = null;
        drawQuadChart(quadItems);
      });
    });
  }

  function drawQuadChart(quadItems) {
    const canvas = els.quadCanvas;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const W = Math.max(320, Math.floor(rect.width));
    const H = Math.max(320, Math.floor(rect.height));
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);

    const pad = { top: 34, right: 26, bottom: 44, left: 58 };
    const pw = W - pad.left - pad.right;
    const ph = H - pad.top - pad.bottom;

    const maxAbsY = Math.max(
      0.15,
      ...quadItems.map(it => Math.abs(it.wow || 0))
    ) * 1.18;
    const yMin = -maxAbsY;
    const yMax = maxAbsY;

    const xOf = pct => pad.left + (pct / 100) * pw;
    const yOf = wow => pad.top + ph - ((wow - yMin) / (yMax - yMin)) * ph;

    // Subtle quadrant background tints
    const x50 = xOf(50);
    const y0 = yOf(0);
    ctx.fillStyle = 'rgba(37, 99, 235, 0.035)';
    ctx.fillRect(pad.left, pad.top, x50 - pad.left, y0 - pad.top); // 底部回升
    ctx.fillStyle = 'rgba(220, 38, 38, 0.04)';
    ctx.fillRect(x50, pad.top, W - pad.right - x50, y0 - pad.top); // 强者恒强
    ctx.fillStyle = 'rgba(22, 163, 74, 0.035)';
    ctx.fillRect(pad.left, y0, x50 - pad.left, pad.top + ph - y0); // 重点关注
    ctx.fillStyle = 'rgba(217, 119, 6, 0.04)';
    ctx.fillRect(x50, y0, W - pad.right - x50, pad.top + ph - y0); // 高位回落

    // Gridlines
    ctx.strokeStyle = '#e5edf5';
    ctx.lineWidth = 1;
    for (let x = 0; x <= 100; x += 20) {
      const px = xOf(x);
      ctx.beginPath(); ctx.moveTo(px, pad.top); ctx.lineTo(px, pad.top + ph); ctx.stroke();
    }
    for (let g = 0; g <= 4; g++) {
      const py = pad.top + (g / 4) * ph;
      ctx.beginPath(); ctx.moveTo(pad.left, py); ctx.lineTo(W - pad.right, py); ctx.stroke();
    }

    // Center dashed dividers (x=50, y=0)
    ctx.save();
    ctx.strokeStyle = '#7f93a8';
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x50, pad.top); ctx.lineTo(x50, pad.top + ph); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(pad.left, y0); ctx.lineTo(W - pad.right, y0); ctx.stroke();
    ctx.restore();

    // Quadrant corner badges
    const qLabels = [
      { text: '底部回升', x: pad.left + 10, y: pad.top + 10, align: 'left', bg: '#1d4ed8' },
      { text: '强者恒强', x: W - pad.right - 10, y: pad.top + 10, align: 'right', bg: '#b91c1c' },
      { text: '重点关注', x: pad.left + 10, y: pad.top + ph - 28, align: 'left', bg: '#15803d' },
      { text: '高位回落', x: W - pad.right - 10, y: pad.top + ph - 28, align: 'right', bg: '#b45309' },
    ];
    ctx.font = 'bold 12px system-ui, "Microsoft YaHei", sans-serif';
    qLabels.forEach(ql => {
      const tw = ctx.measureText(ql.text).width + 14;
      const bx = ql.align === 'left' ? ql.x : ql.x - tw;
      ctx.fillStyle = ql.bg;
      ctx.beginPath();
      ctx.roundRect(bx, ql.y, tw, 20, 4);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(ql.text, bx + tw / 2, ql.y + 10.5);
    });

    // Plot border
    ctx.strokeStyle = '#8fa3b8';
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left, pad.top, pw, ph);

    // Axis ticks & titles
    ctx.fillStyle = '#4e6175';
    ctx.font = '11px system-ui, "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let x = 0; x <= 100; x += 20) {
      ctx.fillText(`${x}%`, xOf(x), pad.top + ph + 7);
    }
    ctx.font = 'bold 12px system-ui, "Microsoft YaHei", sans-serif';
    ctx.fillText(`拥挤度近5年历史分位数（${MA_LABELS[state.maKey]}）`, pad.left + pw / 2, H - 18);

    ctx.font = '11px system-ui, "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let g = 0; g <= 4; g++) {
      const py = pad.top + (g / 4) * ph;
      const val = yMax - (g / 4) * (yMax - yMin);
      ctx.fillText((val > 0 ? '+' : '') + val.toFixed(2), pad.left - 7, py);
    }
    ctx.save();
    ctx.translate(15, pad.top + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = 'bold 12px system-ui, "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('周度环比变动（百分点）', 0, 0);
    ctx.restore();

    // Title
    ctx.fillStyle = '#102844';
    ctx.font = 'bold 13px system-ui, "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`申万一级行业拥挤度四象限（${state.data.dates[state.dateIdx]} · ${MA_LABELS[state.maKey]}）`, pad.left, 20);

    // Compute screen coordinates & greedy label placement to prevent overlaps
    const pts = quadItems.map(it => ({
      ...it,
      px: xOf(it.pct),
      py: yOf(it.wow),
      dimmed: Boolean(state.quadFilter && it.quadrant !== state.quadFilter),
    }));
    state.quadPoints = pts;

    // Draw dots first
    pts.forEach(p => {
      const isHover = state.hoveredQuadCode === p.series.code;
      const color = (QUAD_COLORS[p.quadrant] || {}).fill || '#991b1b';
      ctx.save();
      ctx.globalAlpha = p.dimmed ? 0.2 : 0.92;
      ctx.fillStyle = color;
      ctx.strokeStyle = isHover ? '#102844' : '#ffffff';
      ctx.lineWidth = isHover ? 2.5 : 1.2;
      const r = isHover ? 7.5 : 5.2;
      // Diamond marker (honoring original matplotlib marker='D')
      ctx.beginPath();
      ctx.moveTo(p.px, p.py - r);
      ctx.lineTo(p.px + r, p.py);
      ctx.lineTo(p.px, p.py + r);
      ctx.lineTo(p.px - r, p.py);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    });

    // Multi-ring radial non-overlapping label placement (fans out tightly clustered points cleanly)
    const placedBoxes = [];
    // Reserve quadrant badge areas
    placedBoxes.push({ x1: pad.left + 6, y1: pad.top + 6, x2: pad.left + 94, y2: pad.top + 34 });
    placedBoxes.push({ x1: W - pad.right - 94, y1: pad.top + 6, x2: W - pad.right - 6, y2: pad.top + 34 });
    placedBoxes.push({ x1: pad.left + 6, y1: pad.top + ph - 34, x2: pad.left + 94, y2: pad.top + ph - 6 });
    placedBoxes.push({ x1: W - pad.right - 94, y1: pad.top + ph - 34, x2: W - pad.right - 6, y2: pad.top + ph - 6 });

    ctx.textBaseline = 'middle';
    const candidateOffsets = [];
    const radii = [12, 24, 38, 56, 78, 102];
    const anglesDeg = [-90, 90, -45, 45, -135, 135, 0, 180, -68, 68, -112, 112, -22, 22, -158, 158];
    for (const r of radii) {
      for (const deg of anglesDeg) {
        const rad = (deg * Math.PI) / 180;
        candidateOffsets.push([Math.round(Math.cos(rad) * r), Math.round(Math.sin(rad) * r)]);
      }
    }

    const overlapArea = (a, b) => {
      const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
      const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
      return ix * iy;
    };

    // Sort by density: place extreme points first, then fan out central cluster
    const orderedPts = pts.slice().sort((a, b) => Math.abs(b.wow) - Math.abs(a.wow));

    orderedPts.forEach(p => {
      if (p.dimmed) return;
      const text = p.series.name;
      const isHover = state.hoveredQuadCode === p.series.code;
      ctx.font = isHover ? 'bold 12px system-ui, "Microsoft YaHei", sans-serif' : '11px system-ui, "Microsoft YaHei", sans-serif';
      const tw = ctx.measureText(text).width + 6;
      const th = 15;

      let bestBox = null, bestScore = Infinity, bestCx = p.px, bestCy = p.py;
      for (const [ox, oy] of candidateOffsets) {
        const cx = p.px + ox;
        const cy = p.py + oy;
        const x1 = ox >= 0 ? cx : cx - tw;
        const x2 = x1 + tw;
        const y1 = cy - th / 2;
        const y2 = cy + th / 2;
        if (x1 < pad.left + 2 || x2 > W - pad.right - 2 || y1 < pad.top + 2 || y2 > pad.top + ph - 2) continue;
        const box = { x1, y1, x2, y2 };
        let score = 0;
        for (const pb of placedBoxes) score += overlapArea(box, pb) * 25;
        for (const other of pts) {
          if (other === p) continue;
          if (other.px >= x1 - 5 && other.px <= x2 + 5 && other.py >= y1 - 5 && other.py <= y2 + 5) score += 600;
        }
        // Slight preference for fanning upward when wow >= 0, downward when wow < 0
        if ((p.wow >= 0 && oy > 0) || (p.wow < 0 && oy < 0)) score += 6;
        score += Math.hypot(ox, oy) * 0.35;
        if (score < bestScore) {
          bestScore = score;
          bestBox = box;
          bestCx = x1 + 3;
          bestCy = cy;
        }
        if (score < 12) break;
      }
      if (!bestBox) {
        bestBox = { x1: p.px + 7, y1: p.py - 7, x2: p.px + 7 + tw, y2: p.py + 7 };
        bestCx = p.px + 9;
        bestCy = p.py;
      }
      placedBoxes.push(bestBox);

      // Leader line when label is offset away from dot
      const nearX = Math.max(bestBox.x1, Math.min(bestBox.x2, p.px));
      const nearY = Math.max(bestBox.y1, Math.min(bestBox.y2, p.py));
      const dist = Math.hypot(nearX - p.px, nearY - p.py);
      if (dist > 8) {
        ctx.strokeStyle = isHover ? '#102844' : 'rgba(100, 116, 139, 0.5)';
        ctx.lineWidth = isHover ? 1.2 : 0.75;
        ctx.beginPath();
        ctx.moveTo(p.px, p.py);
        ctx.lineTo(nearX, nearY);
        ctx.stroke();
      }
      ctx.fillStyle = isHover ? '#102844' : '#1e293b';
      ctx.textAlign = 'left';
      ctx.fillText(text, bestCx, bestCy);
    });
  }

  function bindQuadInteractions() {
    const canvas = els.quadCanvas;
    canvas.addEventListener('mousemove', e => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      let best = null, bestD = 18;
      for (const p of state.quadPoints) {
        if (p.dimmed) continue;
        const d = Math.hypot(p.px - mx, p.py - my);
        if (d < bestD) { bestD = d; best = p; }
      }
      const nextCode = best ? best.series.code : null;
      if (nextCode !== state.hoveredQuadCode) {
        state.hoveredQuadCode = nextCode;
        drawQuadChart(state.quadPoints);
      }
      if (best) {
        els.tooltip.innerHTML =
          `<div class="tt-title">${best.series.name}（${best.series.code}）</div>` +
          `<div class="tt-row"><span class="tt-k">象限</span><span class="tt-v">${best.quadrant}</span></div>` +
          `<div class="tt-row"><span class="tt-k">${MA_LABELS[state.maKey]}</span><span class="tt-v">${fmtPct(best.val)}</span></div>` +
          `<div class="tt-row"><span class="tt-k">近5年历史分位</span><span class="tt-v">${best.pct.toFixed(1)}%</span></div>` +
          `<div class="tt-row"><span class="tt-k">周度环比变动</span><span class="tt-v">${fmtSigned(best.wow, 3, ' pct')}</span></div>` +
          `<div class="tt-row"><span class="tt-k">当日成交额 / 占比</span><span class="tt-v">${fmtYi(best.amountYi)} (${fmtPct(best.share)})</span></div>` +
          `<div style="margin-top:4px;font-size:0.74rem;color:#93c5fd">点击散点定位至下方详细时序图</div>`;
        showTooltipAt(e.clientX, e.clientY);
      } else {
        els.tooltip.hidden = true;
      }
    });

    canvas.addEventListener('mouseleave', () => {
      els.tooltip.hidden = true;
      if (state.hoveredQuadCode) {
        state.hoveredQuadCode = null;
        drawQuadChart(state.quadPoints);
      }
    });

    canvas.addEventListener('click', () => {
      if (state.hoveredQuadCode) {
        jumpToSeriesCard(state.hoveredQuadCode);
      }
    });
  }

  function showTooltipAt(cx, cy) {
    els.tooltip.hidden = false;
    const tw = els.tooltip.offsetWidth || 260;
    const th = els.tooltip.offsetHeight || 150;
    const left = Math.min(window.innerWidth - tw - 10, cx + 14);
    const top = Math.min(window.innerHeight - th - 10, cy + 14);
    els.tooltip.style.left = Math.max(8, left) + 'px';
    els.tooltip.style.top = Math.max(8, top) + 'px';
  }

  function jumpToSeriesCard(code) {
    let card = document.querySelector(`.chart-card[data-code="${CSS.escape(code)}"]`);
    if (!card) {
      // Reset filters so target card becomes visible
      state.groupId = '';
      state.search = '';
      els.groupSelect.value = '';
      els.searchInput.value = '';
      renderSeriesGrid();
      card = document.querySelector(`.chart-card[data-code="${CSS.escape(code)}"]`);
    }
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.remove('flash-highlight');
      void card.offsetWidth;
      card.classList.add('flash-highlight');
      setTimeout(() => card.classList.remove('flash-highlight'), 2200);
    }
  }

  function getFilteredSeries() {
    const q = state.search.trim().toLowerCase();
    const list = state.data.series
      .filter(s => s.status === 'ok')
      .filter(s => {
        if (state.groupId === 'sw1') return s.is_sw1_quadrant;
        if (state.groupId) return s.group_id === state.groupId;
        return true;
      })
      .filter(s => {
        if (!q) return true;
        return `${s.name} ${s.code} ${s.subsection}`.toLowerCase().includes(q);
      })
      .map(s => ({
        series: s,
        snap: computeSnapshotStats(s, state.dateIdx, state.maKey),
      }))
      .filter(x => x.snap !== null);

    if (state.sortBy === 'pct_desc') list.sort((a, b) => (b.snap.pct ?? -1) - (a.snap.pct ?? -1));
    else if (state.sortBy === 'pct_asc') list.sort((a, b) => (a.snap.pct ?? 999) - (b.snap.pct ?? 999));
    else if (state.sortBy === 'wow_desc') list.sort((a, b) => (b.snap.wow ?? -999) - (a.snap.wow ?? -999));
    else if (state.sortBy === 'val_desc') list.sort((a, b) => (b.snap.val ?? -1) - (a.snap.val ?? -1));
    return list;
  }

  function drawDualChart(canvas, series, hoverLocalIdx = -1) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const W = Math.max(280, Math.floor(rect.width));
    const H = Math.max(220, Math.floor(rect.height));
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, W, H);

    const winStartGlobal = getWindowStartGlobalIdx();
    const dIdxArr = series.d_idx;
    let startLocal = 0;
    while (startLocal < dIdxArr.length && dIdxArr[startLocal] < winStartGlobal) startLocal++;
    const endLocal = dIdxArr.length - 1;
    if (startLocal > endLocal) return;

    const n = endLocal - startLocal + 1;
    const pad = { top: 12, right: 54, bottom: 34, left: 46 };
    const pw = W - pad.left - pad.right;
    const ph = H - pad.top - pad.bottom;

    const crowdArr = series[state.maKey];
    const meanArr = series.mean;
    const upArr = series.upper;
    const loArr = series.lower;
    const closeArr = series.close;

    // Left axis min/max (crowding + mean + upper + lower)
    let lMin = Infinity, lMax = -Infinity;
    let rMin = Infinity, rMax = -Infinity;
    for (let i = startLocal; i <= endLocal; i++) {
      for (const v of [crowdArr[i], meanArr[i], upArr[i], loArr[i]]) {
        if (v !== null && v !== undefined) {
          if (v < lMin) lMin = v;
          if (v > lMax) lMax = v;
        }
      }
      const c = closeArr[i];
      if (c !== null && c !== undefined) {
        if (c < rMin) rMin = c;
        if (c > rMax) rMax = c;
      }
    }
    if (!Number.isFinite(lMin) || lMin === lMax) { lMin = 0; lMax = 1; }
    if (!Number.isFinite(rMin) || rMin === rMax) { rMin = 0; rMax = 1; }
    const lPad = (lMax - lMin) * 0.08;
    const rPad = (rMax - rMin) * 0.08;
    lMin -= lPad; lMax += lPad;
    rMin -= rPad; rMax += rPad;

    const xOf = localI => pad.left + (n === 1 ? pw / 2 : ((localI - startLocal) / (n - 1)) * pw);
    const yL = v => pad.top + ph - ((v - lMin) / (lMax - lMin)) * ph;
    const yR = v => pad.top + ph - ((v - rMin) / (rMax - rMin)) * ph;

    // Gridlines
    ctx.strokeStyle = '#e8eef5';
    ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const y = pad.top + (g / 4) * ph;
      ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(W - pad.right, y); ctx.stroke();
    }

    const drawLine = (arr, yFn, color, width, dash = null) => {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (let i = startLocal; i <= endLocal; i++) {
        const v = arr[i];
        if (v === null || v === undefined) { started = false; continue; }
        const x = xOf(i), y = yFn(v);
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };

    // Draw right axis Close first (vivid orange) so red crowding stands out clearly on top
    drawLine(closeArr, yR, '#f59e0b', 1.45);
    // Draw ±1σ green dashed bands & neutral slate expanding mean
    drawLine(upArr, yL, '#15803d', 1.05, [3, 3]);
    drawLine(loArr, yL, '#15803d', 1.05, [3, 3]);
    drawLine(meanArr, yL, '#64748b', 1.2);
    // Draw primary crowding line in crisp crimson red
    drawLine(crowdArr, yL, '#c81e1e', 1.75);

    // Selected observation date vertical line
    const selLocal = getSeriesLocalIdx(series, state.dateIdx);
    if (selLocal >= startLocal && selLocal <= endLocal) {
      const sx = xOf(selLocal);
      ctx.save();
      ctx.strokeStyle = 'rgba(107, 51, 158, 0.55)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 2]);
      ctx.beginPath(); ctx.moveTo(sx, pad.top); ctx.lineTo(sx, pad.top + ph); ctx.stroke();
      ctx.restore();

      const sv = crowdArr[selLocal];
      if (sv !== null) {
        ctx.beginPath();
        ctx.arc(sx, yL(sv), 3.8, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#6b339e';
        ctx.stroke();
      }
    }

    // Hover crosshair
    if (hoverLocalIdx >= startLocal && hoverLocalIdx <= endLocal) {
      const hx = xOf(hoverLocalIdx);
      ctx.save();
      ctx.strokeStyle = '#102844';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(hx, pad.top); ctx.lineTo(hx, pad.top + ph); ctx.stroke();
      ctx.restore();
      const hv = crowdArr[hoverLocalIdx];
      if (hv !== null) {
        ctx.beginPath();
        ctx.arc(hx, yL(hv), 4, 0, Math.PI * 2);
        ctx.fillStyle = '#c81e1e';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    // Axes frame
    ctx.strokeStyle = '#92a5b8';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.left, pad.top);
    ctx.lineTo(pad.left, pad.top + ph);
    ctx.lineTo(W - pad.right, pad.top + ph);
    ctx.moveTo(W - pad.right, pad.top);
    ctx.lineTo(W - pad.right, pad.top + ph);
    ctx.stroke();

    // Y ticks
    ctx.fillStyle = '#536578';
    ctx.font = '10px system-ui, "Microsoft YaHei", sans-serif';
    ctx.textBaseline = 'middle';
    for (let g = 0; g <= 4; g++) {
      const y = pad.top + (g / 4) * ph;
      const lv = lMax - (g / 4) * (lMax - lMin);
      const rv = rMax - (g / 4) * (rMax - rMin);
      ctx.textAlign = 'right';
      ctx.fillText(lv.toFixed(lv >= 10 ? 1 : 2) + '%', pad.left - 4, y);
      ctx.textAlign = 'left';
      ctx.fillText(rv >= 1000 ? Math.round(rv).toString() : rv.toFixed(1), W - pad.right + 4, y);
    }

    // X ticks (~5 evenly spaced dates)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const tickCount = 5;
    for (let t = 0; t < tickCount; t++) {
      const li = Math.round(startLocal + (t / (tickCount - 1)) * (endLocal - startLocal));
      const dStr = state.data.dates[dIdxArr[li]];
      const label = state.winMode === 'all' || state.winMode === '3y' ? dStr.slice(0, 7) : dStr.slice(5);
      ctx.fillText(label, xOf(li), pad.top + ph + 7);
    }

    canvas._meta = { series, startLocal, endLocal, pad, pw, ph };
  }

  function attachSeriesHover(canvas) {
    canvas.addEventListener('mousemove', e => {
      const m = canvas._meta;
      if (!m) return;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const frac = Math.max(0, Math.min(1, (mx - m.pad.left) / m.pw));
      const li = Math.round(m.startLocal + frac * (m.endLocal - m.startLocal));
      drawDualChart(canvas, m.series, li);

      const s = m.series;
      const gIdx = s.d_idx[li];
      const dStr = state.data.dates[gIdx];
      const bmAmt = state.data.benchmark_series.amount_yi[gIdx];
      els.tooltip.innerHTML =
        `<div class="tt-title">${s.name}（${s.code}） · ${dStr}</div>` +
        `<div class="tt-row"><span class="tt-k">20日MA 占比</span><span class="tt-v">${fmtPct(s.ma20[li])}</span></div>` +
        `<div class="tt-row"><span class="tt-k">5日MA 占比</span><span class="tt-v">${fmtPct(s.ma5[li])}</span></div>` +
        `<div class="tt-row"><span class="tt-k">日度成交额占比</span><span class="tt-v">${fmtPct(s.share[li])}</span></div>` +
        `<div class="tt-row"><span class="tt-k">扩展均值 / ±1σ</span><span class="tt-v">${fmtPct(s.mean[li])} (${fmtPct(s.lower[li])} ~ ${fmtPct(s.upper[li])})</span></div>` +
        `<div class="tt-row"><span class="tt-k">标的 / 全A 成交额</span><span class="tt-v">${fmtYi(s.amount_yi[li])} / ${fmtYi(bmAmt)}</span></div>` +
        `<div class="tt-row"><span class="tt-k">指数收盘价</span><span class="tt-v">${fmtClose(s.close[li])}</span></div>`;
      showTooltipAt(e.clientX, e.clientY);
    });

    canvas.addEventListener('mouseleave', () => {
      els.tooltip.hidden = true;
      if (canvas._meta) drawDualChart(canvas, canvas._meta.series, -1);
    });
  }

  function renderSeriesGrid() {
    const items = getFilteredSeries();
    els.countInfo.textContent = `当前展示 ${items.length} / ${state.data.meta.ready_indices} 个标的`;
    els.legendCrowdLabel.textContent = `拥挤度：${MA_LABELS[state.maKey]}（左轴）`;
    const shortMa = state.maKey === 'ma20' ? '20日MA' : (state.maKey === 'ma5' ? '5日MA' : '日度');

    const winStart = state.data.dates[getWindowStartGlobalIdx()];
    const curDate = state.data.dates[state.dateIdx];
    els.rangeInfo.textContent = `展示区间：${winStart} 至 ${state.data.meta.through} · 观察日：${curDate}`;

    if (!items.length) {
      els.grid.innerHTML = '<div class="empty-state">当前筛选条件下暂无匹配标的，请调整关键词或点击“重置筛选”。</div>';
      return;
    }

    els.grid.innerHTML = '';
    const toDraw = [];

    items.forEach(({ series, snap }) => {
      const card = document.createElement('article');
      card.className = 'chart-card';
      card.dataset.code = series.code;

      const wowCls = snap.wow > 0 ? 'chg-up' : (snap.wow < 0 ? 'chg-down' : 'chg-flat');
      const qb = series.is_sw1_quadrant && QUAD_COLORS[snap.quadrant]
        ? `<span class="qbadge ${QUAD_COLORS[snap.quadrant].badge}">${snap.quadrant}</span>`
        : '';

      card.innerHTML = `
        <div class="card-head">
          <div class="card-title-wrap">
            <h3 class="card-title">${series.name}<span class="card-code">${series.code}</span></h3>
            <div class="card-tags">
              <span class="tag">${series.subsection}</span>
              <span class="tag tag-pct tabular">分位 ${snap.pct !== null ? snap.pct.toFixed(1) + '%' : '--'}</span>
              ${qb}
            </div>
          </div>
          <div class="card-metrics tabular">
            <div class="card-val-label">成交额占比 · ${shortMa}</div>
            <div class="card-val">${fmtPct(snap.val)}</div>
            <div class="card-chg ${wowCls}">周变动 ${fmtSigned(snap.wow, 3, 'pct')} · 收 ${fmtClose(snap.close)}</div>
          </div>
        </div>
        <div class="card-legend" aria-label="单图图例">
          <span class="card-legend-item"><i class="swatch swatch-crowd"></i>拥挤度（${shortMa}，左轴）</span>
          <span class="card-legend-item"><i class="swatch swatch-close"></i>指数走势（右轴）</span>
          <span class="card-legend-item"><i class="swatch swatch-mean"></i>均值</span>
          <span class="card-legend-item"><i class="swatch swatch-band"></i>±1σ</span>
        </div>
        <div class="canvas-wrap"><canvas aria-label="${series.name} 成交金额占比趋势图"></canvas></div>
      `;

      const canvas = card.querySelector('canvas');
      els.grid.appendChild(card);
      toDraw.push({ canvas, series });
    });

    requestAnimationFrame(() => {
      toDraw.forEach(({ canvas, series }) => {
        drawDualChart(canvas, series, -1);
        attachSeriesHover(canvas);
      });
    });
  }

  function renderAll() {
    const latestIdx = state.data.dates.length - 1;
    els.btnLatest.disabled = state.dateIdx === latestIdx;
    const quadItems = computeSw1QuadrantData();
    updateKPIs(quadItems);
    renderQuadTable(quadItems);
    drawQuadChart(quadItems);
    renderSeriesGrid();
  }

  function bindEvents() {
    els.maSwitcher.querySelectorAll('.pill').forEach(btn => {
      btn.addEventListener('click', () => {
        els.maSwitcher.querySelectorAll('.pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.maKey = btn.dataset.ma;
        renderAll();
      });
    });

    els.winSwitcher.querySelectorAll('.pill').forEach(btn => {
      btn.addEventListener('click', () => {
        els.winSwitcher.querySelectorAll('.pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.winMode = btn.dataset.win;
        renderSeriesGrid();
      });
    });

    els.dateSelect.addEventListener('change', () => {
      state.dateIdx = Number(els.dateSelect.value);
      renderAll();
    });

    els.btnLatest.addEventListener('click', () => {
      state.dateIdx = state.data.dates.length - 1;
      els.dateSelect.value = String(state.dateIdx);
      renderAll();
    });

    els.groupSelect.addEventListener('change', () => {
      state.groupId = els.groupSelect.value;
      renderSeriesGrid();
    });

    els.sortSelect.addEventListener('change', () => {
      state.sortBy = els.sortSelect.value;
      renderSeriesGrid();
    });

    els.searchInput.addEventListener('input', () => {
      state.search = els.searchInput.value;
      renderSeriesGrid();
    });

    els.btnReset.addEventListener('click', () => {
      state.groupId = '';
      state.sortBy = 'default';
      state.search = '';
      state.quadFilter = '';
      els.groupSelect.value = '';
      els.sortSelect.value = 'default';
      els.searchInput.value = '';
      els.quadFilter.querySelectorAll('.qpill').forEach(b => b.classList.toggle('active', b.dataset.quad === ''));
      renderAll();
    });

    els.quadFilter.querySelectorAll('.qpill').forEach(btn => {
      btn.addEventListener('click', () => {
        els.quadFilter.querySelectorAll('.qpill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.quadFilter = btn.dataset.quad;
        const quadItems = computeSw1QuadrantData();
        renderQuadTable(quadItems);
        drawQuadChart(quadItems);
      });
    });

    bindQuadInteractions();

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(renderAll, 160);
    });
  }

  async function init() {
    try {
      const resp = await fetch('api/crowding.json', { cache: 'no-cache' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.data = await resp.json();
      const m = state.data.meta;

      els.through.textContent = m.through || '--';
      els.published.textContent = `更新于 ${m.published_at || '--'}（北京时间）`;

      // Populate observation dates (most recent 250 trading days + year-end checkpoints for quick access)
      const dates = state.data.dates;
      state.dateIdx = dates.length - 1;
      const opts = [];
      for (let i = dates.length - 1; i >= 0; i--) {
        opts.push(`<option value="${i}">${dates[i]}</option>`);
      }
      els.dateSelect.innerHTML = opts.join('');
      els.dateSelect.value = String(state.dateIdx);

      // Populate group filter
      const grpOpts = [
        `<option value="">全部标的 (${m.ready_indices})</option>`,
        `<option value="sw1">申万一级四象限行业 (${m.sw1_count})</option>`,
      ];
      state.data.groups.forEach(g => {
        grpOpts.push(`<option value="${g.id}">${g.subsection} (${g.count})</option>`);
      });
      els.groupSelect.innerHTML = grpOpts.join('');

      [els.dateSelect, els.groupSelect, els.sortSelect, els.searchInput, els.btnReset].forEach(el => {
        el.disabled = false;
      });

      bindEvents();
      renderAll();
    } catch (err) {
      els.through.textContent = '加载失败';
      els.grid.innerHTML = `<div class="empty-state">无法加载本地数据快照（api/crowding.json）：${err.message}</div>`;
    }
  }

  init();
})();
