// 종목 점수: 매달, 비교 대상 종목들 안에서의 백분위(0~100점, 높을수록 좋음)
// 가치·성장·수익성·안정성·모멘텀·배당 6가지 + 가중 평균 종합점수
import { D } from './data.js';
import { vol } from './engine.js';

export const FACTORS = [
  { k: 'value', l: '가치', d: 'PER·PBR이 낮고 배당수익률이 높을수록 높은 점수' },
  { k: 'growth', l: '성장', d: '주당순이익(EPS)·주당순자산(BPS)의 1년 증가율' },
  { k: 'quality', l: '수익성', d: '자기자본이익률(ROE)' },
  { k: 'safety', l: '안정성', d: '부채비율과 주가 변동성이 낮을수록 높은 점수' },
  { k: 'momentum', l: '모멘텀', d: '3·6·12개월(최근 1개월 제외) 주가 상승률' },
  { k: 'dividend', l: '배당', d: '최근 12개월 배당수익률' },
];
export const SCORE_FIELDS = ['per', 'pbr', 'roe', 'eps', 'bps', 'debt', 'dy', 'cap'];

const v = (src, k, t) => { const x = src[k]?.[t]; return Number.isFinite(x) ? x : NaN; };
const pos = x => (x > 0 ? x : NaN);
const growth = (src, k, t) => { const a = v(src, k, t), b = v(src, k, t - 12); return t >= 12 && b > 0 && Number.isFinite(a) ? a / b - 1 : NaN; };
const ret = (k, t, a, b) => (t >= a && D.P[k][t - b] > 0 && D.P[k][t - a] > 0 ? D.P[k][t - b] / D.P[k][t - a] - 1 : NaN);

// 원지표: 높을수록 좋은 방향으로 맞춘다
const RAW = {
  ep: (k, t) => 1 / pos(v(D.PER, k, t)), bp: (k, t) => 1 / pos(v(D.PBR, k, t)), dy: (k, t) => v(D.DY, k, t),
  epsg: (k, t) => growth(D.EPS, k, t), bpsg: (k, t) => growth(D.BPS, k, t),
  roe: (k, t) => v(D.ROE, k, t),
  lowdebt: (k, t) => -v(D.DEBT, k, t), lowvol: (k, t) => -vol(k, t, 12),
  m3: (k, t) => ret(k, t, 4, 1), m6: (k, t) => ret(k, t, 7, 1), m12: (k, t) => ret(k, t, 12, 1),
};
const PARTS = { value: ['ep', 'bp', 'dy'], growth: ['epsg', 'bpsg'], quality: ['roe'], safety: ['lowdebt', 'lowvol'], momentum: ['m3', 'm6', 'm12'], dividend: ['dy'] };

// 백분위: 같은 그룹(업종 비교 시) 안에서 순위 → 0~100
function pctRank(keys, f, groupOf) {
  const groups = {};
  for (const k of keys) { const x = f(k); if (Number.isFinite(x)) (groups[groupOf(k)] ||= []).push([k, x]); }
  const out = {};
  for (const arr of Object.values(groups)) {
    arr.sort((a, b) => a[1] - b[1]);
    const n = arr.length;
    if (n < 3) continue; // 비교 대상이 너무 적으면 점수 없음
    arr.forEach(([k], i) => (out[k] = (i / (n - 1)) * 100));
  }
  return out;
}

const cache = new Map();
// t 시점 모든 종목의 팩터 점수 {k: {value, growth, ...}}
export function factorScores(t, bySector = false) {
  const key = `${D.VER}|${t}|${bySector ? 1 : 0}`;
  if (cache.has(key)) return cache.get(key);
  const keys = D.SK.filter(k => D.P[k][t] > 0);
  const groupOf = bySector ? (k => D.SECTOR[k] || '기타') : (() => 'all');
  const part = {};
  for (const r in RAW) part[r] = pctRank(keys, k => RAW[r](k, t), groupOf);
  const out = {};
  for (const k of keys) {
    const s = {};
    for (const [f, ps] of Object.entries(PARTS)) {
      // 가치 점수는 PER·PBR 중 하나는 있어야 함(배당수익률만으로 가치를 판단하지 않음)
      if (f === 'value' && !Number.isFinite(part.ep[k]) && !Number.isFinite(part.bp[k])) { s[f] = NaN; continue; }
      const xs = ps.map(p => part[p][k]).filter(Number.isFinite);
      s[f] = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
    }
    out[k] = s;
  }
  if (cache.size > 600) cache.clear();
  cache.set(key, out);
  return out;
}
export function clearScoreCache() { cache.clear(); }

// 종합점수: 가중치가 있는 팩터의 가중 평균. 가중치 합의 절반 이상 점수가 있어야 계산
export function composite(s, w) {
  let sum = 0, ws = 0, wAll = 0;
  for (const f of FACTORS) {
    const wt = +w[f.k] || 0; if (!wt) continue;
    wAll += wt;
    if (Number.isFinite(s[f.k])) { sum += s[f.k] * wt; ws += wt; }
  }
  return wAll && ws >= wAll / 2 ? sum / ws : NaN;
}

// 시가총액 상위 p% 종목 집합
// p > 0: 상위 p%, p < 0: 하위 |p|%
export function capTop(t, p) {
  if (!(p && Math.abs(p) < 100)) return null;
  const a = D.SK.map(k => [k, v(D.CAP, k, t)]).filter(x => Number.isFinite(x[1])).sort((x, y) => (p > 0 ? y[1] - x[1] : x[1] - y[1]));
  return new Set(a.slice(0, Math.max(1, Math.round(a.length * Math.abs(p) / 100))).map(x => x[0]));
}

// 조건 통과 종목과 종합점수 목록 (점수 높은 순)
// cfg: {w:{value..}, min:{value..}, bySector, capPct}
export function rankAt(t, cfg) {
  const sc = factorScores(t, cfg.bySector), top = capTop(t, +cfg.capPct);
  const rows = [];
  for (const [k, s] of Object.entries(sc)) {
    if (D.ALLOW && !D.ALLOW.has(k)) continue;
    if (top && !top.has(k)) continue;
    let ok = true;
    for (const f of FACTORS) { const m = cfg.min?.[f.k]; if (m !== '' && m != null && Number.isFinite(+m) && !(s[f.k] >= +m)) { ok = false; break; } }
    if (!ok) continue;
    const c = composite(s, cfg.w);
    if (Number.isFinite(c)) rows.push([k, c, s]);
  }
  return rows.sort((a, b) => b[1] - a[1]);
}
