import assert from 'node:assert/strict';
import { buildSavedFilterCsv } from '../js/filter-export.js';

const csv = buildSavedFilterCsv({
  name: '저PER 우량주', market: '한국', date: '2026-12', universe: '코스피+코스닥 전체',
  filters: [['업종', '전기·전자'], ['종합점수', '70점 이상']],
  weights: [['가치', 2], ['성장', 1]],
  factorLabels: ['가치', '성장'],
  rows: [{ ticker: '005930', company: '삼성전자', score: 82.5, factors: [90, 75] }],
});
assert.ok(csv.startsWith('\uFEFF'));
assert.ok(csv.includes('"필터 이름","저PER 우량주"'));
assert.ok(csv.includes('"005930","삼성전자",82.5,90,75'));
assert.ok(csv.includes('"업종","전기·전자"'));
assert.ok(csv.includes('\r\n'));

const protectedCsv = buildSavedFilterCsv({ name: '=HYPERLINK("https://example.com")', rows: [] });
assert.ok(protectedCsv.includes("'=HYPERLINK"));
assert.ok(!protectedCsv.includes(',"=HYPERLINK'));
console.log('saved filter export tests passed');
