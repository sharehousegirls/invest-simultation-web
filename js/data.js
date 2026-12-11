// 데이터 로더: data/market.json(실제 데이터)이 있으면 쓰고, 없으면 가상 샘플을 생성한다.
// 모든 시계열은 월말 기준 배열이며 인덱스 t는 D.dates[t]와 대응한다.

export const ETF_NAMES = {
  SPY: '미국 대형주', QQQ: '나스닥100', EFA: '선진국 주식', EEM: '신흥국 주식', VNQ: '미국 리츠',
  TLT: '미국 장기채', IEF: '미국 중기채', SHY: '단기채(현금)', GLD: '금', DBC: '원자재',
};

export const D = {
  source: 'sample', updated: null, dates: [], N: 0,
  P: {}, R: {}, ETF: [], SK: [], NAME: {}, PER: {}, PBR: {}, CAP: {}, ROE: {}, BPS: {}, EPS: {}, DEBT: {},
};

const num = v => (v == null || !isFinite(v) ? NaN : +v);

function finish() {
  D.N = D.dates.length;
  for (const k in D.P) {
    const p = D.P[k], r = new Array(D.N).fill(NaN);
    for (let t = 1; t < D.N; t++) if (p[t] > 0 && p[t - 1] > 0) r[t] = p[t] / p[t - 1] - 1;
    D.R[k] = r;
  }
  for (const k of D.ETF) D.NAME[k] = D.NAME[k] || ETF_NAMES[k] || k;
}

function useReal(j) {
  D.source = 'real';
  D.updated = j.updated || null;
  D.meta = j.meta || {};
  D.dates = j.dates.map(s => [+s.slice(0, 4), +s.slice(5, 7)]);
  D.ETF = Object.keys(j.assets).filter(k => ETF_NAMES[k]);
  for (const k of D.ETF) D.P[k] = j.assets[k].map(num);
  for (const [k, s] of Object.entries(j.stocks || {})) {
    D.SK.push(k);
    D.NAME[k] = s.n || k;
    D.P[k] = s.px.map(num);
    D.PER[k] = (s.per || []).map(num);
    D.PBR[k] = (s.pbr || []).map(num);
    D.CAP[k] = (s.cap || []).map(num);
    D.ROE[k] = (s.roe || []).map(num);
    D.BPS[k] = (s.bps || []).map(num);
    D.EPS[k] = (s.eps || []).map(num);
    D.DEBT[k] = (s.debt || []).map(num);
  }
  finish();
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
    R[k] = new Array(N).fill(0); D.PER[k] = []; D.PBR[k] = []; D.CAP[k] = []; D.ROE[k] = []; D.BPS[k] = []; D.EPS[k] = []; D.DEBT[k] = [];
    const q = gs(), lev = 40 + 60 * rnd(); // 수익성(ROE) 성향, 부채비율 성향
    for (let t = 0; t < N; t++) {
      if (t > 0) R[k][t] = Math.max(-.6, b * mk[t] + .004 * v - .0022 * sz + .065 * gs());
      v = .97 * v + .24 * gs();
      D.PER[k][t] = Math.exp(2.7 - .35 * v + .15 * gs()); D.PBR[k][t] = Math.exp(.5 - .35 * v + .15 * gs());
      D.ROE[k][t] = 100 * D.PBR[k][t] / D.PER[k][t] + 2 * q; D.DEBT[k][t] = Math.max(5, lev * (1 + .1 * gs()));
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

export async function loadData() {
  try {
    const r = await fetch('data/market.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('no data');
    const j = await r.json();
    if (!j.dates?.length || !j.assets) throw new Error('bad data');
    useReal(j);
  } catch (e) {
    useSample();
  }
  return D;
}

// 테스트용: 외부에서 JSON 객체를 직접 넣을 때
export function loadFromObject(j) { if (j) useReal(j); else useSample(); return D; }
