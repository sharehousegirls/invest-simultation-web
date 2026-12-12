// ChatGPT: 브라우저에 저장하는 종목 필터의 읽기·쓰기·삭제 기능
const STORAGE_KEY = 'qlab-filters';

function getStorage(storage) {
  return storage ?? globalThis.localStorage;
}

export function readSavedFilters(storage) {
  try {
    const value = JSON.parse(getStorage(storage).getItem(STORAGE_KEY) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function writeSavedFilters(filters, storage) {
  try {
    getStorage(storage).setItem(STORAGE_KEY, JSON.stringify(filters));
    return true;
  } catch {
    return false;
  }
}

export function saveNamedFilter(name, filters, storage) {
  const key = String(name || '').trim();
  if (!key) return { ok: false, reason: 'empty-name' };
  const all = readSavedFilters(storage);
  all[key] = { ...(filters || {}) };
  return writeSavedFilters(all, storage)
    ? { ok: true, filters: all }
    : { ok: false, reason: 'storage-unavailable' };
}

export function deleteNamedFilter(name, storage) {
  const key = String(name || '');
  const all = readSavedFilters(storage);
  if (!key || !Object.prototype.hasOwnProperty.call(all, key)) {
    return { ok: false, reason: 'not-found', filters: all };
  }
  delete all[key];
  return writeSavedFilters(all, storage)
    ? { ok: true, filters: all }
    : { ok: false, reason: 'storage-unavailable', filters: all };
}

export function getNamedFilter(name, storage) {
  if (!name) return null;
  const value = readSavedFilters(storage)[name];
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : null;
}
