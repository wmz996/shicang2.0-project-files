// 米仓 4.5 · 导入前的安全快照
//
// 「整库恢复」会先清空再写入，中途失败就会变成空库。所以这里在另一个
// IndexedDB（shicang_safety）里留一份上一轮的现场，失败时能整体倒回去。
// 快照按批搬运，不会把几百 MB 附件一次性读进内存。
import { getAll, getAllKeys, getBlobs, replaceStores, putBlobBatches } from './db.js';

const SAFETY_DB = 'shicang_safety';
const STORES = ['records', 'categories', 'tags', 'assets', 'meta', 'blobs'];
const META_KEY = 'snapshotMeta';
const BATCH = 8;

let sdb = null;

function openSafety() {
  if (sdb) return Promise.resolve(sdb);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SAFETY_DB, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('records')) d.createObjectStore('records', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('categories')) d.createObjectStore('categories', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('tags')) d.createObjectStore('tags', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('assets')) d.createObjectStore('assets', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');
    };
    req.onsuccess = () => { sdb = req.result; resolve(sdb); };
    req.onerror = () => reject(req.error || new Error('无法打开安全快照库'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('快照写入失败'));
    tx.onabort = () => reject(tx.error || new Error('快照写入中止'));
  });
}

async function writeAll(db, store, rows) {
  if (!rows.length) return;
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const row of rows) {
    if (store === 'blobs') os.put(row.value, row.key);
    else os.put(row);
  }
  await txDone(tx);
}

async function readAll(db, store) {
  return new Promise((resolve, reject) => {
    const r = db.transaction(store, 'readonly').objectStore(store).getAll();
    r.onsuccess = () => resolve(r.result || []);
    r.onerror = () => reject(r.error);
  });
}

export async function snapshotInfo() {
  try {
    const db = await openSafety();
    const row = await new Promise((resolve, reject) => {
      const r = db.transaction('meta', 'readonly').objectStore('meta').get(META_KEY);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return row ? row.value : null;
  } catch {
    return null;
  }
}

/**
 * 把当前库整体复制到快照库。空间不够时会抛错，调用方应据此拒绝「整库恢复」。
 */
export async function takeSnapshot(label = '导入前') {
  const db = await openSafety();
  const clear = db.transaction(STORES, 'readwrite');
  for (const store of STORES) clear.objectStore(store).clear();
  await txDone(clear);

  const [records, categories, tags, assets, meta] = await Promise.all([
    getAll('records'), getAll('categories'), getAll('tags'), getAll('assets'), getAll('meta'),
  ]);
  await writeAll(db, 'records', records);
  await writeAll(db, 'categories', categories);
  await writeAll(db, 'tags', tags);
  await writeAll(db, 'assets', assets);
  await writeAll(db, 'meta', meta.filter(row => row && row.key !== META_KEY));

  let keys = [];
  try { keys = await getAllKeys('blobs'); } catch { keys = []; }
  for (let i = 0; i < keys.length; i += BATCH) {
    const map = await getBlobs(keys.slice(i, i + BATCH));
    const rows = [...map.entries()].map(([key, value]) => ({ key, value }));
    await writeAll(db, 'blobs', rows);
  }

  const info = {
    at: new Date().toISOString(),
    label,
    counts: { records: records.length, assets: assets.length, blobs: keys.length, categories: categories.length, tags: tags.length },
  };
  await writeAll(db, 'meta', [{ key: META_KEY, value: info }]);
  return info;
}

/** 用快照覆盖当前库。只在导入失败或用户主动回滚时调用。 */
export async function restoreSnapshot() {
  const db = await openSafety();
  const info = await snapshotInfo();
  if (!info) throw new Error('没有可用的导入前快照');

  const [records, categories, tags, assets, meta] = await Promise.all([
    readAll(db, 'records'), readAll(db, 'categories'), readAll(db, 'tags'), readAll(db, 'assets'),
    readAll(db, 'meta'),
  ]);
  await replaceStores({
    records, categories, tags, assets,
    meta: meta.filter(row => row.key !== META_KEY),
  });

  const keys = await new Promise((resolve, reject) => {
    const r = db.transaction('blobs', 'readonly').objectStore('blobs').getAllKeys();
    r.onsuccess = () => resolve(r.result || []);
    r.onerror = () => reject(r.error);
  });
  for (let i = 0; i < keys.length; i += BATCH) {
    const slice = keys.slice(i, i + BATCH);
    const rows = [];
    for (const key of slice) {
      const blob = await new Promise((resolve, reject) => {
        const r = db.transaction('blobs', 'readonly').objectStore('blobs').get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      if (blob) rows.push([key, blob]);
    }
    await putBlobBatches(rows);
  }
  return info;
}

export async function dropSnapshot() {
  try {
    const db = await openSafety();
    const tx = db.transaction(STORES, 'readwrite');
    for (const store of STORES) tx.objectStore(store).clear();
    await txDone(tx);
    return true;
  } catch {
    return false;
  }
}
