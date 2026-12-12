// CSV 내보내기: Excel, Google Sheets, 한셀에서 공통으로 가져올 수 있는 UTF-8 CSV
const FACTOR_HEADERS = ['가치', '성장', '수익성', '안정성', '모멘텀', '배당'];

function csvCell(value) {
  if (value == null || value === '') return '""';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '""';
  let text = String(value);
  // CSV 수식 삽입 방지: 외부 문자열이 스프레드시트 수식으로 실행되지 않게 한다.
  if (/^[\s]*[=+@-]/.test(text) || /^[\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

export function buildSavedFilterCsv({
  name, market, date, universe, filters = [], weights = [],
  rows = [], factorLabels = FACTOR_HEADERS,
}) {
  const data = [
    ['필터 내보내기', '값'],
    ['필터 이름', name],
    ['시장', market],
    ['평가 기준월', date],
    ['대상 종목 범위', universe],
    ['점수 비중', ''],
    ...weights.map(([label, value]) => [label, value]),
    ['적용 필터', ''],
    ...(filters.length ? filters : [['적용 조건', '없음']]),
    [],
    ['통과 종목', '종목코드', '종목명', '종합점수', ...factorLabels],
    ...rows.map((row, index) => [
      index + 1, row.ticker, row.company, row.score, ...(row.factors || []),
    ]),
  ];
  return '\uFEFF' + data.map(row => row.map(csvCell).join(',')).join('\r\n');
}
