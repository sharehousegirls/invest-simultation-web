import { D, loadData, ensureFields } from './data.js';
import { run, stats } from './engine.js';
import { STRATEGIES as ST, customStrategy, SECTORS } from './strategies.js';
import { FACTORS, SCORE_FIELDS, factorScores, rankAt, composite, peg, graham, trend, pegy, acqMult, high52, grahamDef, buffett, FILTERS } from './scores.js';

// 점수 조합 전략 설정(기본값)
const MULTI0 = { w: { value: 1, growth: 1, quality: 1, safety: 1, momentum: 1, dividend: 0 }, min: {}, bySector: false, capPct: '', n: 10, wt: 'eq', reb: 1 };
// 유명 퀀트 전략을 점수 가중치로 근사한 프리셋
const PRESETS = [
  { l: '마법공식(그린블랫): 싸고 돈 잘 버는 기업', w: { value: 1, quality: 1 }, n: 20, reb: 12 },
  { l: '퀄리티 모멘텀: 우량주 중 오르는 종목', w: { quality: 1, momentum: 1 }, n: 15, reb: 3 },
  { l: '저평가 성장(GARP): 성장하는데 아직 싼 기업', w: { growth: 2, value: 1 }, n: 15, reb: 3 },
  { l: '배당 안정: 배당 많고 덜 흔들리는 종목', w: { dividend: 2, safety: 1 }, n: 20, reb: 12 },
  { l: '소형 가치: 시총 하위 30%의 저평가주', w: { value: 2, momentum: 1 }, n: 20, reb: 3, capPct: -30 },
  { l: '올라운드: 여섯 점수 고르게', w: { value: 1, growth: 1, quality: 1, safety: 1, momentum: 1, dividend: 1 }, n: 20, reb: 3 },
];
const multiCfg = () => { const m = vals.multi || {}; return { ...MULTI0, ...m, w: { ...MULTI0.w, ...(m.w || {}) }, min: { ...(m.min || {}) } }; };

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COL = ['var(--claret)', '#c9822b', '#6c5fb0'];
const fmtW = x => (x >= 1e4 ? (x / 1e4).toFixed(2) + '억원' : Math.round(x).toLocaleString('ko-KR') + '만원');
const pct = (x, d = 1) => (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%';

let cat = 'alloc', cur = { alloc: 'gem', factor: 'vm', tech: 'sma' }, vals = {}, pins = [], logY = true, last = null;
const custom = { a: 'SPY', alt: 'SHY', logic: 'and', c: [{ on: true, n: 10 }, { on: true, x: 0 }, { on: false, x: 70 }, { on: false, x: 20 }] };
try { const s = JSON.parse(localStorage.getItem('qlab') || 'null'); if (s) { cat = s.cat || cat; Object.assign(cur, s.cur || {}); vals = s.vals || {}; Object.assign(custom, s.custom || {}); } } catch (e) { /* 저장소 없음 */ }
const save = () => { try { localStorage.setItem('qlab', JSON.stringify({ cat, cur, vals, custom })); } catch (e) { /* 무시 */ } };

const assetOpts = v => D.ETF.map(k => `<option value="${esc(k)}"${k === v ? ' selected' : ''}>${esc(k)} · ${esc(D.NAME[k])}</option>`).join('');
const idxDec = y => D.dates.findIndex(d => d[0] === y - 1 && d[1] === 12);
const list = c => ST[c].filter(x => !x.market || x.market === D.market);
const strat = () => list(cat).find(x => x.id === cur[cat]) || list(cat)[0];

function setupYears() {
  const ys = [...new Set(D.dates.map(d => d[0]))];
  const starts = ys.filter(y => idxDec(y) >= 12), lastY = ys.at(-1);
  $('y0').innerHTML = starts.map(y => `<option>${y}</option>`).join('');
  $('y1').innerHTML = ys.filter(y => y >= starts[0]).map(y => `<option>${y}</option>`).join('');
  $('y0').value = starts.includes(2008) ? 2008 : starts[0];
  $('y1').value = lastY;
  $('bm').innerHTML = assetOpts(D.DEF);
}

function setupSource() {
  const real = D.source === 'real', [ly, lm] = D.dates.at(-1), kr = D.market === 'kr';
  $('badge').textContent = real ? '실제 데이터' : '샘플 데이터';
  $('badge').className = 'badge' + (real ? ' real' : '');
  document.querySelectorAll('#mkt button').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === D.market));
  document.querySelector('#tabs [data-c=alloc]').hidden = kr;
  $('srcline').textContent = real
    ? `실제 데이터 · 비교 자산 ${D.ETF.length}종, ${D.UNIV} ${D.SK.length}개 · ${ly}년 ${lm}월말까지 · ${D.updated || ''} 갱신`
    : '가상 샘플 데이터 — 실제 데이터가 아직 수집되지 않아, 하락장을 흉내 낸 연습용 시세로 보여주고 있어요.';
  $('srcdetail').textContent = !real ? '샘플 데이터는 ETF 10종과 가상 종목 40개의 2003–2025년 월간 시세를 브라우저에서 생성한 것입니다.'
    : kr ? '시세: Yahoo Finance 수정주가. 재무: 금융감독원 OpenDART 사업보고서 주요계정(연결 우선), 다음 해 4월 1일부터 반영. 종목은 네이버 증권 시가총액 순위 기준 현재 코스피·코스닥 각 상위 100개(보통주)라 생존 편향이 있습니다. 현금은 수익 0%로 계산합니다.'
    : `시세: ${D.meta?.price_source || 'Yahoo Finance'} 배당·분할 반영 수정주가. 재무: ${D.meta?.fundamental_source || 'SEC EDGAR'} 공시값. 종목: ${D.meta?.universe || 'S&P 500'}. 지금 상장된 종목만 있어 과거에 상장폐지된 종목이 빠진 생존 편향이 있습니다.`;
}

function renderCtl() {
  document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.c === cat));
  if (cat === 'custom') {
    $('pick').innerHTML = '<div class="desc">조건을 골라 나만의 규칙을 만듭니다. 조건이 맞는 달에는 대상 자산을, 아니면 대체 자산을 보유합니다.</div>';
    const c = custom.c, ck = (i, on) => `<input type="checkbox" data-ci="${i}" ${on ? 'checked' : ''} aria-label="조건 ${i + 1} 사용">`;
    $('params').innerHTML = `<label class="f">대상 자산<select data-cu="a">${assetOpts(D.P[custom.a] ? custom.a : D.DEF)}</select></label>
     <div class="cond">${ck(0, c[0].on)} 가격 &gt; <input type="number" data-cn="0" data-f="n" value="${+c[0].n}" min="2" max="36" aria-label="이동평균 기간">개월 이동평균</div>
     <div class="cond">${ck(1, c[1].on)} 12개월 수익률 &gt; <input type="number" data-cn="1" data-f="x" value="${+c[1].x}" step="1" aria-label="모멘텀 기준">%</div>
     <div class="cond">${ck(2, c[2].on)} RSI(6개월) &lt; <input type="number" data-cn="2" data-f="x" value="${+c[2].x}" min="5" max="99" aria-label="RSI 기준"></div>
     <div class="cond">${ck(3, c[3].on)} 6개월 변동성 &lt; <input type="number" data-cn="3" data-f="x" value="${+c[3].x}" min="1" max="100" aria-label="변동성 기준">%</div>
     <div class="row2"><label class="f">조건 결합<select data-cu="logic"><option value="and"${custom.logic === 'and' ? ' selected' : ''}>모두 만족(AND)</option><option value="or"${custom.logic === 'or' ? ' selected' : ''}>하나라도(OR)</option></select></label>
     <label class="f">아닐 때 보유<select data-cu="alt">${assetOpts(D.P[custom.alt] ? custom.alt : D.CASH)}</select></label></div>`;
    return;
  }
  const s = strat();
  const noFund = false; // 재무 데이터는 필요할 때 받으므로 받은 뒤 renderWarn()에서 판단
  $('pick').innerHTML = `<label class="f">전략<select id="sel">${list(cat).map(x => `<option value="${x.id}"${x.id === s.id ? ' selected' : ''}>${x.name}</option>`).join('')}</select></label>
    <p class="desc">${s.desc}${cat === 'factor' ? ` <span class="small">대상: ${D.source === 'real' ? `${D.UNIV} ${D.SK.length}개` : '가상 종목 40개'}${D.source === 'real' && (s.needs || []).length ? (s.custom ? ` · 재무 점수(가치·성장·수익성·배당)는 ${D.FUND_FROM}부터 있어, 그 전에는 모멘텀·안정성 점수로만 고릅니다` : ` · 재무 지표는 ${D.FUND_FROM}부터 있어 그 이전 기간은 현금으로 계산됩니다`) : ''}</span>` : ''}</p>
    ${s.pick ? `<ol class="rule" id="rule" aria-label="고르는 방법">${ruleHtml(s)}</ol>` : ''}
    <p class="desc warn" id="fundwarn"${noFund ? '' : ' hidden'}>이 전략에 필요한 재무 데이터가 아직 없어 결과가 현금으로 표시됩니다.</p>`;
  const v = vals[s.id] || {};
  if (s.custom) { $('params').innerHTML = univSel() + multiPanel(); return; }
  const univ = cat === 'factor' ? univSel() : '';
  $('params').innerHTML = univ + s.ps.map(p0 => {
    const p = { ...p0, l: p0.l.replace('십억달러', D.CAPU).replace('(달러)', `(${D.CUR})`) };
    const val = v[p.k] ?? p.v;
    if (p.type === 'asset') return `<label class="f">${p.l}<select data-p="${p.k}">${assetOpts(D.P[val] ? val : D.DEF)}</select></label>`;
    if (p.type === 'sel') return `<label class="f">${p.l}<select data-p="${p.k}">${p.opts.map(o => `<option value="${o[0]}"${+val === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select></label>`;
    const shown = p.opt && (val === '' || val == null) ? '' : +val;
    return `<label class="f">${p.l}<input type="number" data-p="${p.k}" value="${shown}" min="${p.min}" max="${p.max}" step="${p.step || 1}" inputmode="decimal"${p.opt ? ' placeholder="제한 없음"' : ''}></label>`;
  }).join('');
}
function renderWarn() {
  const w = document.getElementById('fundwarn'); if (!w) return;
  const s = strat(); w.hidden = !(cat === 'factor' && (s.needs || []).length && !hasFund(s.id));
}
const UNIV_OPTS = {
  kr: [['all', '코스피+코스닥 전체'], ['KOSPI', '코스피만'], ['KOSDAQ', '코스닥만']],
  us: [['all', '미국 전체(시총 3억 달러 이상)'], ['SP500', 'S&P 500만'], ['NOTSP', 'S&P 500 제외(중소형)']],
};
const univKey = () => { const u = vals['__univ_' + D.market] || 'all'; return UNIV_OPTS[D.market]?.some(o => o[0] === u) ? u : 'all'; };
const univSel = () => D.source !== 'real' ? '' : `<label class="f">대상 종목<select data-univ="1">${UNIV_OPTS[D.market].map(o => `<option value="${o[0]}"${univKey() === o[0] ? ' selected' : ''}>${o[1]}</option>`).join('')}</select></label>`;
function univAllow() {
  const u = univKey();
  if (u === 'all') return [null, ''];
  const f = { KOSPI: k => D.SECTOR[k] === 'KOSPI', KOSDAQ: k => D.SECTOR[k] === 'KOSDAQ', SP500: k => D.IDX[k] === 1, NOTSP: k => D.IDX[k] === 0 }[u];
  return [new Set(D.SK.filter(f)), ' · ' + UNIV_OPTS[D.market].find(o => o[0] === u)[1]];
}
function ruleHtml(s) {
  const p = curParams(s), wt = s.custom && p.wt === 'score' ? '점수가 높을수록 많이' : '똑같은 비중으로';
  return `<li>대상: ${esc(univLabel())}</li>${s.pick(p).map(x => `<li>${esc(x)}</li>`).join('')}<li>상위 ${p.n ?? 10}개를 ${wt}, ${{ 1: '매달', 3: '석 달마다', 6: '여섯 달마다', 12: '1년마다' }[p.reb ?? 1] || '매달'} 다시 고르기</li>`;
}
const univLabel = () => (D.source !== 'real' ? '가상 종목 40개' : UNIV_OPTS[D.market]?.find(o => o[0] === univKey())?.[1] || D.UNIV);
// 지금 화면의 파라미터 값(고르는 방법 설명용)
function curParams(s) {
  if (s.custom) { const c = multiCfg(); return { ...c, n: +c.n, reb: +c.reb }; }
  const p = {}; s.ps.forEach(q => { const v = (vals[s.id] || {})[q.k] ?? q.v; p[q.k] = q.type === 'sel' && !isNaN(+v) ? +v : q.type ? v : +v; }); return p;
}
function multiPanel() {
  const c = multiCfg(), opt = (arr, cur) => arr.map(([v, l]) => `<option value="${v}"${String(cur) === String(v) ? ' selected' : ''}>${l}</option>`).join('');
  return `<label class="f preset">유명 전략 불러오기<select data-preset="1"><option value="">직접 설정</option>${PRESETS.map((p, i) => `<option value="${i}">${p.l}</option>`).join('')}</select></label>
  <table class="mf"><thead><tr><th>점수</th><th>가중치</th><th>최소 점수</th></tr></thead><tbody>${FACTORS.map(f => `<tr title="${f.d}">
      <td>${f.l}<span class="small"> ${f.d}</span></td>
      <td><select data-mw="${f.k}" aria-label="${f.l} 가중치">${opt([0, 1, 2, 3, 4, 5].map(x => [x, x ? '×' + x : '안 씀']), c.w[f.k])}</select></td>
      <td><input type="number" data-mm="${f.k}" min="0" max="100" step="5" value="${c.min[f.k] ?? ''}" placeholder="없음" aria-label="${f.l} 최소 점수" inputmode="numeric"></td></tr>`).join('')}</tbody></table>
    <label class="f">비교 범위<select data-mo="bySector">${opt([['', '전체 종목과 비교'], ['1', D.market === 'kr' ? '같은 시장(코스피·코스닥) 안에서 비교' : '같은 업종 안에서 비교']], c.bySector ? '1' : '')}</select></label>
    <div class="row2"><label class="f">시가총액 범위<select data-mo="capPct">${opt([['', '전체'], [10, '상위 10%'], [20, '상위 20%'], [30, '상위 30%'], [50, '상위 50%'], [-50, '하위 50%'], [-30, '하위 30%']], c.capPct)}</select></label>
    <label class="f">보유 종목 수<select data-mo="n">${opt([3, 5, 7, 10, 15, 20, 30].map(x => [x, x + '개']), c.n)}</select></label></div>
    <div class="row2"><label class="f">비중<select data-mo="wt">${opt([['eq', '똑같이'], ['score', '점수 높을수록 많이']], c.wt)}</select></label>
    <label class="f">리밸런싱<select data-mo="reb">${opt([[1, '매월'], [3, '분기'], [6, '반기'], [12, '매년']], c.reb)}</select></label></div>`;
}
// 전략에 필요한 재무 항목이 실제로 들어 있는지(종목 하나라도 값이 있으면 있음)
const FK = { per: 'PER', pbr: 'PBR', cap: 'CAP', roe: 'ROE', bps: 'BPS', eps: 'EPS', debt: 'DEBT', dy: 'DY', psr: 'PSR', ey: 'EY', roc: 'ROC', gpa: 'GPA', fs: 'FS', z: 'Z', bby: 'BBY', ncav: 'NCAV', acc: 'ACC', roe5: 'ROE5', pos5: 'POS5', cr: 'CR', pcr: 'PCR', dgy: 'DGY' };
const hasFund = () => {
  const s = strat(), need = (s.custom ? ['per'] : s.needs || []).filter(f => FK[f]);
  return need.every(f => D.SK.some(k => (D[FK[f]][k] || []).some(v => isFinite(v))));
};

function build(over = {}) {
  if (cat === 'custom') {
    const u = JSON.parse(JSON.stringify(custom));
    if (!D.P[u.a]) u.a = D.DEF; if (!D.P[u.alt]) u.alt = D.CASH;
    return { name: '직접 조립: ' + u.a, reb: 1, needs: [], wf: () => customStrategy(u) };
  }
  const s = strat(), p = {};
  if (s.custom) {
    const c = { ...multiCfg(), ...over, flt: { ...(vals.flt || {}) } };
    c.n = +c.n; c.reb = +c.reb; c.bySector = !!c.bySector;
    const [allow, ut] = univAllow(), tag = ut + ` · ${c.n}종목`;
    return { name: s.name + tag, reb: c.reb, needs: s.needs, cfg: c,
      wf: () => { const f = s.fn(c); return t => { D.ALLOW = allow; const w = f(t); D.ALLOW = null; return w; }; } };
  }
  s.ps.forEach(q => {
    const v = over[q.k] ?? (vals[s.id] || {})[q.k] ?? q.v;
    if (q.type === 'asset') p[q.k] = D.P[v] ? v : D.DEF;
    else if (q.type === 'sel') p[q.k] = isNaN(+v) ? v : +v;
    else if (q.opt) p[q.k] = v === '' || v == null || isNaN(+v) ? NaN : Math.min(q.max, Math.max(q.min, +v));
    else p[q.k] = Math.min(q.max ?? 1e9, Math.max(q.min ?? -1e9, +v || q.v));
  });
  if (p.f != null && p.s != null && p.f >= p.s) p.s = p.f + 1;
  // 한국 팩터: 대상 시장 제한(코스피/코스닥). 전략마다 자기 범위를 기억해 고정 비교에도 그대로 쓰인다.
  const [allow, tag] = cat === 'factor' ? univAllow() : [null, ''];
  return { name: s.name + (p.a ? ' · ' + p.a : '') + tag, reb: +(p.reb || 1), needs: s.needs || [],
    wf: () => { const f = s.fn(p); return t => { D.ALLOW = allow; const w = f(t); D.ALLOW = null; return w; }; } };
}

let seq = 0;
async function compute() {
  const my = ++seq, me = build();
  if (me.needs.length) { $('srcline').dataset.busy = '1'; await ensureFields(me.needs); if (my !== seq) return; renderWarn(); }
  let a = +$('y0').value, b = +$('y1').value;
  if (b <= a) { b = a + 1; const opts = [...$('y1').options].map(o => +o.value); if (!opts.includes(b)) { b = opts.at(-1); } $('y1').value = b; }
  const s = idxDec(a), e = D.dates.reduce((m, d, i) => (d[0] <= b ? i : m), s + 1);
  const fee = Math.max(0, +$('fee').value || 0) / 100, cap = Math.max(1, +$('cap').value || 1000), bm = $('bm').value;
  const dca = Math.max(0, +$('dca').value || 0), tlog = [];
  const r0 = run(me.wf(), s, e, me.reb, fee, tlog);
  const series = [{ name: me.name, eq: r0.eq, col: 'var(--teal)', w: 3 }];
  pins.forEach((p, i) => series.push({ name: p.name, eq: run(p.wf(), s, e, p.reb, fee).eq, col: COL[i], w: 2, pin: i }));
  series.push({ name: '벤치마크 ' + bm, eq: run(() => ({ [bm]: 1 }), s, e, 1, 0).eq, col: 'var(--gray)', w: 2, dash: 1 });
  // 적립식: 매달 말 수익 반영 후 dca만큼 추가 → 평가액(만원)
  for (const se of series) { const m = [cap]; for (let i = 1; i < se.eq.length; i++) m.push(m[i - 1] * se.eq[i] / se.eq[i - 1] + dca); se.money = m; }
  const invested = Array.from({ length: series[0].eq.length }, (_, i) => cap + dca * i);
  last = { s, e, cap, dca, invested, series };
  draw(); drawDD(); table(); heat(series[0].eq, s); holdings(r0.last, e); trades(tlog);
  robust(me, s, e, fee, bm, series[0].eq, series.at(-1).eq);
  board(me, e, my);
  $('head').textContent = me.name;
  save();
}

function draw() {
  if (!last) return;
  const svg = $('svg'), W = svg.clientWidth, H = svg.clientHeight;
  if (!W) return;
  const { s, series, dca, invested, cap } = last, n = series[0].eq.length - 1, nar = W < 520;
  const val = se => (dca ? se.money : se.eq), lab = v => (dca ? fmtW(v) : pct(v - 1, 0));
  const L = nar ? 54 : 66, Rt = nar ? 10 : 16, T = 14, B = 30, all = series.flatMap(val).concat(dca ? invested : []);
  const lo = Math.min(...all), hi = Math.max(...all), f = v => (logY ? Math.log(v) : v);
  const pad = (f(hi) - f(lo)) * .05 || .05, yl = f(lo) - pad, yh = f(hi) + pad;
  const X = i => L + (W - L - Rt) * i / n, Y = v => T + (H - T - B) * (1 - (f(v) - yl) / (yh - yl));
  let g = '';
  const nice = x => { const p = 10 ** Math.floor(Math.log10(x)), m = x / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; };
  const ticks = dca ? [...new Set(Array.from({ length: 5 }, (_, i) => nice(logY ? Math.exp(yl + (yh - yl) * (i + .5) / 5) : Math.max(1, lo + (hi - lo) * (i + .5) / 5))))].filter(v => v >= lo && v <= hi)
    : logY ? [.25, .5, .75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64].filter(v => v >= lo && v <= hi) : Array.from({ length: 6 }, (_, i) => lo + (hi - lo) * i / 5);
  for (const v of ticks) { const y = Y(v); g += `<line x1="${L}" x2="${W - Rt}" y1="${y}" y2="${y}" stroke="var(--line)"/><text x="${L - 6}" y="${y + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${lab(v)}</text>`; }
  if (!dca && lo <= 1 && hi >= 1) g += `<line x1="${L}" x2="${W - Rt}" y1="${Y(1)}" y2="${Y(1)}" stroke="var(--ink)"/>`;
  if (dca) g += `<path d="${invested.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v).toFixed(1)).join('')}" fill="none" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="2 3"/>`;
  const yrs = n / 12, stp = nar ? (yrs > 12 ? 5 : 3) : (yrs > 12 ? 2 : 1);
  for (let i = 0; i <= n; i++) {
    const [y, m] = D.dates[s + i]; if (m !== 12 || (y + 1) % stp) continue;
    g += `<text x="${X(i)}" y="${H - 8}" text-anchor="middle" font-size="12" fill="var(--mute)">${nar ? "'" + String(y + 1).slice(2) : y + 1}</text>`;
  }
  for (const se of [...series].reverse()) g += `<path d="${val(se).map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v).toFixed(1)).join('')}" fill="none" stroke="${se.col}" stroke-width="${se.w}" ${se.dash ? 'stroke-dasharray="5 4"' : ''} stroke-linejoin="round"/>`;
  g += `<line id="vl" y1="${T}" y2="${H - B}" stroke="var(--ink)" opacity="0"/>`;
  svg.innerHTML = g;
  $('legend').innerHTML = (dca ? '<span><b style="background:var(--ink);height:2px"></b>투자 원금</span>' : '') + series.map(se => `<span><b style="background:${se.col}"></b>${esc(se.name)}${se.pin != null ? ` <button type="button" data-un="${se.pin}" aria-label="고정 해제">✕</button>` : ''}</span>`).join('');
  svg.onpointermove = ev => {
    const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(n, Math.round((ev.clientX - r.left - L) / (W - L - Rt) * n))), [y, m] = D.dates[s + i];
    const vl = $('vl'); vl.setAttribute('x1', X(i)); vl.setAttribute('x2', X(i)); vl.setAttribute('opacity', .4);
    const tip = $('tip'); tip.style.display = 'block';
    tip.innerHTML = `<b>${y}년 ${m}월말</b>${dca ? ` <span class="small">원금 ${fmtW(invested[i])}</span>` : ''}<br>` + series.map(se => `<span style="color:${se.col}">■</span> ${fmtW(dca ? se.money[i] : cap * se.eq[i])} <span class="small">${pct(dca ? se.money[i] / invested[i] - 1 : se.eq[i] - 1, 0)}</span>`).join('<br>');
    tip.style.left = Math.max(4, Math.min(ev.clientX - r.left + 14, W - tip.offsetWidth - 4)) + 'px'; tip.style.top = '12px';
  };
  svg.onpointerleave = () => { $('tip').style.display = 'none'; $('vl')?.setAttribute('opacity', 0); };
}
const ro = new ResizeObserver(draw); ro.observe($('svg'));

function drawDD() {
  if (!last) return;
  const svg = $('ddsvg'), W = svg.clientWidth, H = svg.clientHeight;
  if (!W) return;
  const { series } = last, n = series[0].eq.length - 1, nar = W < 520, L = nar ? 54 : 66, Rt = nar ? 10 : 16, T = 6, B = 8;
  const dds = series.map(se => { let pk = 0; return se.eq.map(v => { pk = Math.max(pk, v); return v / pk - 1; }); });
  const lo = Math.min(-.05, ...dds.flat()), X = i => L + (W - L - Rt) * i / n, Y = v => T + (H - T - B) * (v / lo);
  let g = '';
  for (const v of [0, lo / 2, lo]) { const y = Y(v); g += `<line x1="${L}" x2="${W - Rt}" y1="${y}" y2="${y}" stroke="var(--line)"/><text x="${L - 6}" y="${y + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${pct(v, 0)}</text>`; }
  [...series].reverse().forEach((se, j) => {
    const dd = dds[series.length - 1 - j], d = dd.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v).toFixed(1)).join('');
    g += se === series[0] ? `<path d="${d}L${X(n)},${Y(0)}L${X(0)},${Y(0)}Z" fill="${se.col}" opacity=".18"/><path d="${d}" fill="none" stroke="${se.col}" stroke-width="1.5"/>`
      : `<path d="${d}" fill="none" stroke="${se.col}" stroke-width="1.2" ${se.dash ? 'stroke-dasharray="4 3"' : ''}/>`;
  });
  svg.innerHTML = g;
}
const ro2 = new ResizeObserver(drawDD); ro2.observe($('ddsvg'));

// 리밸런싱 매매 내역: 한 줄 요약 + 접힌 표
function trades(log) {
  const has = x => Object.keys(x).filter(k => x[k] > .0001);
  const rows = [], since = {}, spans = [];
  let events = 0, changed = 0, maxHold = 0;
  log.forEach(([t, w], i) => {
    const now = has(w), was = new Set(i ? has(log[i - 1][1]) : []), nowS = new Set(now);
    maxHold = Math.max(maxHold, now.length);
    const buy = now.filter(k => !was.has(k)), sell = [...was].filter(k => !nowS.has(k));
    buy.forEach(k => (since[k] = t)); sell.forEach(k => { spans.push(t - since[k]); delete since[k]; });
    if (i && (buy.length || sell.length)) { events++; changed += buy.length; }
  });
  const end = log.length ? (last?.e ?? log.at(-1)[0]) : 0;
  Object.values(since).forEach(t0 => spans.push(end - t0));
  const avgHold = spans.length ? spans.reduce((a, b) => a + b, 0) / spans.length : 0;
  for (let i = log.length - 1; i >= 1 && rows.length < 36; i--) {
    const [t, w] = log[i], prev = log[i - 1][1], now = has(w), was = new Set(has(prev)), nowS = new Set(now);
    const buy = now.filter(k => !was.has(k)), sell = [...was].filter(k => !nowS.has(k));
    if (!buy.length && !sell.length) continue;
    const [y, m] = D.dates[t], nm = k => `${esc(k)}${D.NAME[k] && !D.ETF.includes(k) ? ' ' + esc(D.NAME[k]) : ''}`;
    rows.push(`<tr><td>${y}.${String(m).padStart(2, '0')}</td><td class="buy">${buy.map(nm).join(', ') || '–'}</td><td class="sell">${sell.map(nm).join(', ') || '–'}</td><td class="num">${now.length}</td></tr>`);
  }
  const single = maxHold <= 1;
  $('tradesh').textContent = single ? '자산 전환 내역' : '리밸런싱 매매 내역';
  $('tradesum').textContent = events
    ? `${single ? '보유 자산을' : '종목을'} ${events}번 바꿨어요${single ? '' : ` · 한 번에 평균 ${(changed / events).toFixed(1)}개 교체`} · 평균 보유 기간 ${avgHold.toFixed(1)}개월`
    : '보유 자산이 바뀐 적이 없어요(비중만 원래대로 맞춤).';
  $('trades').innerHTML = rows.length ? `<details><summary>${single ? '언제 무엇으로 갈아탔는지' : '산 종목·판 종목'} 보기 (최근 ${rows.length}번)</summary><div class="scroll"><table class="trades"><thead><tr><th>월말</th><th>${single ? '들어간 자산' : '산 종목'}</th><th>${single ? '나온 자산' : '판 종목'}</th><th>보유 수</th></tr></thead><tbody>${rows.join('')}</tbody></table></div></details>` : '';
}

function table() {
  const { s, cap, series, dca, invested } = last, ss = series.map(x => ({ ...stats(x.eq, s), money: x.money.at(-1) }));
  const rows = [...(dca ? [['투자 원금', () => fmtW(invested.at(-1)), 'inv'], ['최종 평가액', x => fmtW(x.money), 'money'], ['수익률(원금 대비)', x => pct(x.money / invested.at(-1) - 1), 'money']] : [['최종 금액', x => fmtW(cap * x.fin), 'fin']]), ['CAGR', x => pct(x.cagr), 'cagr'], ['MDD', x => pct(x.mdd), 'mdd'], ['샤프지수', x => x.sharpe.toFixed(2), 'sharpe'], ['연 변동성', x => (x.vol * 100).toFixed(1) + '%', 'vol', 1], ['최고의 해', x => `${pct(x.bestY)} (${x.bestYr}년)`, 'bestY'], ['최악의 해', x => `${pct(x.worstY)} (${x.worstYr}년)`, 'worstY']];
  $('stats').innerHTML = `<thead><tr><th>지표</th>${series.map(x => `<th><span style="color:${x.col}">■</span> ${esc(x.name)}</th>`).join('')}</tr></thead><tbody>` +
    rows.map(([l, f, k, low]) => { const vs = ss.map(x => x[k] ?? 0), bst = low ? Math.min(...vs) : Math.max(...vs); return `<tr><td>${l}</td>${ss.map(x => `<td class="num${x[k] === bst && ss.length > 1 ? ' good' : ''}">${f(x)}</td>`).join('')}</tr>`; }).join('') + '</tbody>';
}

// 강건성 점검 (backtest-expert 방법론: 비용 가중, 파라미터 고원, 기간 분할, 연도별 일관성)
function robust(me, s, e, fee, bm, eq, beq) {
  const cg = x => stats(x, 0).cagr, base = cg(eq), bcg = cg(beq);
  const card = (ok, title, body) => `<div class="rb ${ok === true ? 'ok' : ok === false ? 'bad' : ''}"><b>${ok === true ? '통과' : ok === false ? '주의' : '참고'} · ${title}</b><p>${body}</p></div>`;
  const out = [];
  // 1) 비용 2배 + 슬리피지 0.1%
  const c2 = cg(run(me.wf(), s, e, me.reb, fee * 2 + .001).eq);
  const costOk = c2 > 0 && base - c2 <= .015;
  out.push(card(costOk, '비용 2배', `매매 비용을 2배로 올리고 체결 손실 0.1%를 더하면 연 ${pct(c2)} (원래 ${pct(base)}). ${costOk ? '비용에 크게 흔들리지 않아요.' : c2 <= 0 ? '비용을 감당하지 못해요.' : '비용에 따라 성과가 꽤 깎여요. 매매가 잦은 전략이에요.'}`));
  // 2) 파라미터 민감도
  const st = cat === 'custom' ? null : strat();
  const np = st ? st.ps.filter(q => !q.type && (!q.opt || !Number.isNaN(parseFloat((vals[st.id] || {})[q.k] ?? q.v)))).slice(0, 3) : [];
  if (st?.custom) {
    const n0 = +multiCfg().n, rs = [];
    for (const n of [Math.max(3, Math.round(n0 / 2)), Math.round(n0 * 1.5), n0 * 2]) { if (n === n0) continue; const b = build({ n }); rs.push(cg(run(b.wf(), s, e, b.reb, fee).eq)); }
    const lo = Math.min(...rs), hi = Math.max(...rs), ok = lo > 0 && lo > base * .5;
    out.push(card(ok, '보유 종목 수 민감도', `보유 종목 수를 ${Math.max(3, Math.round(n0 / 2))}~${n0 * 2}개로 바꿔 돌린 결과 연 ${pct(lo)} ~ ${pct(hi)}. ${ok ? '종목 수를 바꿔도 성과가 유지돼요.' : '특정 종목 몇 개의 운에 기대고 있을 수 있어요. 종목 수를 늘려 보세요.'}`));
  }
  if (np.length) {
    const rs = [];
    for (const q of np) for (const m of [.5, .75, 1.25, 1.5]) {
      const cur = +(((vals[st.id] || {})[q.k]) ?? q.v); let v = cur * m;
      v = (q.step || 1) >= 1 ? Math.round(v) : +v.toFixed(2); v = Math.min(q.max, Math.max(q.min, v)); if (v === cur) continue;
      const b = build({ [q.k]: v }); rs.push([q.l, v, cg(run(b.wf(), s, e, b.reb, fee).eq)]);
    }
    const lo = Math.min(...rs.map(r => r[2])), hi = Math.max(...rs.map(r => r[2]));
    const ok = lo > 0 && lo > base * .5;
    out.push(card(ok, '파라미터 민감도', `${np.map(q => `‘${q.l}’`).join(', ')} 값을 50~150%로 바꿔 ${rs.length}번 돌린 결과 연 ${pct(lo)} ~ ${pct(hi)}. ${ok ? '값을 바꿔도 성과가 안정적인 고원 형태예요.' : '특정 값에서만 잘 되는 과최적화 가능성이 있어요.'}`));
  }
  // 3) 기간 분할
  const mid = Math.floor((s + e) / 2), a1 = cg(run(me.wf(), s, mid, me.reb, fee).eq), a2 = cg(run(me.wf(), mid, e, me.reb, fee).eq);
  const b1 = cg(run(() => ({ [bm]: 1 }), s, mid, 1, 0).eq), b2 = cg(run(() => ({ [bm]: 1 }), mid, e, 1, 0).eq);
  const [y1] = D.dates[mid];
  out.push(card((a1 >= b1) === (a2 >= b2) ? (a1 >= b1) : false, '기간 분할', `전반부(~${y1}년) 연 ${pct(a1)} vs 벤치마크 ${pct(b1)}, 후반부 연 ${pct(a2)} vs ${pct(b2)}. ${(a1 >= b1) && (a2 >= b2) ? '두 기간 모두 벤치마크를 이겼어요.' : (a1 < b1) && (a2 < b2) ? '두 기간 모두 벤치마크에 졌어요.' : '한쪽 기간에만 강해서 시기 운이 섞였을 수 있어요.'}`));
  // 4) 연도별 일관성
  const yr = (q) => { const m = {}; for (let i = 1; i < q.length; i++) { const y = D.dates[s + i][0]; m[y] = (m[y] || 1) * q[i] / q[i - 1]; } return m; };
  const ys = yr(eq), yb = yr(beq), ks = Object.keys(ys), win = ks.filter(y => ys[y] >= yb[y]).length, pos = ks.filter(y => ys[y] >= 1).length;
  out.push(card(win / ks.length >= .5, '연도별 일관성', `${ks.length}년 중 ${win}년 벤치마크를 이겼고, ${pos}년 수익이 났어요.`));
  // 5) 데이터 한계
  const notes = [];
  if (D.source !== 'real') notes.push('가상 샘플 데이터라 실제 성과가 아니에요.');
  if (D.source === 'real' && cat === 'factor') notes.push(`지금 기준 ${D.UNIV}만 대상이라 과거에 빠진 종목이 없는 생존 편향이 있어요(성과가 실제보다 좋게 보일 수 있음).`);
  if (D.source === 'real' && (me.needs || []).length) notes.push(`재무 지표는 ${D.FUND_FROM}부터 있어 그 이전은 현금으로 계산돼요.`);
  if (notes.length) out.push(card(null, '데이터 한계', notes.join(' ')));
  $('robust').innerHTML = out.join('');
}

// 종목 필터 바: 점수판과 점수 조합 전략에 함께 적용, 내 필터 저장
const loadSaved = () => { try { return JSON.parse(localStorage.getItem('qlab-filters') || '{}'); } catch (e) { return {}; } };
function renderFilters() {
  const f = vals.flt || {}, saved = loadSaved(), names = Object.keys(saved);
  const chip = F => {
    if (F.us && D.market !== 'us') return '';
    const opts = F.sel ? SECTORS.filter(([v]) => D.SK.some(k => D.SECTOR[k] === v)).map(([v, l]) => [v, l]) : F.o.map((o, i) => [i, o[0]]);
    const on = f[F.k] !== '' && f[F.k] != null;
    return `<label class="chip${on ? ' on' : ''}"><span>${F.l}</span><select data-flt="${F.k}"><option value="">전체</option>${opts.map(([v, l]) => `<option value="${v}"${String(f[F.k]) === String(v) ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;
  };
  const n = Object.values(f).filter(x => x !== '' && x != null).length;
  $('fbar').innerHTML = `<div class="chips">${FILTERS.map(chip).join('')}</div>
    <div class="fact">${n ? `<button type="button" class="linkbtn" data-fa="reset">필터 ${n}개 모두 풀기</button>` : ''}
      <span class="fsave"><input id="fname" type="text" maxlength="20" placeholder="내 필터 이름" aria-label="저장할 필터 이름"><button type="button" class="btn" data-fa="save"${n ? '' : ' disabled'}>필터 저장</button></span>
      ${names.length ? `<label class="chip mine"><span>내 필터</span><select data-fa="load"><option value="">불러오기</option>${names.map(x => `<option>${esc(x)}</option>`).join('')}</select></label><button type="button" class="linkbtn" data-fa="del" title="고른 내 필터 지우기">지우기</button>` : ''}</div>`;
}
function bindFilters() {
  $('fbar').addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.flt) { (vals.flt ||= {})[t.dataset.flt] = t.value; renderFilters(); compute(); }
    if (t.dataset.fa === 'load' && t.value) { const s = loadSaved()[t.value]; if (s) { vals.flt = { ...s }; renderFilters(); compute(); } }
  });
  $('fbar').addEventListener('click', e => {
    const a = e.target.closest('[data-fa]')?.dataset.fa;
    if (a === 'reset') { vals.flt = {}; renderFilters(); compute(); }
    if (a === 'save') {
      const name = ($('fname').value || '').trim() || `내 필터 ${Object.keys(loadSaved()).length + 1}`;
      const all = loadSaved(); all[name] = { ...(vals.flt || {}) };
      try { localStorage.setItem('qlab-filters', JSON.stringify(all)); } catch (err) { /* 저장 불가 */ }
      renderFilters(); $('fnote').textContent = `‘${name}’으로 저장했어요. 이 브라우저에만 저장돼요.`;
    }
    if (a === 'del') {
      const sel = $('fbar').querySelector('[data-fa=load]'); const all = loadSaved();
      if (sel && sel.value && all[sel.value]) { delete all[sel.value]; try { localStorage.setItem('qlab-filters', JSON.stringify(all)); } catch (err) { /* */ } renderFilters(); $('fnote').textContent = '내 필터를 지웠어요.'; }
      else $('fnote').textContent = '지울 내 필터를 먼저 고르세요.';
    }
  });
}

// 종목 점수판: 마지막 달 기준 점수 표
let boardSort = 'c', boardMore = 50, boardCols = 'core';
const fx = (x, d) => (Number.isFinite(x) ? x.toFixed(d) : '–');
const rv = (f, d) => (k, e) => fx(D[f][k]?.[e], d);
const COLS = {
  core: { l: '핵심', c: [['PER', rv('PER', 1)], ['PBR', rv('PBR', 2)], ['ROE', rv('ROE', 1)], ['배당', rv('DY', 1)], ['시총', rv('CAP', 0)]] },
  value: { l: '가치 지표', c: [['PEG', (k, e) => fx(peg(k, e), 2), '피터 린치'], ['PEGY', (k, e) => fx(pegy(k, e), 2), '피터 린치'], ['PSR', rv('PSR', 2), '켄 피셔'], ['그레이엄', (k, e) => fx(graham(k, e), 2), '벤저민 그레이엄'],
    ['넷넷', rv('NCAV', 2), '벤저민 그레이엄: 0.67 이하면 청산가치보다 쌈'], ['이익수익률', rv('EY', 1), '조엘 그린블랫(%)'], ['인수자배수', (k, e) => fx(acqMult(k, e), 1), '토비아스 칼라일'], ['PCR', rv('PCR', 1)]] },
  quality: { l: '품질·안정 지표', c: [['F', rv('FS', 0), '조셉 피오트로스키(0~9)'], ['Z', rv('Z', 1), '에드워드 알트만'], ['자본수익률', rv('ROC', 1), '조엘 그린블랫(%)'], ['GP/A', rv('GPA', 1), '로버트 노비마크스(%)'],
    ['ROE15↑', (k, e) => { const x = D.ROE5[k]?.[e]; return Number.isFinite(x) ? x + '/5' : '–'; }, '버핏식: 최근 5년 중 ROE 15% 이상인 해'], ['발생액', rv('ACC', 1), '리처드 슬론(%): 낮을수록 좋음'], ['유동비율', rv('CR', 2)],
    ['그레이엄', (k, e) => { const x = grahamDef(k, e); return Number.isFinite(x) ? x + '/7' : '–'; }, '방어적 투자자 7조건'], ['버핏', (k, e) => { const x = buffett(k, e); return Number.isFinite(x) ? x + '/4' : '–'; }, '버핏식 체크리스트']] },
  trend: { l: '추세·배당 지표', c: [['RS', (k, e, sc) => (Number.isFinite(sc.rs) ? sc.rs : '–'), '윌리엄 오닐(1~99)'], ['추세', (k, e) => { const x = trend(k, e); return Number.isFinite(x) ? x + '/6' : '–'; }, '마크 미너비니'],
    ['52주 고점', (k, e) => { const x = high52(k, e); return Number.isFinite(x) ? Math.round(x * 100) + '%' : '–'; }, '조지·황'], ['배당', rv('DY', 1)], ['배당증가', (k, e) => { const x = D.DGY[k]?.[e]; return Number.isFinite(x) ? x + '년' : '–'; }, '연속 증가 연수'],
    ['자사주', rv('BBY', 1), '자사주 매입 수익률(%)']] },
};
async function board(me, e, my) {
  const box = $('board');
  if (!D.SK.length) { box.innerHTML = '<p class="small">종목 데이터가 없어요.</p>'; return; }
  await ensureFields(SCORE_FIELDS);
  if (my !== seq) return;
  const cfg = me.cfg || { ...MULTI0, min: {}, flt: { ...(vals.flt || {}) } };
  const rows = rankAt(e, cfg);
  const total = Object.keys(factorScores(e, cfg.bySector)).length;
  const held = new Set(Object.keys(lastHold || {}));
  const key = boardSort, val = r => (key === 'c' ? r[1] : r[2][key]);
  rows.sort((a, b) => (Number.isFinite(val(b)) ? val(b) : -1) - (Number.isFinite(val(a)) ? val(a) : -1));
  const [y, m] = D.dates[e], fmt = x => (Number.isFinite(x) ? Math.round(x) : '–');
  const raw = (src, k, d) => { const x = src[k]?.[e]; return Number.isFinite(x) ? x.toFixed(d) : '–'; };
  const f2 = (x, d) => (Number.isFinite(x) ? x.toFixed(d) : '–');
  const cell = x => `<td class="sc" style="--s:${Number.isFinite(x) ? x : 0}">${fmt(x)}</td>`;
  const th = (k, l) => `<th><button type="button" data-bs="${k}" aria-pressed="${boardSort === k}">${l}</button></th>`;
  $('boardh').textContent = `종목 점수판 · ${y}년 ${m}월말`;
  $('boardnote').textContent = `${me.cfg ? '지금 설정한 가중치·최소 점수·시총 범위' : '모든 점수를 같은 비중으로 본 종합점수'} 기준으로 ${total}개 중 ${rows.length}개가 통과했어요. ${me.cfg ? '' : '‘점수 조합(멀티팩터)’ 전략에서 기준을 바꿀 수 있어요. '}점수 머리글을 누르면 정렬돼요.`;
  const cols = COLS[boardCols].c;
  box.innerHTML = `<div class="seg colsel" role="group" aria-label="보이는 지표">${Object.entries(COLS).map(([k, c]) => `<button type="button" data-bc="${k}" aria-pressed="${boardCols === k}">${c.l}</button>`).join('')}</div>
    <table class="board stack"><thead><tr><th>종목</th>${th('c', '종합')}${FACTORS.map(f => th(f.k, f.l)).join('')}${cols.map(([l, , tip]) => `<th${tip ? ` title="${tip}"` : ''}>${l}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, boardMore).map(([k, c, sc]) =>
    `<tr${held.has(k) ? ' class="held"' : ''}><td><b>${esc(k)}</b> ${esc(D.NAME[k] || '')}${held.has(k) ? ' <span class="badge real">보유</span>' : ''}</td>${cell(c)}${FACTORS.map(f => cell(sc[f.k])).join('')}${cols.map(([, fn]) => `<td class="num">${fn(k, e, sc)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    ${rows.length > boardMore ? `<button type="button" class="btn" id="boardmore">${Math.min(50, rows.length - boardMore)}개 더 보기</button>` : ''}`;
}

let lastHold = null;
function holdings(w, e) {
  lastHold = w;
  const [y, m] = D.dates[e], a = Object.entries(w).filter(x => x[1] > .001).sort((p, q) => q[1] - p[1]);
  $('holdh').textContent = `${y}년 ${m}월말 보유 자산`;
  $('hold').innerHTML = a.length ? a.map(([k, v]) => `<li><b>${esc(k)}</b> ${esc(D.NAME[k] || '')} <span class="num">${(v * 100).toFixed(1)}%</span></li>`).join('') : '<li>현금</li>';
}

function heat(eq, s) {
  const m = {};
  for (let i = 1; i < eq.length; i++) { const [y, mo] = D.dates[s + i]; (m[y] = m[y] || {})[mo] = eq[i] / eq[i - 1] - 1; }
  const cell = (r, cls = '') => { if (r == null) return '<td></td>'; const a = Math.min(70, Math.abs(r) * 900); return `<td${cls} style="background:color-mix(in srgb,${r >= 0 ? 'var(--teal)' : 'var(--claret)'} ${a.toFixed(0)}%,transparent)">${(r * 100).toFixed(1)}</td>`; };
  $('heat').innerHTML = `<thead><tr><th>연도</th>${Array.from({ length: 12 }, (_, i) => `<th>${i + 1}월</th>`).join('')}<th>연간</th></tr></thead><tbody>` +
    Object.keys(m).map(y => { const yr = Object.values(m[y]).reduce((a, r) => a * (1 + r), 1) - 1; return `<tr><th>${y}</th>${Array.from({ length: 12 }, (_, i) => cell(m[y][i + 1])).join('')}${cell(yr, ' class="y"')}</tr>`; }).join('') + '</tbody>';
}

function bind() {
  let tm; const later = () => { clearTimeout(tm); tm = setTimeout(compute, 120); };
  $('tabs').onclick = e => { const b = e.target.closest('button'); if (!b) return; cat = b.dataset.c; renderCtl(); compute(); };
  $('ctl').addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'sel') { cur[cat] = t.value; renderCtl(); compute(); return; }
    if (t.dataset.p) { const id = strat().id; (vals[id] = vals[id] || {})[t.dataset.p] = t.value; }
    if (t.dataset.univ) vals['__univ_' + D.market] = t.value;
    queueMicrotask(() => { const r = document.getElementById('rule'); if (r && strat().pick) r.innerHTML = ruleHtml(strat()); });
    if (t.dataset.preset) {
      const p = PRESETS[+t.value]; if (!p) return;
      vals.multi = { ...MULTI0, w: { value: 0, growth: 0, quality: 0, safety: 0, momentum: 0, dividend: 0, ...p.w }, min: {}, n: p.n, reb: p.reb, capPct: p.capPct ?? '', bySector: false, wt: 'eq' };
      renderCtl(); compute(); return;
    }
    if (t.dataset.mw || t.dataset.mm || t.dataset.mo) {
      const m = vals.multi = multiCfg();
      if (t.dataset.mw) m.w[t.dataset.mw] = +t.value;
      if (t.dataset.mm) m.min[t.dataset.mm] = t.value;
      if (t.dataset.mo) m[t.dataset.mo] = t.dataset.mo === 'bySector' ? !!t.value : t.value;
    }
    if (t.dataset.cu) custom[t.dataset.cu] = t.value;
    if (t.dataset.ci != null) custom.c[+t.dataset.ci].on = t.checked;
    if (t.dataset.cn != null) custom.c[+t.dataset.cn][t.dataset.f] = t.value;
    later();
  });
  $('board').onclick = e => {
    const b = e.target.closest('[data-bs]'); if (b) { boardSort = b.dataset.bs; boardMore = 50; compute(); return; }
    const c = e.target.closest('[data-bc]'); if (c) { boardCols = c.dataset.bc; compute(); return; }
    if (e.target.id === 'boardmore') { boardMore += 50; compute(); }
  };
  $('pin').onclick = () => { if (pins.length >= 3) pins.shift(); pins.push(build()); compute(); };
  $('legend').onclick = e => { const b = e.target.closest('[data-un]'); if (b) { pins.splice(+b.dataset.un, 1); compute(); } };
  $('reset').onclick = () => { pins = []; vals = {}; cat = D.market === 'kr' ? 'factor' : 'alloc'; cur = { alloc: 'gem', factor: 'vm', tech: 'sma' }; setupYears(); $('cap').value = 1000; $('fee').value = .1; renderCtl(); compute(); };
  const ax = l => { logY = l; $('log').setAttribute('aria-pressed', l); $('lin').setAttribute('aria-pressed', !l); draw(); };
  $('lin').onclick = () => ax(false); $('log').onclick = () => ax(true);
}


// ---------- 30초 전략 만들기 (젠포트식 질문 카드) ----------
const WZ = {
  trade: { l: '종목 고르기', steps: [
    { q: '얼마로<br>시작해 볼까요?', k: 'cap', o: [[100, '100만원', '가볍게 시험해 보기'], [1000, '1,000만원', '본격적으로 해 보기'], [10000, '1억원', '크게 굴려 보기']] },
    { q: '어떤 회사를<br>담고 싶나요?', k: 'style', o: [['value', '저평가', 'PER·PBR이 낮은 회사'], ['quality', '우량', '돈 잘 벌고 빚이 적은 회사'], ['momentum', '상승세', '최근 주가가 강한 회사'], ['dividend', '배당', '배당을 많이 주는 회사']] },
    { q: '얼마마다<br>종목을 바꿀까요?', k: 'reb', o: [[1, '매달', '자주 점검하고 교체'], [3, '석 달마다', '분기에 한 번 교체'], [12, '1년마다', '느긋하게 한 번 교체']] },
    { q: '몇 종목에<br>나눠 담을까요?', k: 'n', o: [[5, '5종목', '확신 있는 곳에 집중'], [10, '10종목', '적당히 나눠 담기'], [20, '20종목', '넓게 흩어 담기']] }] },
  alloc: { l: '자산배분', us: true, steps: [
    { q: '얼마로<br>시작해 볼까요?', k: 'cap', o: [[1000, '1,000만원', '차근차근 나눠 담기'], [10000, '1억원', '본격적으로 나눠 담기'], [100000, '10억원', '크게 나눠 담기']] },
    { q: '흔들림을 얼마나<br>견딜 수 있나요?', k: 'risk', o: [['agg', '공격적으로', '큰 하락도 견디고 더 높은 수익을 노려요'], ['mid', '균형 있게', '수익과 안정 사이 중간쯤'], ['safe', '안정적으로', '수익을 조금 덜어도 손실을 줄여요']] },
    { q: '매달 추가로<br>넣을까요?', k: 'dca', o: [[0, '추가 없음', '처음 금액만 굴리기'], [30, '월 30만원', '조금씩 쌓아 가기'], [100, '월 100만원', '부지런히 쌓아 가기']] }] },
  sector: { l: '업종 투자', us: true, steps: [
    { q: '얼마로<br>시작해 볼까요?', k: 'cap', o: [[100, '100만원', '가볍게 시험해 보기'], [1000, '1,000만원', '본격적으로 해 보기'], [10000, '1억원', '크게 굴려 보기']] },
    { q: '관심 업종을<br>골라 주세요', k: 'sec', o: SECTORS.map(([v, l]) => [v, l.replace(/\(.*\)/, ''), (l.match(/\((.*)\)/) || [])[1] || '']) },
    { q: '업종 안에서<br>무엇을 고를까요?', k: 'mode', o: [['mom', '상승세', '최근 1년 많이 오른 종목'], ['cap', '대표 기업', '업종에서 덩치가 큰 회사'], ['low', '차분한 종목', '주가가 덜 흔들리는 종목']] }] },
};
const STYLE_W = { value: { value: 3, quality: 1 }, quality: { quality: 2, safety: 2, value: 1 }, momentum: { momentum: 3, quality: 1 }, dividend: { dividend: 3, safety: 1 } };
let wz = { type: 'trade', step: 0, a: {} };
const won = x => Math.round(x * 1e4).toLocaleString('ko-KR') + '원';

function wzOpen() { wz = { type: wz.type && (!WZ[wz.type].us || D.market === 'us') ? wz.type : 'trade', step: 0, a: {} }; $('wiz').hidden = false; document.body.style.overflow = 'hidden'; wzRender(); $('wizclose').focus(); }
function wzClose() { $('wiz').hidden = true; document.body.style.overflow = ''; }
function wzRender() {
  const T = WZ[wz.type], st = T.steps[wz.step];
  $('wiztypes').innerHTML = Object.entries(WZ).filter(([, t]) => !t.us || D.market === 'us').map(([k, t]) => `<button type="button" data-wt="${k}" aria-pressed="${k === wz.type}">${t.l}</button>`).join('');
  $('wizsteps').innerHTML = ['질문', '계산', '결과'].map((l, i) => `<span class="${i === 0 ? 'on' : ''}"><b>${i + 1}</b>${l}</span>`).join('');
  $('wizq').innerHTML = st.q;
  $('wizbody').innerHTML = `<div class="wcards${st.o.length > 4 ? ' many' : ''}">${st.o.map(([v, big, small]) => `<button type="button" class="wc" data-wv="${v}" aria-pressed="${String(wz.a[st.k]) === String(v)}"><b>${big}</b><span>${small}</span></button>`).join('')}</div>
    ${D.market === 'kr' ? '<p class="small">한국 시장에서는 종목 고르기만 할 수 있어요(자산배분·업종 투자는 미국 데이터 기준).</p>' : ''}`;
  $('wiznav').innerHTML = `${wz.step ? '<button type="button" class="btn" data-wn="prev">이전</button>' : ''}<button type="button" class="btn pri" data-wn="next"${wz.a[st.k] == null ? ' disabled' : ''}>${wz.step === T.steps.length - 1 ? '계산해 보기' : '다음'}</button>`;
}
async function wzRun() {
  const T = WZ[wz.type], a = wz.a;
  $('wizsteps').innerHTML = ['질문', '계산', '결과'].map((l, i) => `<span class="${i <= 1 ? 'on' : ''}"><b>${i + 1}</b>${l}</span>`).join('');
  $('wizq').innerHTML = '과거 데이터로<br>계산하는 중 <em id="wizpct">0%</em>';
  $('wiznav').innerHTML = '';
  $('wizbody').innerHTML = `<div class="wfig"><svg id="wizsvg" role="img" aria-label="백테스트 진행 그래프"></svg></div><div class="wchips">${T.steps.map(st => { const o = st.o.find(x => String(x[0]) === String(a[st.k])); return `<span><b>${o[1].replace(',', '')}</b>${st.q.replace(/<br>/g, ' ').replace(/[?？]/, '')}</span>`; }).join('')}</div>`;
  // 설정을 본 화면에 적용하고 계산
  pins = []; $('cap').value = a.cap; $('dca').value = a.dca || 0; setupYears();
  if (wz.type === 'trade') { cat = 'factor'; cur.factor = 'multi'; vals.multi = { ...MULTI0, w: { value: 0, growth: 0, quality: 0, safety: 0, momentum: 0, dividend: 0, ...STYLE_W[a.style] }, min: {}, n: a.n, reb: a.reb, capPct: '', bySector: false, wt: 'eq' }; }
  if (wz.type === 'alloc') { cat = 'alloc'; cur.alloc = { agg: 'gem', mid: 'gtaa', safe: 'rp' }[a.risk]; }
  if (wz.type === 'sector') { cat = 'factor'; cur.factor = 'sector'; vals.sector = { sec: a.sec, mode: a.mode, n: 10, reb: 3 }; }
  renderCtl(); await compute();
  const se = last.series[0], val = last.dca ? se.money : se.eq.map(x => x * last.cap), st = stats(se.eq, last.s);
  // 그래프가 그려지는 모습
  const svg = $('wizsvg'), W = svg.clientWidth || 600, H = svg.clientHeight || 220, n = val.length - 1;
  const lo = Math.min(...val), hi = Math.max(...val), X = i => 8 + (W - 16) * i / n, Y = v => 10 + (H - 20) * (1 - (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo) || 1));
  const d = val.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v).toFixed(1)).join('');
  svg.innerHTML = `<line x1="8" x2="${W - 8}" y1="${Y(val[0])}" y2="${Y(val[0])}" stroke="var(--line)"/><path id="wizpath" d="${d}" fill="none" stroke="var(--teal)" stroke-width="2.5"/>`;
  const path = $('wizpath'), len = path.getTotalLength ? path.getTotalLength() : 0, quick = matchMedia('(prefers-reduced-motion: reduce)').matches;
  await new Promise(res => {
    const t0 = performance.now(), dur = quick ? 0 : 1800;
    const tick = now => { const p = dur ? Math.min(1, (now - t0) / dur) : 1; if (len) { path.style.strokeDasharray = len; path.style.strokeDashoffset = len * (1 - p); } const el = $('wizpct'); if (el) el.textContent = `${Math.round(p * 100)}%`; p < 1 ? requestAnimationFrame(tick) : res(); };
    requestAnimationFrame(tick);
  });
  const fin = val.at(-1), inv = last.dca ? last.invested.at(-1) : last.cap, [y0] = D.dates[last.s + 1], [y1, m1] = D.dates[last.e];
  $('wizsteps').innerHTML = ['질문', '계산', '결과'].map((l, i) => `<span class="on"><b>${i + 1}</b>${l}</span>`).join('');
  $('wizq').innerHTML = last.dca ? `원금 ${fmtW(inv)}을 넣었다면<br>지금 <em>${fmtW(fin)}</em>` : `${fmtW(last.cap)}으로 시작했다면<br>지금 <em>${fmtW(fin)}</em>`;
  $('wizbody').innerHTML = `<p class="small">${esc(se.name)} · ${y0}년 1월 ~ ${y1}년 ${m1}월</p><div class="wcards res">
    <div class="wc"><b>총 수익률</b><span>${y0}년 1월부터</span><strong class="${fin >= inv ? 'up' : 'dn'}">${pct(fin / inv - 1)}</strong></div>
    <div class="wc"><b>연평균 수익률</b><span>CAGR</span><strong class="${st.cagr >= 0 ? 'up' : 'dn'}">${pct(st.cagr)}</strong></div>
    <div class="wc"><b>최대 낙폭</b><span>MDD · 고점에서 가장 많이 빠진 폭</span><strong>${pct(st.mdd)}</strong></div></div>
    <p class="small">과거 데이터로 계산한 결과예요. 미래 수익을 보장하지 않아요.${wz.type !== 'alloc' ? ' 지금 상장된 종목만으로 계산해서(생존 편향) 실제보다 좋게 나올 수 있어요.' : ''}</p>`;
  $('wiznav').innerHTML = '<button type="button" class="btn" data-wn="again">처음부터 다시</button><button type="button" class="btn pri" data-wn="detail">이 전략 자세히 보기</button>';
}
function wzBind() {
  $('wizopen').onclick = wzOpen; $('wizclose').onclick = wzClose;
  $('wiz').addEventListener('keydown', e => { if (e.key === 'Escape') wzClose(); });
  $('wiz').addEventListener('click', e => {
    if (e.target.id === 'wiz') return wzClose();
    const ty = e.target.closest('[data-wt]'); if (ty) { wz = { type: ty.dataset.wt, step: 0, a: {} }; return wzRender(); }
    const c = e.target.closest('[data-wv]'); if (c) { const st = WZ[wz.type].steps[wz.step]; const o = st.o.find(x => String(x[0]) === c.dataset.wv); wz.a[st.k] = o[0]; return wzRender(); }
    const n = e.target.closest('[data-wn]'); if (!n) return;
    const T = WZ[wz.type], act = n.dataset.wn;
    if (act === 'prev') { wz.step--; wzRender(); }
    else if (act === 'next') { if (wz.step < T.steps.length - 1) { wz.step++; wzRender(); } else wzRun(); }
    else if (act === 'again') { wz = { type: wz.type, step: 0, a: {} }; wzRender(); }
    else if (act === 'detail') { wzClose(); $('fig').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  });
}

async function switchMarket(m) {
  $('srcline').textContent = '데이터를 불러오는 중…';
  const ok = await loadData(m);
  if (!ok) { await loadData('us'); $('mktmsg').hidden = false; }
  else $('mktmsg').hidden = true;
  try { localStorage.setItem('qlab-mkt', D.market); } catch (e) { /* 무시 */ }
  pins = [];
  if (D.market === 'kr' && cat === 'alloc') cat = 'factor';
  setupSource(); setupYears(); renderCtl(); renderFilters(); compute();
}

(async () => {
  let m = 'us'; try { m = localStorage.getItem('qlab-mkt') || 'us'; } catch (e) { /* 무시 */ }
  if (!ST[cat] && cat !== 'custom') cat = 'alloc';
  bind(); wzBind(); bindFilters();
  $('mkt').onclick = e => { const b = e.target.closest('button'); if (b && b.dataset.m !== D.market) switchMarket(b.dataset.m); };
  await switchMarket(m);
  let seen = false; try { seen = !!localStorage.getItem('qlab-wiz'); localStorage.setItem('qlab-wiz', '1'); } catch (e) { /* 무시 */ }
  if (!seen && !location.hash) wzOpen(); // 처음 온 사람에게는 30초 전략 만들기부터
})();
