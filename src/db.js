// 米仓 4.0 · IndexedDB 访问层
// 关键设计：附件元数据（assets）与二进制（blobs）分库存储。
// 列表页只读元数据，绝不把全部图片/视频二进制读进内存。
import { DB_NAME } from './model.js';

const DB_VERSION = 3;
let db = null;

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('数据库操作失败'));
  });
}
function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('数据库事务失败'));
    tx.onabort = () => reject(tx.error || new Error('数据库事务已中止'));
  });
}

export async function initDB() {
  if (!('indexedDB' in window)) throw new Error('当前浏览器不支持 IndexedDB，无法安全保存附件。');
  if (db) return db;
  db = await new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = event => {
      const d = req.result;
      const old = event.oldVersion || 0;

      if (!d.objectStoreNames.contains('records')) {
        const s = d.createObjectStore('records', { keyPath: 'id' });
        s.createIndex('updatedAt', 'updatedAt');
        s.createIndex('type', 'type');
        s.createIndex('deletedAt', 'deletedAt');
      }
      if (!d.objectStoreNames.contains('categories')) d.createObjectStore('categories', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('tags')) d.createObjectStore('tags', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
      if (!d.objectStoreNames.contains('assets')) d.createObjectStore('assets', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs');

      // v2 → v3：旧版把 blob 塞在 assets 行里，读取时会把所有附件拉进内存。
      // 升级时把二进制搬到独立的 blobs 存储，assets 只保留轻量元数据。
      if (old > 0 && old < 3) {
        const tx = req.transaction;
        const assets = tx.objectStore('assets');
        const blobs = tx.objectStore('blobs');
        assets.openCursor().onsuccess = ev => {
          const cursor = ev.target.result;
          if (!cursor) return;
          const value = cursor.value;
          let changed = false;
          if (value.blob instanceof Blob) {
            blobs.put(value.blob, value.id);
            delete value.blob;
            changed = true;
          }
          if (value.thumbnailBlob instanceof Blob) {
            blobs.put(value.thumbnailBlob, `thumb:${value.id}`);
            value.hasThumb = true;
            delete value.thumbnailBlob;
            changed = true;
          }
          if (changed) cursor.update(value);
          cursor.continue();
        };
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开本地数据库'));
    req.onblocked = () => reject(new Error('数据库升级被其他页面阻止。请关闭其它米仓页面后重试。'));
  });
  db.onversionchange = () => { db.close(); db = null; };
  return db;
}

export const getAll = async store => (await request(db.transaction(store, 'readonly').objectStore(store).getAll())) || [];
export const get = (store, id) => request(db.transaction(store, 'readonly').objectStore(store).get(id));
export async function getAllKeys(store) {
  return (await request(db.transaction(store, 'readonly').objectStore(store).getAllKeys())) || [];
}

export async function put(store, value) {
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  await done(tx);
}
export async function putMany(store, values) {
  if (!values.length) return;
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const value of values) os.put(value);
  await done(tx);
}
export async function remove(store, id) {
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(id);
  await done(tx);
}
export async function removeMany(store, ids) {
  if (!ids.length) return;
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const id of ids) os.delete(id);
  await done(tx);
}
export async function clearStore(store) {
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).clear();
  await done(tx);
}

// meta
export async function setMeta(key, value) { return put('meta', { key, value }); }
export async function getMeta(key, fallback = null) {
  if (!db) return fallback;
  const row = await get('meta', key);
  return row ? row.value : fallback;
}

// blobs
export async function putBlob(id, blob) {
  const tx = db.transaction('blobs', 'readwrite');
  tx.objectStore('blobs').put(blob, id);
  await done(tx);
}
export async function getBlob(id) {
  if (!id) return null;
  return request(db.transaction('blobs', 'readonly').objectStore('blobs').get(id));
}
export async function getBlobs(ids) {
  if (!ids.length) return new Map();
  const tx = db.transaction('blobs', 'readonly');
  const os = tx.objectStore('blobs');
  const out = new Map();
  await Promise.all(ids.map(id => new Promise((resolve, reject) => {
    const r = os.get(id);
    r.onsuccess = () => { if (r.result) out.set(id, r.result); resolve(); };
    r.onerror = () => reject(r.error);
  })));
  return out;
}
export async function deleteBlobs(ids) {
  if (!ids.length) return;
  const tx = db.transaction('blobs', 'readwrite');
  const os = tx.objectStore('blobs');
  for (const id of ids) { os.delete(id); os.delete(`thumb:${id}`); }
  await done(tx);
}

export async function getAsset(id) { return get('assets', id); }
export async function getAllAssets() { return getAll('assets'); }

// 导入写入。返回实际写过的键，失败时调用方可以用 undoImport 撤回。
// 记录/分类/标签/附件元数据都是一个事务（体积小）；二进制分批写，
// 因为一次写几百 MB 容易触发浏览器配额或内存问题。
export async function commitImport(bundle, { onBlobBatch = null } = {}) {
  const written = { records: [], assets: [], categories: [], tags: [], blobs: [] };
  const stores = ['records', 'assets', 'categories', 'tags'];
  for (const store of stores) {
    const values = bundle[store] || [];
    if (!values.length) continue;
    const tx = db.transaction(store, 'readwrite');
    const os = tx.objectStore(store);
    for (const value of values) {
      os.put(value);
      written[store].push(value.id);
    }
    await done(tx);
  }
  const blobs = bundle.blobs instanceof Map ? [...bundle.blobs.entries()] : [];
  for (let i = 0; i < blobs.length; i += 50) {
    const slice = blobs.slice(i, i + 50);
    const tx = db.transaction('blobs', 'readwrite');
    const os = tx.objectStore('blobs');
    for (const [id, blob] of slice) {
      os.put(blob, id);
      written.blobs.push(id);
    }
    await done(tx);
    if (onBlobBatch) onBlobBatch(Math.min(i + 50, blobs.length), blobs.length);
  }
  return written;
}

export async function undoImport(written) {
  if (!written) return;
  const pairs = [['records', written.records], ['assets', written.assets], ['categories', written.categories], ['tags', written.tags]];
  for (const [store, ids] of pairs) {
    if (ids && ids.length) await removeMany(store, ids);
  }
  if (written.blobs && written.blobs.length) await deleteBlobs(written.blobs);
}

// 整库替换：清空所有存储再写入。只在「整库恢复 / 回滚」时使用，
// 调用前必须有安全快照，否则失败就没有退路。
export async function replaceStores({ records = [], categories = [], tags = [], assets = [], meta = [] } = {}) {
  const tx = db.transaction(['records', 'categories', 'tags', 'assets', 'meta', 'blobs'], 'readwrite');
  for (const store of ['records', 'categories', 'tags', 'assets', 'meta', 'blobs']) tx.objectStore(store).clear();
  for (const row of records) tx.objectStore('records').put(row);
  for (const row of categories) tx.objectStore('categories').put(row);
  for (const row of tags) tx.objectStore('tags').put(row);
  for (const row of assets) tx.objectStore('assets').put(row);
  for (const row of meta) tx.objectStore('meta').put(row);
  await done(tx);
}

export async function putBlobBatches(pairs) {
  for (let i = 0; i < pairs.length; i += 20) {
    const tx = db.transaction('blobs', 'readwrite');
    const os = tx.objectStore('blobs');
    for (const [key, blob] of pairs.slice(i, i + 20)) os.put(blob, key);
    await done(tx);
  }
}

// 清掉没有被任何记录引用的附件（含缩略图），谨慎调用。
export async function removeUnreferencedAssets() {
  const [records, assets] = await Promise.all([getAll('records'), getAll('assets')]);
  const used = new Set(records.flatMap(r => r.assetIds || []));
  const orphans = assets.filter(a => !used.has(a.id)).map(a => a.id);
  if (orphans.length) {
    await removeMany('assets', orphans);
    await deleteBlobs(orphans);
  }
  return orphans.length;
}

export async function storageEstimate() {
  if (!navigator.storage?.estimate) return null;
  try { return await navigator.storage.estimate(); } catch { return null; }
}
