const DB_NAME = 'shicang_library';
const DB_VERSION = 2;
let db;

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('数据库操作失败'));
  });
}
function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('数据库事务失败'));
    tx.onabort = () => reject(tx.error || new Error('数据库事务已中止'));
  });
}

export async function initDB() {
  if (!('indexedDB' in window)) throw new Error('当前浏览器不支持 IndexedDB，无法安全保存附件。');
  db = await new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('records')) {
        const s = d.createObjectStore('records', { keyPath: 'id' });
        s.createIndex('updatedAt', 'updatedAt');
        s.createIndex('type', 'type');
        s.createIndex('deletedAt', 'deletedAt');
      }
      if (!d.objectStoreNames.contains('assets')) d.createObjectStore('assets', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('categories')) d.createObjectStore('categories', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('tags')) d.createObjectStore('tags', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开本地数据库'));
    req.onblocked = () => reject(new Error('数据库升级被其他页面阻止，请关闭其他拾藏页面后重试。'));
  });
  db.onversionchange = () => db.close();
  return db;
}

export async function getAll(store) { return (await request(db.transaction(store, 'readonly').objectStore(store).getAll())) || []; }
export async function get(store, id) { return request(db.transaction(store, 'readonly').objectStore(store).get(id)); }
export async function put(store, value) {
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  await transactionDone(tx);
}
export async function putMany(store, values) {
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const value of values) os.put(value);
  await transactionDone(tx);
}
export async function remove(store, id) {
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(id);
  await transactionDone(tx);
}
export async function clearStore(store) {
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).clear();
  await transactionDone(tx);
}
export async function setMeta(key, value) { return put('meta', { key, value }); }
export async function getMeta(key, fallback = null) { const row = await get('meta', key); return row ? row.value : fallback; }

export async function commitImport(bundle) {
  const names = ['records', 'assets', 'categories', 'tags'];
  const tx = db.transaction(names, 'readwrite');
  try {
    for (const [store, values] of Object.entries(bundle)) {
      if (!names.includes(store)) throw new Error('导入包包含未知数据表');
      const os = tx.objectStore(store);
      for (const value of values) os.put(value);
    }
    await transactionDone(tx);
  } catch (error) {
    try { tx.abort(); } catch {}
    throw error;
  }
}

export async function removeUnreferencedAssets() {
  const [records, assets] = await Promise.all([getAll('records'), getAll('assets')]);
  const used = new Set(records.flatMap(r => r.assetIds || []));
  const orphanIds = assets.filter(a => !used.has(a.id)).map(a => a.id);
  if (orphanIds.length) {
    const tx = db.transaction('assets', 'readwrite');
    const os = tx.objectStore('assets');
    orphanIds.forEach(id => os.delete(id));
    await transactionDone(tx);
  }
  return orphanIds.length;
}
