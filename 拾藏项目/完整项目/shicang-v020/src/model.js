export const FORMAT_VERSION = 2;
export const APP_VERSION = '0.2.0';
export const TYPES = {
  image: { label: '图片组', short: '图片', icon: '▧' },
  video: { label: '视频', short: '视频', icon: '▶' },
  web: { label: '网址', short: '网址', icon: '↗' },
  text: { label: '文本', short: '文本', icon: '文' },
};
export const STATUS = [
  ['record','仅记录'],['triage','待整理'],['archived','已归档'],['broken','链接失效'],['duplicate','重复']
];
export const RIGHTS = [
  ['unmarked','未标注'],['official','官方 / 正版'],['licensed','已授权'],['unclear','来源不明'],['suspected','疑似盗版']
];
export const uid = () => crypto.randomUUID ? crypto.randomUUID() : `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,12)}`;
export const now = () => new Date().toISOString();
export const cleanText = (value, max = 10000) => String(value ?? '').trim().slice(0, max);
export function safeHttpUrl(value) { try { const u = new URL(String(value).trim()); return ['http:','https:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } }
export function newRecord(type='image') { const t=now(); return { id:uid(),type,title:'',author:'',source:'',categoryId:null,tagIds:[],note:'',links:[],assetIds:[],coverAssetId:null,content:{series:'',foundAt:new Date().toISOString().slice(0,10),status:'triage',rating:0,localPath:'',rights:'unmarked',imageCount:null,videoCount:null,quantityNote:'',subjects:[],textContent:''},createdAt:t,updatedAt:t,deletedAt:null,schemaVersion:FORMAT_VERSION }; }
export function normalizeRecord(raw={}) { const base=newRecord(TYPES[raw.type]?raw.type:'web');const r={...base,...raw};r.id=cleanText(raw.id,128)||base.id;r.type=Object.hasOwn(TYPES,r.type)?r.type:'web';r.title=cleanText(r.title,180)||'未命名收藏';r.author=cleanText(r.author,120);r.source=cleanText(r.source,120);r.note=cleanText(r.note,10000);r.categoryId=r.categoryId||null;r.tagIds=[...new Set(Array.isArray(r.tagIds)?r.tagIds.filter(x=>typeof x==='string'):[])];r.assetIds=[...new Set(Array.isArray(r.assetIds)?r.assetIds.filter(x=>typeof x==='string'):[])];r.coverAssetId=r.coverAssetId||r.assetIds[0]||null;r.links=(Array.isArray(r.links)?r.links:[r.links]).map(safeHttpUrl).filter(Boolean);r.content={...base.content,...(r.content&&typeof r.content==='object'?r.content:{})};r.content.rating=Math.max(0,Math.min(5,Number(r.content.rating)||0));r.content.status=STATUS.some(x=>x[0]===r.content.status)?r.content.status:'record';r.content.rights=RIGHTS.some(x=>x[0]===r.content.rights)?r.content.rights:'unmarked';r.content.subjects=Array.isArray(r.content.subjects)?r.content.subjects:[];r.createdAt=r.createdAt||base.createdAt;r.updatedAt=r.updatedAt||r.createdAt;r.deletedAt=r.deletedAt||null;r.schemaVersion=FORMAT_VERSION;return r; }
export function normalizeCategory(raw={}) { return {id:raw.id||uid(),name:cleanText(raw.name,80),parentId:raw.parentId||null,sortOrder:Number(raw.sortOrder)||0,createdAt:raw.createdAt||now(),updatedAt:raw.updatedAt||now()}; }
export function normalizeTag(raw={}) { return {id:raw.id||uid(),name:cleanText(raw.name,80),group:cleanText(raw.group,80)||'未分组',createdAt:raw.createdAt||now(),updatedAt:raw.updatedAt||now()}; }
export function normalizeAsset(raw={}) { return {id:raw.id||uid(),name:cleanText(raw.name,240)||'attachment',mime:cleanText(raw.mime,120)||'application/octet-stream',size:Number(raw.size)||0,sha256:raw.sha256||null,createdAt:raw.createdAt||now(),blob:raw.blob||null,thumbnailBlob:raw.thumbnailBlob||null}; }
export function formatSize(n) { if(n<1024)return `${n} B`;if(n<1048576)return `${(n/1024).toFixed(1)} KB`;if(n<1073741824)return `${(n/1048576).toFixed(1)} MB`;return `${(n/1073741824).toFixed(2)} GB`; }
export function dateLabel(s) { if(!s)return '';const d=new Date(s);return Number.isNaN(+d)?'':`${d.getFullYear()}.${String(d.getMonth()+1).padStart(2,'0')}.${String(d.getDate()).padStart(2,'0')}`; }

/** Return a full category path while tolerating missing parents and malformed cycles. */
export function categoryPath(categories, categoryId) {
  const byId = new Map(categories.map(c => [c.id, c]));
  const parts = [];
  const seen = new Set();
  let current = byId.get(categoryId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.name) parts.push(current.name);
    current = current.parentId ? byId.get(current.parentId) : null;
  }
  return parts.reverse().join(' / ');
}

/** Return a category and all descendants, without looping on malformed trees. */
export function categoryDescendantIds(categories, categoryId) {
  const children = new Map();
  for (const c of categories) {
    if (!children.has(c.parentId || null)) children.set(c.parentId || null, []);
    children.get(c.parentId || null).push(c.id);
  }
  const found = new Set();
  const pending = [categoryId];
  while (pending.length) {
    const id = pending.pop();
    if (!id || found.has(id)) continue;
    found.add(id);
    for (const childId of children.get(id) || []) pending.push(childId);
  }
  return found;
}

export function canMoveCategory(categories, categoryId, newParentId) {
  if (newParentId == null || newParentId === '') return true;
  if (newParentId === categoryId) return false;
  if (!categories.some(c => c.id === newParentId)) return false;
  return !categoryDescendantIds(categories, categoryId).has(newParentId);
}
