/**
 * Runner Pulse Analytics - Deep Physiology Insights Engine
 * 1. ACWR 急慢性訓練負荷比 (Acute:Chronic Workload Ratio) 疲勞紅綠燈
 * 2. 有氧解耦率 (Aerobic Decoupling / Pa:HR Drift) 心率漂移分析
 */

import { getActivityTimestamp } from './activityParser.js';
import { formatDate } from './formatters.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * 取得單筆活動的訓練負荷分數 (優先使用 TRIMP/訓練點數，缺少時以 時間×RPE 推估)
 * @param {object} log
 * @returns {number}
 */
export function getActivityLoad(log) {
  if (!log) return 0;
  if (typeof log.trainingLoad === 'number' && log.trainingLoad > 0) {
    return log.trainingLoad;
  }
  const durMin = (log.durationTotalSec || 0) / 60;
  if (durMin > 0) {
    const rpe = (typeof log.rpe === 'number' && log.rpe > 0) ? log.rpe : 3;
    return Math.round(durMin * (rpe / 10) * 10) / 10;
  }
  return 0;
}

/**
 * 計算 ACWR 急慢性訓練負荷比 (7天急性負荷 vs 28天慢性週均負荷)
 * @param {Array<object>} logs
 * @param {Date} [referenceDate=new Date()]
 * @returns {{
 *   ratio: number,
 *   acuteLoad: number,
 *   chronicLoad: number,
 *   anchorDateStr: string,
 *   isStaleFallback: boolean,
 *   status: { label: string, level: string, color: string, icon: string, advice: string },
 *   weeklyLoads: Array<{ label: string, load: number }>
 * }}
 */
export function calculateACWR(logs = [], referenceDate = new Date()) {
  const validLogs = (logs || []).filter(l => getActivityTimestamp(l) > 0);
  const todayEnd = new Date(referenceDate);
  todayEnd.setHours(23, 59, 59, 999);

  // 若最近 28 天內皆無紀錄，自動以最新一筆活動日期作為基準 (相容模擬資料或休季檢視)
  let anchorEnd = todayEnd;
  let isStaleFallback = false;

  if (validLogs.length > 0) {
    const latestTs = Math.max(...validLogs.map(l => getActivityTimestamp(l)));
    if (todayEnd.getTime() - latestTs > 28 * MS_PER_DAY) {
      anchorEnd = new Date(latestTs);
      anchorEnd.setHours(23, 59, 59, 999);
      isStaleFallback = true;
    }
  }

  const anchorMs = anchorEnd.getTime();
  const acuteStartMs = anchorMs - 7 * MS_PER_DAY;
  const chronicStartMs = anchorMs - 28 * MS_PER_DAY;

  let acuteLoad = 0;
  let chronicTotal = 0;
  const weekBuckets = [0, 0, 0, 0]; // [W-3, W-2, W-1, 本週7天]

  validLogs.forEach(log => {
    const ts = getActivityTimestamp(log);
    if (ts > anchorMs || ts <= chronicStartMs) return;

    const load = getActivityLoad(log);
    chronicTotal += load;
    if (ts > acuteStartMs) {
      acuteLoad += load;
    }

    const daysAgo = Math.floor((anchorMs - ts) / MS_PER_DAY);
    const bucketIdx = 3 - Math.min(3, Math.floor(daysAgo / 7));
    weekBuckets[bucketIdx] += load;
  });

  acuteLoad = Math.round(acuteLoad);
  const chronicLoad = Math.round((chronicTotal / 4) * 10) / 10;
  const ratio = chronicLoad > 0
    ? Math.round((acuteLoad / chronicLoad) * 100) / 100
    : (acuteLoad > 0 ? 1.5 : 0);

  let status;
  if (chronicLoad === 0 && acuteLoad === 0) {
    status = {
      label: '無近期負荷資料',
      level: 'none',
      color: '#94a3b8',
      icon: '⚪',
      advice: '近 28 天無訓練紀錄，建議從 Zone 1–2 輕鬆跑開始逐步恢復跑量。'
    };
  } else if (ratio < 0.8) {
    status = {
      label: '減量 / 負荷偏低',
      level: 'underload',
      color: '#38bdf8',
      icon: '🔵',
      advice: '近期負荷低於 4 週平均，若是賽前減量期屬正常；若在備戰期可適度增加有氧里程。'
    };
  } else if (ratio <= 1.3) {
    status = {
      label: '最佳甜蜜區 (綠燈)',
      level: 'optimal',
      color: '#10b981',
      icon: '🟢',
      advice: '急慢性負荷平衡極佳！體能穩定成長且受傷風險低，可安心依課表推進。'
    };
  } else if (ratio <= 1.5) {
    status = {
      label: '負荷警戒區 (黃燈)',
      level: 'caution',
      color: '#f59e0b',
      icon: '🟡',
      advice: '本週負荷上升較快，請留意雙腳疲勞與晨脈變化，避免連續安排高強度質量課。'
    };
  } else {
    status = {
      label: '過勞高風險 (紅燈)',
      level: 'danger',
      color: '#ef4444',
      icon: '🔴',
      advice: '急性負荷遠高於身體適應水準（>1.5），受傷風險偏高，強烈建議安排恢復跑或休跑 1–2 天！'
    };
  }

  return {
    ratio,
    acuteLoad,
    chronicLoad,
    anchorDateStr: formatDate(anchorEnd),
    isStaleFallback,
    status,
    weeklyLoads: [
      { label: '3週前', load: Math.round(weekBuckets[0]) },
      { label: '2週前', load: Math.round(weekBuckets[1]) },
      { label: '上週', load: Math.round(weekBuckets[2]) },
      { label: '近7天', load: Math.round(weekBuckets[3]) }
    ]
  };
}

/**
 * 計算單筆活動的有氧解耦率 (Aerobic Decoupling / Pa:HR Drift)
 * 比較前半段與後半段的「速度 / 心率」效率比變化
 * @param {object} activity
 * @returns {{
 *   valid: boolean,
 *   reason?: string,
 *   decouplingPct?: number,
 *   efFirst?: number,
 *   efSecond?: number,
 *   hrFirst?: number,
 *   hrSecond?: number,
 *   splitCount?: number,
 *   status?: { label: string, level: string, color: string, icon: string, advice: string }
 * }}
 */
export function calculateAerobicDecoupling(activity) {
  const splits = (activity?.lapSplits || []).filter(
    s => !s.isTimeBased && s.paceSec > 0 && s.hr > 0
  );

  if (splits.length < 4) {
    return { valid: false, reason: '需至少 4 公里完整分段與心率才可評估有氧解耦' };
  }

  const half = Math.floor(splits.length / 2);
  const firstHalf = splits.slice(0, half);
  const secondHalf = splits.slice(half);

  // 速度 (m/min) = 1000 / (paceSec / 60) = 60000 / paceSec
  const calcHalfStats = (arr) => {
    const avgPaceSec = arr.reduce((sum, s) => sum + s.paceSec, 0) / arr.length;
    const avgHr = arr.reduce((sum, s) => sum + s.hr, 0) / arr.length;
    const speedMPerMin = 60000 / avgPaceSec;
    const ef = speedMPerMin / avgHr;
    return { ef, avgHr: Math.round(avgHr), avgPaceSec };
  };

  const s1 = calcHalfStats(firstHalf);
  const s2 = calcHalfStats(secondHalf);
  if (s1.ef <= 0) {
    return { valid: false, reason: '效率因子異常' };
  }

  const decouplingPct = Math.round(((s1.ef - s2.ef) / s1.ef) * 1000) / 10;

  let status;
  if (decouplingPct <= 5.0) {
    status = {
      label: '有氧基底穩固',
      level: 'solid',
      color: '#10b981',
      icon: '🟢',
      advice: '後半程心率與配速幾乎無漂移（≤ 5%），代表此距離下的有氧耐力非常紮實！'
    };
  } else if (decouplingPct <= 10.0) {
    status = {
      label: '輕微心率漂移',
      level: 'mild',
      color: '#f59e0b',
      icon: '🟡',
      advice: '後半程出現 5–10% 心率漂移，屬正常長距離疲勞反應，若天氣炎熱可多留意補水。'
    };
  } else {
    status = {
      label: '顯著有氧解耦',
      level: 'high',
      color: '#ef4444',
      icon: '🔴',
      advice: '後半程心率明顯飆升或配速衰退（> 10%），建議多累積 Zone 2 輕鬆跑來打穩有氧基底。'
    };
  }

  return {
    valid: true,
    decouplingPct,
    efFirst: Math.round(s1.ef * 100) / 100,
    efSecond: Math.round(s2.ef * 100) / 100,
    hrFirst: s1.avgHr,
    hrSecond: s2.avgHr,
    splitCount: splits.length,
    status
  };
}

/**
 * 從歷史日誌萃取長距離有氧跑的解耦率趨勢 (供心率區間分析頁繪圖)
 * 篩選條件：至少 6 公里有效分段之 E / M / 一般有氧跑
 * @param {Array<object>} logs
 * @param {number} [limit=16]
 * @returns {Array<object>}
 */
export function extractDecouplingTrend(logs = [], limit = 16) {
  const aerobicTypes = new Set(['EASY', 'MARATHON', 'GENERAL', 'RACE']);
  const candidates = (logs || [])
    .filter(l => aerobicTypes.has(l.workoutType || 'EASY'))
    .map(l => {
      const res = calculateAerobicDecoupling(l);
      if (!res.valid || res.splitCount < 6) return null;
      return {
        date: formatDate(l.activityDate),
        ts: getActivityTimestamp(l),
        activityId: l.activityId,
        activityName: l.activityName,
        distanceKm: l.distanceKm,
        decouplingPct: res.decouplingPct,
        status: res.status
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.ts - b.ts);

  return candidates.slice(-limit);
}

/**
 * 計算單筆活動的 Banister 心率 TRIMP 負荷 (供「統一心率 TRIMP」模式使用)
 * @param {object} log
 * @param {number} maxHr
 * @param {number} [restHr=54]
 * @returns {number}
 */
function calcBanisterTRIMP(log, maxHr = 196, restHr = 54) {
  const durMin = (log?.durationMovingSec || log?.durationTotalSec || 0) / 60;
  if (durMin <= 0) return 0;

  const hr = log?.hrAvg || 0;
  if (hr <= restHr || maxHr <= restHr) {
    return getActivityLoad(log);
  }

  const hrRatio = Math.min(1.0, Math.max(0.1, (hr - restHr) / (maxHr - restHr)));
  const trimp = durMin * hrRatio * 0.64 * Math.exp(1.92 * hrRatio);
  return Math.round(trimp * 10) / 10;
}

/**
 * 3. Fitness & Freshness (PMC 體適能管理圖表: CTL / ATL / TSB)
 * 仿 Strava Fitness & Freshness，支援 42天體適能 (Fitness)、7天疲累 (Fatigue) 與體態 (Form)
 * @param {Array<object>} logs
 * @param {object} [options]
 */
export function calculateFitnessFreshness(logs = [], options = {}) {
  const mode = options.mode || 'points'; // 'points' | 'trimp'
  const range = options.range || '6m';    // '3m' | '6m' | '1y' | '2y' | 'all'
  const maxHr = options.maxHr || 196;
  const forecastDays = options.forecastDays ?? 10;
  const refDate = options.referenceDate ? new Date(options.referenceDate) : new Date();
  refDate.setHours(0, 0, 0, 0);

  const validLogs = (logs || []).filter(l => {
    const d = formatDate(l.activityDate);
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d);
  });

  if (validLogs.length === 0) {
    return {
      mode,
      range,
      startDateStr: '-',
      todayStr: formatDate(refDate),
      current: { ctl: 0, atl: 0, tsb: 0, status: getFormStatus(0) },
      series: []
    };
  }

  // 聚合每日訓練負荷與活動清單
  const dailyMap = new Map(); // 'YYYY-MM-DD' -> { load, activities }
  let earliestDateStr = null;

  validLogs.forEach(l => {
    const dateStr = formatDate(l.activityDate);
    if (!earliestDateStr || dateStr < earliestDateStr) {
      earliestDateStr = dateStr;
    }

    const load = mode === 'trimp'
      ? calcBanisterTRIMP(l, maxHr)
      : getActivityLoad(l);

    const entry = dailyMap.get(dateStr) || { load: 0, activities: [] };
    entry.load += load;
    entry.activities.push({
      activityId: l.activityId,
      activityName: l.activityName,
      distanceKm: l.distanceKm || 0,
      load: Math.round(load * 10) / 10
    });
    dailyMap.set(dateStr, entry);
  });

  // 從最早一筆紀錄日開始每日滾動計算 CTL / ATL / TSB
  const startCursor = new Date(`${earliestDateStr}T00:00:00`);
  const endCursor = new Date(refDate);
  if (endCursor < startCursor) {
    endCursor.setTime(startCursor.getTime());
  }

  const allSeries = [];
  let ctl = 0;
  let atl = 0;
  const cursor = new Date(startCursor);

  while (cursor <= endCursor) {
    const dateStr = formatDate(cursor);
    const dayInfo = dailyMap.get(dateStr);
    const load = dayInfo ? Math.round(dayInfo.load * 10) / 10 : 0;

    ctl = ctl + (load - ctl) / 42;
    atl = atl + (load - atl) / 7;
    const tsb = ctl - atl;

    allSeries.push({
      date: dateStr,
      load,
      ctl: Math.round(ctl * 10) / 10,
      atl: Math.round(atl * 10) / 10,
      tsb: Math.round(tsb * 10) / 10,
      activities: dayInfo ? dayInfo.activities : [],
      isForecast: false
    });

    cursor.setDate(cursor.getDate() + 1);
  }

  const latestActual = allSeries[allSeries.length - 1] || { ctl: 0, atl: 0, tsb: 0 };

  // 未來 N 天若休息不跑的衰減預測 (虛線)
  let fCtl = ctl;
  let fAtl = atl;
  for (let i = 1; i <= forecastDays; i++) {
    const fDate = new Date(endCursor);
    fDate.setDate(fDate.getDate() + i);
    fCtl = fCtl + (0 - fCtl) / 42;
    fAtl = fAtl + (0 - fAtl) / 7;
    const fTsb = fCtl - fAtl;

    allSeries.push({
      date: formatDate(fDate),
      load: 0,
      ctl: Math.round(fCtl * 10) / 10,
      atl: Math.round(fAtl * 10) / 10,
      tsb: Math.round(fTsb * 10) / 10,
      activities: [],
      isForecast: true
    });
  }

  // 依選定時間範圍裁切顯示視窗
  let cutoffDateStr = earliestDateStr;
  if (range !== 'all') {
    const cutoff = new Date(endCursor);
    if (range === '3m') cutoff.setMonth(cutoff.getMonth() - 3);
    else if (range === '6m') cutoff.setMonth(cutoff.getMonth() - 6);
    else if (range === '1y') cutoff.setFullYear(cutoff.getFullYear() - 1);
    else if (range === '2y') cutoff.setFullYear(cutoff.getFullYear() - 2);
    cutoffDateStr = formatDate(cutoff);
  }

  const visibleSeries = allSeries.filter(pt => pt.date >= cutoffDateStr);

  return {
    mode,
    range,
    startDateStr: earliestDateStr,
    todayStr: formatDate(endCursor),
    current: {
      ctl: latestActual.ctl,
      atl: latestActual.atl,
      tsb: latestActual.tsb,
      status: getFormStatus(latestActual.tsb)
    },
    series: visibleSeries
  };
}

function getFormStatus(tsb) {
  if (tsb >= 15) {
    return { label: '完全恢復 / 巔峰比賽態', color: '#10b981', advice: '體態非常輕盈，適合參加比賽或測驗！若非賽前週，可準備恢復正常訓練量。' };
  }
  if (tsb >= 3) {
    return { label: '精神飽滿 (Fresh)', color: '#14b8a6', advice: '體能與疲勞平衡良好，雙腳狀態佳，適合安排高強度質量課或測驗。' };
  }
  if (tsb >= -10) {
    return { label: '正常訓練區間 (Optimal)', color: '#38bdf8', advice: '處於穩定的有氧與質量訓練累積期，體能正持續緩步上升。' };
  }
  if (tsb >= -22) {
    return { label: '疲勞累積中 (Tired)', color: '#f59e0b', advice: '近期訓練負荷較高，建議搭配輕鬆跑與充足睡眠幫助恢復。' };
  }
  return { label: '過度疲勞警戒 (Overreaching)', color: '#ef4444', advice: '疲勞度顯著偏高，受傷風險增加，建議安排 1–2 天完全休息或極輕鬆恢復跑！' };
}
