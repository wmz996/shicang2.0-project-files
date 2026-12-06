import { validateBackupBundle } from './services/backup-validation.js';
const DEFAULT_DB_NAME = 'micang_library';
const DB_VERSION = 3;
const ACTIVE_DB_KEY = 'micang-active-database';
let db;
let activeDbName = DEFAULT_DB_NAME;

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error||new Error('数据库操作失败'));
  });
}
function transactionDone(tx) {
  return new Promise((resolve,reject)=>{
    tx.oncomplete=()=>resolve();
    tx.onerror=()=>reject(tx.error||new Error('数据库事务失败'));
    tx.onabort=()=>reject(tx.error||new Error('数据库事务已中止'));
  });
}
function openDatabase(name) {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open(name,DB_VERSION);
    req.onupgradeneeded=()=>{
      const d=req.result;
      if(!d.objectStoreNames.contains('records')){
        const s=d.createObjectStore('records',{keyPath:'id'});
        s.createIndex('updatedAt','updatedAt');s.createIndex('type','type');s.createIndex('deletedAt','deletedAt');
      }
      if(!d.objectStoreNames.contains('assets'))d.createObjectStore('assets',{keyPath:'id'});
      if(!d.objectStoreNames.contains('categories'))d.createObjectStore('categories',{keyPath:'id'});
      if(!d.objectStoreNames.contains('tags'))d.createObjectStore('tags',{keyPath:'id'});
      if(!d.objectStoreNames.contains('meta'))d.createObjectStore('meta',{keyPath:'key'});
      if(!d.objectStoreNames.contains('fieldDefinitions'))d.createObjectStore('fieldDefinitions',{keyPath:'id'});
      if(!d.objectStoreNames.contains('savedViews')){
        const s=d.createObjectStore('savedViews',{keyPath:'id'});
        s.createIndex('slot','slot',{unique:true});
      }
      if(!d.objectStoreNames.contains('syncMeta'))d.createObjectStore('syncMeta',{keyPath:'key'});
    };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error||new Error('无法打开本地数据库'));
    req.onblocked=()=>reject(new Error('数据库打开被其他页面阻止，请关闭其他米仓页面后重试。'));
  });
}

export async function initDB() {
  if(!('indexedDB' in globalThis))throw new Error('当前浏览器不支持 IndexedDB，无法安全保存附件。');
  let selected=DEFAULT_DB_NAME;
  try {
    const saved=localStorage.getItem(ACTIVE_DB_KEY);
    if(saved&&/^(micang_library|micang_import_[a-z0-9-]+)$/.test(saved))selected=saved;
  } catch {}
  db?.close();db=await openDatabase(selected);activeDbName=selected;
  db.onversionchange=()=>db.close();
  return db;
}

export async function getAll(store) {
  if(!db.objectStoreNames.contains(store))throw new Error(`数据库缺少数据表：${store}`);
  return (await request(db.transaction(store,'readonly').objectStore(store).getAll()))||[];
}
export async function get(store,id) { return request(db.transaction(store,'readonly').objectStore(store).get(id)); }
export async function put(store,value) {
  const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(value);await transactionDone(tx);
}
export async function putMany(store,values) {
  if(!values?.length)return;
  const tx=db.transaction(store,'readwrite'),os=tx.objectStore(store);
  for(const value of values)os.put(value);
  await transactionDone(tx);
}

/** Save a record and all of its newly added assets in one IndexedDB transaction. */
export async function putRecordWithAssets(record,assets=[],tags=[]) {
  const tx=db.transaction(['records','assets','tags'],'readwrite');
  try {
    const assetStore=tx.objectStore('assets');
    for(const asset of assets)assetStore.put(asset);
    const tagStore=tx.objectStore('tags');
    for(const tag of tags)tagStore.put(tag);
    tx.objectStore('records').put(record);
    await transactionDone(tx);
  } catch(error) {
    try{tx.abort();}catch{}
    throw error;
  }
}
export async function remove(store,id) {
  const tx=db.transaction(store,'readwrite');tx.objectStore(store).delete(id);await transactionDone(tx);
}
export async function clearStore(store) {
  const tx=db.transaction(store,'readwrite');tx.objectStore(store).clear();await transactionDone(tx);
}
export async function setMeta(key,value) { return put('meta',{key,value}); }
export async function getMeta(key,fallback=null) { const row=await get('meta',key);return row?row.value:fallback; }

/** Import a complete dataset into a separate database. The active database is untouched. */
export async function createStagingDatabase(bundle,onProgress=()=>{}) {
  validateBackupBundle(bundle, { requireAssetBlobs: true });
  const allowed=['records','assets','categories','tags','fieldDefinitions','savedViews','meta','syncMeta'];
  for(const key of Object.keys(bundle))if(!allowed.includes(key))throw new Error(`导入包包含未知数据表：${key}`);
  const name=`micang_import_${crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)}`;
  const staged=await openDatabase(name);
  const names=['records','assets','categories','tags','fieldDefinitions','savedViews','meta','syncMeta'];
  try {
    for(const store of names) {
      const values=bundle[store]||[];
      const batchSize=store==='assets'?8:100;
      for(let offset=0;offset<values.length;offset+=batchSize) {
        const tx=staged.transaction(store,'readwrite'),os=tx.objectStore(store);
        for(const value of values.slice(offset,offset+batchSize))os.put(value);
        await transactionDone(tx);
        onProgress({store,done:Math.min(offset+batchSize,values.length),total:values.length});
      }
    }
    const [records,assets,categories,tags]=await Promise.all(
      ['records','assets','categories','tags'].map(store=>request(staged.transaction(store,'readonly').objectStore(store).count()))
    );
    if(records!==(bundle.records||[]).length||assets!==(bundle.assets||[]).length||categories!==(bundle.categories||[]).length||tags!==(bundle.tags||[]).length)throw new Error('暂存数据库校验数量不一致');
    await transactionDone(staged.transaction('meta','readwrite'));
    staged.close();
    return {name,counts:{records,assets,categories,tags}};
  } catch(error) {
    staged.close();
    try{await deleteDatabase(name);}catch{}
    throw error;
  }
}

function deleteDatabase(name) {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.deleteDatabase(name);
    req.onsuccess=()=>resolve();
    req.onerror=()=>reject(req.error||new Error('清理暂存数据库失败'));
    req.onblocked=()=>reject(new Error('暂存数据库仍被占用，暂时无法清理'));
  });
}

/** Switch the active dataset only after the staging database has been fully written and checked. */
export async function activateStagingDatabase(name) {
  if(!/^micang_import_[a-z0-9-]+$/.test(name))throw new Error('暂存数据库标识无效');
  const next=await openDatabase(name);
  try{localStorage.setItem(ACTIVE_DB_KEY,name);}catch(error){next.close();throw new Error('浏览器无法保存当前资料库指针，未切换数据');}
  db?.close();db=next;activeDbName=name;db.onversionchange=()=>db.close();
  return name;
}
export async function discardStagingDatabase(name) {
  if(name===activeDbName)throw new Error('不能清理当前正在使用的资料库');
  if(!/^micang_import_[a-z0-9-]+$/.test(name))throw new Error('暂存数据库标识无效');
  await deleteDatabase(name);
}
export function getActiveDatabaseName(){return activeDbName;}

export async function commitImport(bundle) {
  const names=['records','assets','categories','tags','fieldDefinitions','savedViews','meta'];
  const stores=Object.keys(bundle).filter(name=>names.includes(name));
  if(Object.keys(bundle).some(name=>!names.includes(name)&&name!=='syncMeta'))throw new Error('导入包包含未知数据表');
  const tx=db.transaction([...stores,...(bundle.syncMeta?['syncMeta']:[])],'readwrite');
  try {
    for(const store of stores)for(const value of bundle[store]||[])tx.objectStore(store).put(value);
    if(bundle.syncMeta)for(const value of bundle.syncMeta)tx.objectStore('syncMeta').put(value);
    await transactionDone(tx);
  }catch(error){try{tx.abort();}catch{}throw error;}
}

export async function removeUnreferencedAssets() {
  const [records,assets]=await Promise.all([getAll('records'),getAll('assets')]);
  const used=new Set(records.flatMap(r=>[...(r.assetIds||[]),r.coverAssetId].filter(Boolean)));for(const a of assets)if(used.has(a.id)&&a.thumbnailAssetId)used.add(a.thumbnailAssetId);
  const orphanIds=assets.filter(a=>!used.has(a.id)).map(a=>a.id);
  if(orphanIds.length){const tx=db.transaction('assets','readwrite'),os=tx.objectStore('assets');orphanIds.forEach(id=>os.delete(id));await transactionDone(tx);}
  return orphanIds.length;
}
export function databaseInfo() {
  if(!db)return null;
  return {name:activeDbName,version:DB_VERSION,stores:[...db.objectStoreNames]};
}
