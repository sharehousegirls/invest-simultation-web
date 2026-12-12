// ChatGPT: 저장한 필터의 저장·불러오기·삭제 회귀 테스트
import assert from 'node:assert/strict';
import { readSavedFilters, saveNamedFilter, deleteNamedFilter, getNamedFilter } from '../js/filter-storage.js';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
  };
}

const storage = memoryStorage();
assert.deepEqual(readSavedFilters(storage), {});
assert.equal(saveNamedFilter('저PER 우량주', { per: '0', quality: '2', sector: 'KOSPI' }, storage).ok, true);
assert.equal(saveNamedFilter('고ROE', { roe: '3' }, storage).ok, true);
assert.deepEqual(getNamedFilter('저PER 우량주', storage), { per: '0', quality: '2', sector: 'KOSPI' });
assert.deepEqual(Object.keys(readSavedFilters(storage)).sort(), ['고ROE', '저PER 우량주'].sort());

// 불러온 이름을 유지해 같은 항목을 삭제하는 흐름을 검증한다.
const selectedName = '저PER 우량주';
assert.ok(getNamedFilter(selectedName, storage));
assert.equal(deleteNamedFilter(selectedName, storage).ok, true);
assert.equal(getNamedFilter(selectedName, storage), null);
assert.deepEqual(getNamedFilter('고ROE', storage), { roe: '3' });

assert.equal(deleteNamedFilter('', storage).ok, false);
assert.equal(deleteNamedFilter('없는 필터', storage).ok, false);
assert.equal(saveNamedFilter('  ', {}, storage).reason, 'empty-name');
assert.deepEqual(readSavedFilters(memoryStorage({ 'qlab-filters': '{bad json' })), {});
assert.deepEqual(readSavedFilters(memoryStorage({ 'qlab-filters': '[]' })), {});

const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('quota'); } };
assert.equal(saveNamedFilter('실패', { per: '0' }, blocked).reason, 'storage-unavailable');
assert.equal(deleteNamedFilter('실패', blocked).ok, false);
console.log('saved filter storage tests passed');
