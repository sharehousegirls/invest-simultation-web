// 데이터 로더: data/market.json(실제 데이터)이 있으면 쓰고, 없으면 가상 샘플을 생성한다.
// 모든 시계열은 월말 기준 배열이며 인덱스 t는 D.dates[t]와 대응한다.

export const ETF_NAMES = {
  SPY: '미국 대형주', QQQ: '나스닥100', EFA: '선진국 주식', EEM: '신흥국 주식', VNQ: '미국 리츠',
  TLT: '미국 장기채', IEF: '미국 중기채', SHY: '단기채(현금)', GLD: '금', DBC: '원자재',
};

export const D = {};
// 시장별 설정: 기본 비교 자산, 현금 자산, 통화 단위, 대상 설명, 재무 시작 시점
const MARKETS = {
  us: { MINCAP: 0.3, DEF: 'SPY', CASH: 'SHY', CUR: '달러', CAPU: '십억달러', UNIV: '미국 상장 종목', FUND_FROM: '2010년 무렵' },
  kr: { MINCAP: 50, DEF: 'KODEX200', CASH: 'CASH', CUR: '원', CAPU: '십억원', UNIV: '코스피·코스닥 종목', FUND_FROM: '2016년 4월' },
};
let VER = 0;
function reset(market) {
  for (const k of Object.keys(D)) delete D[k];
  D.VER = ++VER; // 데이터가 바뀌었음을 점수 캐시 등에 알림
  Object.assign(D, { market, source: 'sample', updated: null, dates: [], N: 0, P: {}, R: {}, ETF: [], SK: [], NAME: {}, SECTOR: {}, IDX: {},
    PER: {}, PBR: {}, CAP: {}, ROE: {}, BPS: {}, EPS: {}, DEBT: {}, DY: {}, PSR: {}, EY: {}, ROC: {}, GPA: {}, FS: {}, Z: {}, BBY: {}, NCAV: {}, ACC: {}, ROE5: {}, POS5: {}, CR: {}, PCR: {}, DGY: {} }, MARKETS[market] || MARKETS.us);
  loaded.clear();
}

const num = v => (v == null || !isFinite(v) ? NaN : +v);

function finish() {
  D.N = D.dates.length;
  for (const k in D.P) {
    const p = D.P[k], r = new Array(D.N).fill(NaN);
    for (let t = 1; t < D.N; t++) if (p[t] > 0 && p[t - 1] > 0) r[t] = p[t] / p[t - 1] - 1;
    // 한 달 +300% 초과·-95% 미만은 티커 재사용·분할 처리 오류 같은 시세 오류로 보고 수익률에서 뺀다
    let bad = false;
    for (let t = 1; t < D.N; t++) if (r[t] > 3 || r[t] < -.95) { r[t] = 0; bad = true; D.BADPX = (D.BADPX || 0) + 1; }
    // 오류가 있던 종목은 가격도 수익률로 다시 이어 붙여 신호(모멘텀·이동평균)에도 오류가 섞이지 않게 함
    if (bad) { for (let t = 1; t < D.N; t++) if (p[t] > 0 && p[t - 1] > 0) p[t] = p[t - 1] * (1 + r[t]); }
    D.R[k] = r;
  }
  for (const k of D.ETF) D.NAME[k] = D.NAME[k] || ETF_NAMES[k] || k;
}

const FKEY = { per: 'PER', pbr: 'PBR', cap: 'CAP', roe: 'ROE', bps: 'BPS', eps: 'EPS', debt: 'DEBT', dy: 'DY',
  psr: 'PSR', ey: 'EY', roc: 'ROC', gpa: 'GPA', fs: 'FS', z: 'Z', bby: 'BBY',
  ncav: 'NCAV', acc: 'ACC', roe5: 'ROE5', pos5: 'POS5', cr: 'CR', pcr: 'PCR', dgy: 'DGY' };
let BASE = 'data/us/';
const loaded = new Set();
reset('us');

function useReal(meta, px) {
  D.source = 'real';
  D.updated = meta.updated || null;
  D.meta = meta.meta || {};
  D.dates = meta.dates.map(s => [+s.slice(0, 4), +s.slice(5, 7)]);
  const an = meta.anames || {};
  D.ETF = Object.keys(meta.assets).filter(k => an[k] || ETF_NAMES[k]);
  for (const k of D.ETF) { D.P[k] = meta.assets[k].map(num); D.NAME[k] = an[k] || ETF_NAMES[k]; }
  for (const [k, s] of Object.entries(meta.stocks || {})) {
    if (!px[k]) continue;
    D.SK.push(k);
    // SEC 목록의 대문자 회사명은 읽기 쉽게 단어 첫 글자만 대문자로
    D.NAME[k] = s.n && /[A-Z]{3}/.test(s.n) && s.n === s.n.toUpperCase() ? s.n.toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/\b(Inc|Corp|Co|Ltd|Llc|Plc)\b/g, w => w) : (s.n || k);
    D.SECTOR[k] = s.s || ''; D.IDX[k] = s.u ?? 1;
    D.P[k] = px[k].map(num);
  }
  for (const f in FKEY) for (const k of D.SK) D[FKEY[f]][k] = [];
  finish();
}

// 재무 필드를 필요할 때만 받는다. fields: ['per','roe',...]
export async function ensureFields(fields) {
  if (D.source !== 'real') return;
  const need = fields.filter(f => FKEY[f] && !loaded.has(f));
  await Promise.all(need.map(async f => {
    try {
      const r = await fetch(BASE + f + '.json', { cache: 'no-cache' });
      if (!r.ok) throw new Error(f);
      const j = await r.json();
      for (const k of D.SK) D[FKEY[f]][k] = j[k] ? j[k].map(num) : [];
      loaded.add(f); D.VER = ++VER;
    } catch (e) { /* 필드 없음: 빈 값 유지 */ }
  }));
}

// ---------- 가상 샘플 (실제 데이터가 아직 없을 때) ----------
function useSample() {
  D.source = 'sample';
  let seed = 20261211;
  const rnd = () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const gs = () => { let u = 0; while (!u) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
  const Y0 = 2003, Y1 = 2025, N = (Y1 - Y0 + 1) * 12;
  for (let t = 0; t < N; t++) D.dates.push([Y0 + Math.floor(t / 12), t % 12 + 1]);
  const shock = (y, m) => y === 2008 && m >= 9 ? -.06 : y === 2009 && m <= 2 ? -.06 : y === 2009 && m <= 8 ? .045 : y === 2011 && m === 8 ? -.06 : y === 2018 && m === 12 ? -.08 : y === 2020 && m === 3 ? -.12 : y === 2020 && m >= 4 && m <= 6 ? .06 : y === 2022 ? -.015 : 0;
  D.ETF = Object.keys(ETF_NAMES);
  const R = {}; for (const k of D.ETF) R[k] = new Array(N).fill(0);
  const mk = new Array(N).fill(0);
  for (let t = 1; t < N; t++) {
    const [y, m] = D.dates[t], s = shock(y, m), q = y === 2022, c = y === 2008 && m >= 9, x = .0075 + s + .038 * gs();
    mk[t] = x;
    R.SPY[t] = x; R.QQQ[t] = 1.2 * x + .002 + .022 * gs(); R.EFA[t] = .9 * x - .0015 + .02 * gs(); R.EEM[t] = 1.15 * x - .0005 + .035 * gs(); R.VNQ[t] = 1.1 * x + .0005 + .04 * gs();
    R.TLT[t] = -.3 * x + .004 + (q ? -.03 : 0) + (c ? .02 : 0) + .032 * gs(); R.IEF[t] = -.1 * x + .003 + (q ? -.012 : 0) + .014 * gs(); R.SHY[t] = (q ? .001 : .0015) + .003 * gs();
    R.GLD[t] = .05 * x + .006 + (c ? .01 : 0) + .045 * gs(); R.DBC[t] = .55 * x + (c ? -.04 : 0) + .05 * gs();
  }
  for (let i = 1; i <= 40; i++) {
    const k = 'S' + String(i).padStart(2, '0'); D.SK.push(k); D.NAME[k] = '가상 종목 ' + k;
    const b = .7 + .7 * rnd(), sz = gs(); let v = gs();
    R[k] = new Array(N).fill(0); D.PER[k] = []; D.PBR[k] = []; D.CAP[k] = []; D.ROE[k] = []; D.BPS[k] = []; D.EPS[k] = []; D.DEBT[k] = []; D.DY[k] = [];
    const dy0 = Math.max(0, 1.5 + 1.2 * gs());
    const q = gs(), lev = 40 + 60 * rnd(); // 수익성(ROE) 성향, 부채비율 성향
    for (let t = 0; t < N; t++) {
      if (t > 0) R[k][t] = Math.max(-.6, b * mk[t] + .004 * v - .0022 * sz + .065 * gs());
      v = .97 * v + .24 * gs();
      D.PER[k][t] = Math.exp(2.7 - .35 * v + .15 * gs()); D.PBR[k][t] = Math.exp(.5 - .35 * v + .15 * gs());
      D.ROE[k][t] = 100 * D.PBR[k][t] / D.PER[k][t] + 2 * q; D.DY[k][t] = Math.max(0, dy0 + .3 * v);
      for (const f of ['PSR', 'EY', 'ROC', 'GPA', 'FS', 'Z', 'BBY', 'NCAV', 'ACC', 'ROE5', 'POS5', 'CR', 'PCR', 'DGY']) D[f][k] ||= [];
      D.NCAV[k][t] = Math.exp(1 - .4 * v + .3 * gs()); D.ACC[k][t] = -2 * q + gs(); D.ROE5[k][t] = Math.max(0, Math.min(5, Math.round(2 + 1.5 * q)));
      D.POS5[k][t] = Math.max(2, Math.min(5, Math.round(4 + q))); D.CR[k][t] = Math.max(.5, 1.6 + .4 * q); D.PCR[k][t] = D.PER[k][t] * .8; D.DGY[k][t] = Math.max(0, Math.round(3 + 4 * q));
      D.PSR[k][t] = Math.exp(.3 - .3 * v + .2 * gs()); D.EY[k][t] = 100 / D.PER[k][t] * 1.3; D.ROC[k][t] = D.ROE[k][t] * 1.2;
      D.GPA[k][t] = 25 + 8 * q; D.FS[k][t] = Math.max(0, Math.min(9, Math.round(5 + 1.5 * q + gs()))); D.Z[k][t] = 2.5 + q - lev / 100; D.BBY[k][t] = Math.max(0, 1 + gs()); D.DEBT[k][t] = Math.max(5, lev * (1 + .1 * gs()));
    }
    D.P[k] = [100]; for (let t = 1; t < N; t++) D.P[k][t] = D.P[k][t - 1] * (1 + R[k][t]);
    for (let t = 0; t < N; t++) {
      D.CAP[k][t] = D.P[k][t] * Math.exp(1.2 * sz + .1 * gs());
      D.EPS[k][t] = D.P[k][t] / D.PER[k][t]; D.BPS[k][t] = D.P[k][t] / D.PBR[k][t];
    }
  }
  for (const k of D.ETF) { D.P[k] = [100]; for (let t = 1; t < N; t++) D.P[k][t] = D.P[k][t - 1] * (1 + R[k][t]); }
  finish();
}

// 시장 데이터를 불러온다. 미국은 실패하면 샘플로, 한국은 실패하면 false를 돌려준다.
export async function loadData(market = 'us') {
  reset(market);
  BASE = `data/${market}/`;
  try {
    const get = async n => { const r = await fetch(BASE + n, { cache: 'no-cache' }); if (!r.ok) throw new Error(n); return r.json(); };
    const [meta, px] = await Promise.all([get('meta.json'), get('px.json')]);
    if (!meta.dates?.length || !meta.assets) throw new Error('bad data');
    useReal(meta, px);
  } catch (e) {
    if (market !== 'us') return false;
    reset('us'); useSample();
  }
  return true;
}

// 테스트용: 분할 파일 내용을 객체로 직접 넣는다. fields: {per: {...}, ...}
export function loadFromObject(j, market = 'us') {
  reset(market);
  if (!j) { useSample(); return D; }
  useReal(j.meta, j.px);
  for (const [f, obj] of Object.entries(j.fields || {})) { for (const k of D.SK) D[FKEY[f]][k] = obj[k] ? obj[k].map(num) : []; loaded.add(f); }
  return D;
}
