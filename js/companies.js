import { D, loadData, ensureFields } from './data.js';
import { FACTORS, SCORE_FIELDS, factorScores, composite } from './scores.js';
import { SECTORS } from './strategies.js';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const DEFAULT_WEIGHTS = { value: 1, growth: 1, quality: 1, safety: 1, momentum: 1, dividend: 1 };
const FIELD_LABELS = [
  ['PER', 'PER', '배'], ['PBR', 'PBR', '배'], ['ROE', 'ROE', '%'], ['EPS', 'EPS', ''],
  ['BPS', 'BPS', ''], ['DEBT', '부채비율', '%'], ['DY', '배당수익률', '%'],
  ['PSR', 'PSR', '배'], ['EY', '이익수익률', '%'], ['GPA', 'GP/A', '%'],
  ['FS', 'F-스코어', '/9'], ['Z', 'Z-스코어', ''], ['CR', '유동비율', '배'],
  ['PCR', 'PCR', '배'], ['DGY', '배당 증가', '년'],
];
const fmt = (v, digits = 1, suffix = '') => Number.isFinite(v) ? v.toFixed(digits) + suffix : '데이터 부족';
const capFmt = v => Number.isFinite(v) ? v.toLocaleString('ko-KR', { maximumFractionDigits: 1 }) + ' ' + D.CAPU : '데이터 부족';
const sectorName = value => {
  if (!value) return '업종 정보 부족';
  if (D.market === 'kr') return value === 'KOSPI' ? '코스피' : value === 'KOSDAQ' ? '코스닥' : value;
  return SECTORS.find(x => x[0] === value)?.[1] || value;
};
let market = 'us', latest = -1, allRows = [], visibleCount = 50, activeKey = null, compareKeys = [], scores = {};

function currentRows() {
  const q = $('query').value.trim().toLowerCase();
  const sector = $('sector').value;
  const minScore = +$('min-score').value;
  const sort = $('sort').value;
  const rows = allRows.filter(r => {
    if (q && !r.key.toLowerCase().includes(q) && !r.name.toLowerCase().includes(q)) return false;
    if (sector && D.SECTOR[r.key] !== sector) return false;
    if (minScore > 0 && (!Number.isFinite(r.total) || r.total < minScore)) return false;
    return true;
  });
  const metric = r => sort === 'cap' ? r.cap : sort === 'roe' ? r.roe : sort === 'per' ? (Number.isFinite(r.per) && r.per > 0 ? -r.per : -Infinity) : sort === 'momentum' ? r.factors.momentum : r.total;
  rows.sort((a, b) => (Number.isFinite(metric(b)) ? metric(b) : -Infinity) - (Number.isFinite(metric(a)) ? metric(a) : -Infinity));
  return rows;
}

function renderList() {
  const rows = currentRows();
  const shown = rows.slice(0, visibleCount);
  $('result-count').textContent = `${rows.length.toLocaleString('ko-KR')}개 기업 검색됨`;
  $('list-note').textContent = `${shown.length}개 표시 / 전체 ${rows.length}개`;
  $('company-rows').innerHTML = shown.length ? shown.map(r => `
    <tr data-key="${esc(r.key)}" aria-selected="${activeKey === r.key}">
      <td><span class="ticker">${esc(r.key)}</span><span class="co-name">${esc(r.name)}</span></td>
      <td class="score-pill">${Number.isFinite(r.total) ? r.total.toFixed(0) : '–'}</td>
      <td>${capFmt(r.cap)}</td><td>${fmt(r.per, 1)}</td><td>${fmt(r.roe, 1, '%')}</td>
    </tr>`).join('') : '<tr><td colspan="5">조건에 맞는 기업이 없습니다.</td></tr>';
  $('more').hidden = rows.length <= visibleCount;
  $('more').textContent = `${Math.min(50, rows.length - visibleCount)}개 더 보기`;
  if (activeKey && !rows.some(r => r.key === activeKey)) activeKey = rows[0]?.key || null;
  if (!activeKey && rows.length) activeKey = rows[0].key;
  if (activeKey) {
    document.querySelectorAll('#company-rows tr[data-key]').forEach(tr => tr.setAttribute('aria-selected', tr.dataset.key === activeKey));
    renderDetail(activeKey);
  } else $('detail').innerHTML = '<p class="small">조건에 맞는 기업이 없습니다.</p>';
}

function priceChart(key) {
  const p = D.P[key] || [];
  const start = Math.max(0, latest - 59);
  const sample = p.slice(start, latest + 1);
  const values = sample.filter(v => Number.isFinite(v) && v > 0);
  if (values.length < 2) return '<p class="small">표시할 주가 데이터가 부족합니다.</p>';
  const lo = Math.min(...values), hi = Math.max(...values);
  const w = 640, h = 126, pad = 8;
  const x = i => pad + (w - pad * 2) * i / Math.max(1, sample.length - 1);
  const y = v => h - pad - (h - pad * 2) * (v - lo) / Math.max(1e-9, hi - lo);
  const d = sample.map((v, i) => {
    if (!(Number.isFinite(v) && v > 0)) return '';
    const prev = sample[i - 1];
    return (i === 0 || !(Number.isFinite(prev) && prev > 0) ? 'M' : 'L') + x(i).toFixed(1) + ',' + y(v).toFixed(1);
  }).filter(Boolean).join(' ');
  const first = D.dates[start], last = D.dates[latest];
  return `<svg class="detail-chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="최근 60개월 주가 추이">
    <line x1="8" y1="${h - 8}" x2="${w - 8}" y2="${h - 8}" stroke="var(--line)"/>
    <path d="${d}" fill="none" stroke="var(--teal)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="8" y="12">${first[0]}.${String(first[1]).padStart(2,'0')}</text><text x="${w - 8}" y="12" text-anchor="end">${last[0]}.${String(last[1]).padStart(2,'0')}</text>
  </svg>`;
}

function renderDetail(key) {
  const r = allRows.find(x => x.key === key);
  if (!r) return;
  const isCompared = compareKeys.includes(key);
  const metrics = FIELD_LABELS.map(([field, label, suffix]) => {
    const value = D[field]?.[key]?.[latest];
    const digits = ['FS','DGY'].includes(field) ? 0 : field === 'EPS' || field === 'BPS' ? 2 : 1;
    return `<div class="metric"><span>${label}</span><b>${fmt(value, digits, suffix)}</b></div>`;
  });
  $('detail').innerHTML = `
    <div class="detail-title"><div><h2>${esc(r.name)}</h2><p>${esc(key)} · ${esc(sectorName(D.SECTOR[key]))}</p></div><span class="badge real">종합 ${Number.isFinite(r.total) ? r.total.toFixed(0) : '–'}점</span></div>
    <div class="detail-actions">
      <button class="btn pri" type="button" data-compare="${esc(key)}">${isCompared ? '비교에서 제외' : '비교에 추가'}</button>
      <button class="btn" type="button" data-backtest="${esc(key)}">백테스트 후보로 선택</button>
    </div>
    <div class="small">시가총액 ${capFmt(r.cap)} · 최근 월말 기준 ${D.dates[latest][0]}년 ${D.dates[latest][1]}월</div>
    ${priceChart(key)}
    <h3 class="detail-subhead">6개 핵심 점수</h3>
    <div class="factor-grid">${FACTORS.map(f => `<div class="factor-score"><span>${f.l}</span><b>${fmt(r.factors[f.k],0,'점')}</b></div>`).join('')}</div>
    <h3 class="detail-subhead">주요 재무지표</h3>
    <div class="metric-grid">${metrics.join('')}</div>
    <p class="small detail-foot">점수는 현재 비교 유니버스 내 백분위입니다. 공시가 아직 반영되지 않았거나 해당 지표를 계산할 수 없는 경우 ‘데이터 부족’으로 표시합니다.</p>`;
}

function renderCompare() {
  const rows = compareKeys.map(k => allRows.find(r => r.key === k)).filter(Boolean);
  $('to-backtest').disabled = rows.length === 0;
  if (!rows.length) {
    $('compare-box').innerHTML = '<p class="small">상세 패널에서 ‘비교에 추가’를 선택하세요.</p>';
    return;
  }
  const metricRows = [
    ['종합점수', r => fmt(r.total, 0, '점')],
    ...FACTORS.map(f => [f.l + ' 점수', r => fmt(r.factors[f.k], 0, '점')]),
    ['시가총액', r => capFmt(r.cap)], ['PER', r => fmt(r.per, 1, '배')], ['PBR', r => fmt(D.PBR[r.key]?.[latest], 2, '배')],
    ['ROE', r => fmt(r.roe, 1, '%')], ['부채비율', r => fmt(D.DEBT[r.key]?.[latest], 1, '%')],
    ['배당수익률', r => fmt(D.DY[r.key]?.[latest], 1, '%')], ['PSR', r => fmt(D.PSR[r.key]?.[latest], 2, '배')],
  ];
  $('compare-box').innerHTML = `<table class="compare-table"><thead><tr><th>항목</th>${rows.map(r => `<th>${esc(r.key)}<br><span class="small">${esc(r.name)}</span></th>`).join('')}</tr></thead><tbody>
    ${metricRows.map(([label, fn]) => `<tr><td>${label}</td>${rows.map(r => `<td>${fn(r)}</td>`).join('')}</tr>`).join('')}
    <tr><td>비교 목록</td>${rows.map(r => `<td><button class="linkbtn" type="button" data-remove="${esc(r.key)}">제외</button></td>`).join('')}</tr>
  </tbody></table>`;
}

function addCompare(key) {
  if (compareKeys.includes(key)) compareKeys = compareKeys.filter(x => x !== key);
  else if (compareKeys.length < 3) compareKeys.push(key);
  else $('handoff-note').textContent = '비교는 최대 3개 기업까지 가능합니다. 기존 기업을 제외한 뒤 추가하세요.';
  renderDetail(activeKey); renderCompare();
}

function initSectorOptions() {
  const values = [...new Set(D.SK.map(k => D.SECTOR[k]).filter(Boolean))].sort();
  $('sector').innerHTML = '<option value="">전체</option>' + values.map(v => `<option value="${esc(v)}">${esc(sectorName(v))}</option>`).join('');
}

function buildRows() {
  latest = D.N - 1;
  scores = factorScores(latest);
  allRows = D.SK.filter(k => D.P[k]?.[latest] > 0).map(key => {
    const f = scores[key] || {};
    return { key, name: D.NAME[key] || key, factors: f, total: composite(f, DEFAULT_WEIGHTS),
      cap: D.CAP[key]?.[latest], per: D.PER[key]?.[latest], roe: D.ROE[key]?.[latest] };
  });
  initSectorOptions();
  allRows.sort((a, b) => (Number.isFinite(b.total) ? b.total : -Infinity) - (Number.isFinite(a.total) ? a.total : -Infinity));
  activeKey = allRows[0]?.key || null;
  renderList(); renderCompare();
}

async function switchMarket(next) {
  market = next; compareKeys = []; activeKey = null;
  $('data-status').textContent = '시장 데이터와 재무지표를 불러오는 중…';
  document.querySelectorAll('[data-market]').forEach(b => b.setAttribute('aria-pressed', b.dataset.market === market));
  const ok = await loadData(market);
  if (!ok) {
    await loadData('us'); market = 'us';
    document.querySelectorAll('[data-market]').forEach(b => b.setAttribute('aria-pressed', b.dataset.market === market));
    $('data-status').textContent = '한국 데이터가 아직 제공되지 않아 미국 데이터로 전환했습니다.';
  }
  await ensureFields(SCORE_FIELDS);
  const [y, m] = D.dates.at(-1) || [];
  const real = D.source === 'real';
  $('data-status').textContent = `${real ? '실제 데이터' : '샘플 데이터'} · ${market === 'us' ? '미국' : '한국'} · ${D.SK.length.toLocaleString('ko-KR')}개 종목 · ${y}년 ${m}월말 기준 · ${D.updated || ''} 갱신`;
  buildRows();
}

$('market').addEventListener('click', e => {
  const b = e.target.closest('[data-market]');
  if (b && b.dataset.market !== market) switchMarket(b.dataset.market);
});
$('query').addEventListener('input', () => { visibleCount = 50; renderList(); });
['sector','sort','min-score'].forEach(id => $(id).addEventListener('change', () => { visibleCount = 50; renderList(); }));
$('company-rows').addEventListener('click', e => {
  const tr = e.target.closest('tr[data-key]'); if (!tr) return;
  activeKey = tr.dataset.key; renderList();
});
$('more').addEventListener('click', () => { visibleCount += 50; renderList(); });
$('detail').addEventListener('click', e => {
  const c = e.target.closest('[data-compare]');
  if (c) { addCompare(c.dataset.compare); return; }
  const b = e.target.closest('[data-backtest]');
  if (b) {
    compareKeys = [b.dataset.backtest];
    renderCompare();
    $('compare-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});
$('compare-box').addEventListener('click', e => {
  const b = e.target.closest('[data-remove]'); if (b) { compareKeys = compareKeys.filter(k => k !== b.dataset.remove); renderDetail(activeKey); renderCompare(); }
});
$('clear-compare').addEventListener('click', () => { compareKeys = []; renderDetail(activeKey); renderCompare(); });
$('clear-selection').addEventListener('click', () => { compareKeys = []; renderDetail(activeKey); renderCompare(); $('handoff-note').textContent = '선택한 기업이 초기화되었습니다.'; });
$('to-backtest').addEventListener('click', () => {
  if (!compareKeys.length) return;
  try {
    localStorage.setItem('qlab-company-selection', JSON.stringify(compareKeys));
    localStorage.setItem('qlab-mkt', market);
  } catch (e) {
    $('handoff-note').textContent = '브라우저 저장 기능을 사용할 수 없어 종목을 전달하지 못했습니다.';
    return;
  }
  location.href = 'index.html#screener';
});

(async () => {
  try { market = localStorage.getItem('qlab-mkt') || 'us'; } catch (e) { market = 'us'; }
  await switchMarket(market);
})();
