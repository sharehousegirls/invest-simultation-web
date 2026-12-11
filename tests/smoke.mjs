// 모든 전략이 샘플 데이터와 결측이 있는 실제형 데이터에서 에러 없이 돌아가는지 확인한다.
// 실행: node tests/smoke.mjs
import { D, loadFromObject } from '../js/data.js';
import { run, stats } from '../js/engine.js';
import { STRATEGIES, customStrategy } from '../js/strategies.js';

function reset() { for (const k of Object.keys(D)) delete D[k]; Object.assign(D, { P: {}, R: {}, ETF: [], SK: [], NAME: {}, PER: {}, PBR: {}, CAP: {}, ROE: {}, BPS: {}, EPS: {}, DEBT: {}, dates: [] }); }

function check(label) {
  const s = 12, e = D.N - 1;
  const all = [];
  for (const [cat, list] of Object.entries(STRATEGIES)) for (const st of list) {
    const p = {}; st.ps.forEach(q => (p[q.k] = q.v));
    if (st.id === 'screen') { p.perMax = 25; p.pbrMax = ''; p.roeMin = 10; p.debtMax = 150; }
    const { eq, last } = run(st.fn(p), s, e, +(p.reb || 1), .001);
    const r = stats(eq, s);
    if (!eq.every(Number.isFinite) || !Number.isFinite(r.cagr)) throw new Error(`${label} ${st.id}: NaN`);
    all.push(`${cat}/${st.id} CAGR ${(r.cagr * 100).toFixed(1)}% MDD ${(r.mdd * 100).toFixed(1)}% 보유 ${Object.keys(last).length}`);
  }
  const u = { a: 'SPY', alt: 'SHY', logic: 'and', c: [{ on: true, n: 10 }, { on: true, x: 0 }, { on: true, x: 70 }, { on: true, x: 20 }] };
  const r = stats(run(customStrategy(u), s, e, 1, .001).eq, s);
  if (!Number.isFinite(r.cagr)) throw new Error('custom NaN');
  console.log(`[${label}] ${D.source}, ${D.N}개월, 종목 ${D.SK.length}\n  ` + all.join('\n  '));
}

reset(); loadFromObject(null); check('sample');

// 실제 데이터 형태(일부 종목은 중간 상장, 재무값 일부 결측)
reset();
const months = []; for (let y = 2006; y <= 2025; y++) for (let m = 1; m <= 12; m++) if (y > 2006 || m === 12) months.push(`${y}-${String(m).padStart(2, '0')}`);
const walk = (start, drift) => { let v = 100; return months.map((_, i) => (i < start ? null : +(v *= 1 + drift + Math.sin(i * 1.7 + drift * 900) * .04).toFixed(4))); };
const assets = {}; ['SPY', 'QQQ', 'EFA', 'EEM', 'VNQ', 'TLT', 'IEF', 'SHY', 'GLD', 'DBC'].forEach((k, i) => (assets[k] = walk(0, .002 + i * .0005)));
const stocks = {};
for (let i = 0; i < 30; i++) {
  const px = walk(i % 3 === 0 ? 60 : 0, .001 * (i % 7));
  stocks['T' + i] = { n: 'Test ' + i, px, per: px.map((v, j) => (v == null || j < 14 ? null : 5 + (i * 7 + j) % 30 - (i % 5 === 0 ? 40 : 0))), pbr: px.map(v => (v == null ? null : 1 + i / 10)), cap: px.map(v => (v == null ? null : v * (i + 1))), roe: px.map((v, j) => (v == null || j < 14 ? null : (i * 3 + j) % 35 - 5)), debt: px.map(v => (v == null ? null : 50 + i * 5)), bps: px.map(v => (v == null ? null : v / (1 + i / 10))), eps: px.map(v => (v == null ? null : v / 20)) };
}
const F = ['per', 'pbr', 'roe', 'bps', 'eps', 'debt', 'cap'];
loadFromObject({
  meta: { updated: '2026-12-02', dates: months, assets, stocks: Object.fromEntries(Object.entries(stocks).map(([k, x]) => [k, { n: x.n, s: '' }])) },
  px: Object.fromEntries(Object.entries(stocks).map(([k, x]) => [k, x.px])),
  fields: Object.fromEntries(F.map(f => [f, Object.fromEntries(Object.entries(stocks).map(([k, x]) => [k, x[f]]))])),
});
check('real-shaped');
console.log('smoke ok');
