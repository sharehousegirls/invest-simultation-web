// 종목 점수: 매달, 비교 대상 종목들 안에서의 백분위(0~100점, 높을수록 좋음)
// 가치·성장·수익성·안정성·모멘텀·배당 6가지 + 가중 평균 종합점수
import { D } from './data.js';
import { vol } from './engine.js';

export const FACTORS = [
  { k: 'value', l: '가치', d: 'PER·PBR·PSR·PEG·그레이엄 비율이 낮고 이익수익률·배당수익률이 높을수록 높은 점수' },
  { k: 'growth', l: '성장', d: '주당순이익(EPS)·주당순자산(BPS)의 1년 증가율' },
  { k: 'quality', l: '수익성', d: 'ROE·자본수익률·GP/A·F-스코어' },
  { k: 'safety', l: '안정성', d: '부채비율·주가 변동성이 낮고 Z-스코어가 높을수록 높은 점수' },
  { k: 'momentum', l: '모멘텀', d: '3·6·12개월(최근 1개월 제외) 상승률과 미너비니 추세 조건' },
  { k: 'dividend', l: '배당', d: '배당수익률과 주주수익률(배당+자사주 매입)' },
];
export const SCORE_FIELDS = ['per', 'pbr', 'roe', 'eps', 'bps', 'debt', 'dy', 'cap', 'psr', 'ey', 'roc', 'gpa', 'fs', 'z', 'bby',
  'ncav', 'acc', 'roe5', 'pos5', 'cr', 'pcr', 'dgy'];

const v = (src, k, t) => { const x = src[k]?.[t]; return Number.isFinite(x) ? x : NaN; };
const pos = x => (x > 0 ? x : NaN);
const growth = (src, k, t) => { const a = v(src, k, t), b = v(src, k, t - 12); return t >= 12 && b > 0 && Number.isFinite(a) ? a / b - 1 : NaN; };
// ---- 유명 투자자 지표(브라우저에서 계산)
// PEG(피터 린치) = PER ÷ EPS 1년 성장률(%). 이익이 늘어난 흑자 기업만.
// 바닥에서 반등한 일회성 급증(100% 초과)은 성장률로 보기 어려워 제외
export const peg = (k, t) => { const p = pos(v(D.PER, k, t)), g = growth(D.EPS, k, t); return Number.isFinite(p) && g > 0 && g <= 1 ? p / (g * 100) : NaN; };
// 그레이엄 넘버 대비 주가 = √(PER × PBR ÷ 22.5). 1 미만이면 그레이엄 기준 적정가보다 쌈
export const graham = (k, t) => { const a = pos(v(D.PER, k, t)), b = pos(v(D.PBR, k, t)); return Number.isFinite(a) && Number.isFinite(b) ? Math.sqrt(a * b / 22.5) : NaN; };
// PEGY(피터 린치) = PER ÷ (EPS 성장률% + 배당수익률%). 배당주까지 공평하게 보는 PEG
export const pegy = (k, t) => { const p = pos(v(D.PER, k, t)), g = growth(D.EPS, k, t), y = v(D.DY, k, t) || 0; const d = (Number.isFinite(g) && g <= 1 ? g * 100 : NaN) + y; return Number.isFinite(p) && d > 0 ? p / d : NaN; };
// 인수자 배수(토비아스 칼라일) = 기업가치 ÷ 영업이익 = 100 ÷ 이익수익률(%)
export const acqMult = (k, t) => { const e = v(D.EY, k, t); return e > 0 ? 100 / e : NaN; };
// 52주 신고가 근접도(조지·황) = 주가 ÷ 최근 12개월 최고가
export const high52 = (k, t) => { const P = D.P[k]; if (t < 11 || !(P[t] > 0)) return NaN; let hi = 0; for (let i = t - 11; i <= t; i++) { if (!(P[i] > 0)) return NaN; hi = Math.max(hi, P[i]); } return P[t] / hi; };
// 그레이엄 방어적 투자자 7가지 조건(근사): 만족 개수
export function grahamDef(k, t) {
  const per = v(D.PER, k, t), pbr = v(D.PBR, k, t), eps = v(D.EPS, k, t), e3 = v(D.EPS, k, t - 36);
  const checks = [
    [v(D.CAP, k, t), x => capRank(t)[k] <= .3],                        // 규모: 시가총액 상위 30%
    [v(D.CR, k, t), x => x >= 2],                                       // 재무 상태: 유동비율 2 이상
    [v(D.POS5, k, t), x => x >= 5],                                     // 이익 안정성: 5년 연속 흑자
    [v(D.DY, k, t), x => x > 0],                                        // 배당 기록: 배당 지급 중
    [e3 > 0 && Number.isFinite(eps) ? eps / e3 : NaN, x => x >= 1.33 ** (3 / 10)], // 이익 성장: 3년 전 대비 증가(10년 33%를 3년으로 환산)
    [per, x => x > 0 && x <= 15],                                       // 적당한 PER
    [per > 0 && pbr > 0 ? per * pbr : NaN, x => x <= 22.5],             // PER × PBR ≤ 22.5
  ].filter(([x]) => Number.isFinite(x));
  return checks.length >= 5 ? Math.round(checks.filter(([x, f]) => f(x)).length / checks.length * 7) : NaN;
}
// 버핏식 체크리스트(근사): 꾸준한 고ROE, 낮은 부채, 이익 성장, 합리적 가격 → 0~4
export function buffett(k, t) {
  const per = v(D.PER, k, t), e5 = v(D.EPS, k, t - 60), eps = v(D.EPS, k, t);
  const checks = [[v(D.ROE5, k, t), x => x >= 4], [v(D.DEBT, k, t), x => x <= 100], [e5 > 0 && Number.isFinite(eps) ? eps / e5 : NaN, x => x > 1], [per, x => x > 0 && x <= 25]]
    .filter(([x]) => Number.isFinite(x));
  return checks.length >= 3 ? Math.round(checks.filter(([x, f]) => f(x)).length / checks.length * 4) : NaN;
}
const capRankCache = new Map();
function capRank(t) {
  const key = `${D.VER}|${t}`; if (capRankCache.has(key)) return capRankCache.get(key);
  const a = D.SK.map(k => [k, v(D.CAP, k, t)]).filter(x => Number.isFinite(x[1])).sort((x, y) => y[1] - x[1]);
  const r = {}; a.forEach(([k], i) => (r[k] = i / Math.max(1, a.length - 1)));
  if (capRankCache.size > 400) capRankCache.clear(); capRankCache.set(key, r); return r;
}
// 미너비니 트렌드 템플릿(월봉 근사): 6개 가격 조건 중 만족 개수
export function trend(k, t) {
  const P = D.P[k]; if (t < 12 || !(P[t] > 0)) return NaN;
  const sma = n => { let s = 0; for (let i = t - n + 1; i <= t; i++) { if (!(P[i] > 0)) return NaN; s += P[i]; } return s / n; };
  const sma7 = sma(7), sma10 = sma(10); let hi = 0, lo = Infinity;
  for (let i = t - 11; i <= t; i++) { if (!(P[i] > 0)) return NaN; hi = Math.max(hi, P[i]); lo = Math.min(lo, P[i]); }
  let s10p = 0; for (let i = t - 10; i <= t - 1; i++) s10p += P[i]; s10p /= 10;
  return [P[t] > sma7, P[t] > sma10, sma7 > sma10, sma10 > s10p, P[t] >= lo * 1.3, P[t] >= hi * .75].filter(Boolean).length;
}
const ret = (k, t, a, b) => (t >= a && D.P[k][t - b] > 0 && D.P[k][t - a] > 0 ? D.P[k][t - b] / D.P[k][t - a] - 1 : NaN);

// 원지표: 높을수록 좋은 방향으로 맞춘다
const RAW = {
  ep: (k, t) => 1 / pos(v(D.PER, k, t)), bp: (k, t) => 1 / pos(v(D.PBR, k, t)), dy: (k, t) => v(D.DY, k, t),
  epsg: (k, t) => growth(D.EPS, k, t), bpsg: (k, t) => growth(D.BPS, k, t),
  roe: (k, t) => v(D.ROE, k, t),
  lowdebt: (k, t) => -v(D.DEBT, k, t), lowvol: (k, t) => -vol(k, t, 12),
  m3: (k, t) => ret(k, t, 4, 1), m6: (k, t) => ret(k, t, 7, 1), m12: (k, t) => ret(k, t, 12, 1),
  // 유명 투자자 지표
  sp: (k, t) => 1 / pos(v(D.PSR, k, t)), eyy: (k, t) => v(D.EY, k, t), grah: (k, t) => -graham(k, t), lpeg: (k, t) => -peg(k, t),
  roc: (k, t) => v(D.ROC, k, t), gpa: (k, t) => v(D.GPA, k, t), fs: (k, t) => v(D.FS, k, t),
  zz: (k, t) => Math.min(v(D.Z, k, t), 10), trend: (k, t) => trend(k, t),
  shy: (k, t) => (Number.isFinite(v(D.DY, k, t)) || Number.isFinite(v(D.BBY, k, t)) ? (v(D.DY, k, t) || 0) + (v(D.BBY, k, t) || 0) : NaN),
  r12: (k, t) => ret(k, t, 12, 0),
  lpegy: (k, t) => -pegy(k, t), lncav: (k, t) => -v(D.NCAV, k, t), lpcr: (k, t) => 1 / pos(v(D.PCR, k, t)),
  roe5: (k, t) => v(D.ROE5, k, t), lacc: (k, t) => -v(D.ACC, k, t), cr: (k, t) => Math.min(v(D.CR, k, t), 5), pos5: (k, t) => v(D.POS5, k, t),
  h52: (k, t) => high52(k, t), dgy: (k, t) => v(D.DGY, k, t),
};
const PARTS = {
  value: ['ep', 'bp', 'dy', 'sp', 'eyy', 'grah', 'lpeg', 'lpegy', 'lpcr'], // PER·PBR·배당·PSR(피셔)·이익수익률(그린블랫·칼라일)·그레이엄·PEG·PEGY(린치)·PCR
  growth: ['epsg', 'bpsg'],
  quality: ['roe', 'roc', 'gpa', 'fs', 'roe5', 'lacc'],      // ROE·자본수익률·GP/A(노비마크스)·F-스코어(피오트로스키)·꾸준한 ROE(버핏)·발생액(슬론)
  safety: ['lowdebt', 'lowvol', 'zz', 'cr', 'pos5'],         // 부채·변동성·Z-스코어(알트만)·유동비율·이익 안정성(그레이엄)
  momentum: ['m3', 'm6', 'm12', 'trend', 'h52'],             // 기간 수익률·트렌드 템플릿(미너비니)·52주 신고가 근접(조지·황)
  dividend: ['dy', 'shy', 'dgy'],                            // 배당·주주수익률(메브 페이버)·배당 연속 증가(배당 귀족)
};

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
    s.rs = Number.isFinite(part.r12[k]) ? Math.max(1, Math.min(99, Math.round(part.r12[k]))) : NaN; // RS 레이팅(오닐) 1~99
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
