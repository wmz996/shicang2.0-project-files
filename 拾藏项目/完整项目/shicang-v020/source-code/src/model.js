export const FORMAT_VERSION = 3;
export const APP_VERSION = '0.3.0';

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
export const FIELD_TYPES = ['text','textarea','number','date','select','boolean'];
export const uid = () => crypto.randomUUID ? crypto.randomUUID() : `mc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,12)}`;
export const now = () => new Date().toISOString();
export const cleanText = (value, max = 10000) => String(value ?? '').trim().slice(0, max);
export function safeHttpUrl(value) {
  try { const u = new URL(String(value).trim()); return ['http:','https:'].includes(u.protocol) ? u.href : ''; }
  catch { return ''; }
}

export function newRecord(type='image') {
  const t=now();
  return {
    id:uid(), type, title:'', author:'', source:'', categoryId:null, tagIds:[],
    note:'', links:[], assetIds:[], coverAssetId:null, customFields:{},
    content:{
      series:'',foundAt:new Date().toISOString().slice(0,10),status:'triage',
      rating:0,localPath:'',rights:'unmarked',imageCount:null,videoCount:null,
      quantityNote:'',subjects:[],textContent:''
    },
    createdAt:t,updatedAt:t,deletedAt:null,revision:1,schemaVersion:FORMAT_VERSION
  };
}

export function normalizeRecord(raw={}) {
  const base=newRecord(TYPES[raw.type]?raw.type:'web');
  const r={...base,...raw};
  r.id=cleanText(raw.id,128)||base.id;
  r.type=Object.hasOwn(TYPES,r.type)?r.type:'web';
  r.title=cleanText(r.title,180)||'未命名收藏';
  r.author=cleanText(r.author,120); r.source=cleanText(r.source,120);
  r.note=cleanText(r.note,10000); r.categoryId=r.categoryId||null;
  r.tagIds=[...new Set(Array.isArray(r.tagIds)?r.tagIds.filter(x=>typeof x==='string'):[])];
  r.assetIds=[...new Set(Array.isArray(r.assetIds)?r.assetIds.filter(x=>typeof x==='string'):[])];
  r.coverAssetId=r.coverAssetId||r.assetIds[0]||null;
  r.links=(Array.isArray(r.links)?r.links:[r.links]).map(safeHttpUrl).filter(Boolean);
  r.content={...base.content,...(r.content&&typeof r.content==='object'?r.content:{})};
  r.content.rating=Math.max(0,Math.min(5,Number(r.content.rating)||0));
  r.content.status=STATUS.some(x=>x[0]===r.content.status)?r.content.status:'record';
  r.content.rights=RIGHTS.some(x=>x[0]===r.content.rights)?r.content.rights:'unmarked';
  r.content.subjects=Array.isArray(r.content.subjects)?r.content.subjects:[];
  r.customFields=r.customFields&&typeof r.customFields==='object'&&!Array.isArray(r.customFields)?r.customFields:{};
  r.createdAt=r.createdAt||base.createdAt; r.updatedAt=r.updatedAt||r.createdAt;
  r.deletedAt=r.deletedAt||null;
  r.revision=Math.max(1,Number(r.revision)||1);
  r.schemaVersion=FORMAT_VERSION;
  return r;
}

export function normalizeCategory(raw={}) {
  return {
    id:raw.id||uid(),name:cleanText(raw.name,80),parentId:raw.parentId||null,
    sortOrder:Number(raw.sortOrder)||0,createdAt:raw.createdAt||now(),
    updatedAt:raw.updatedAt||now(),revision:Math.max(1,Number(raw.revision)||1),
    deletedAt:raw.deletedAt||null
  };
}
export function normalizeTag(raw={}) {
  return {
    id:raw.id||uid(),name:cleanText(raw.name,80),group:cleanText(raw.group,80)||'未分组',
    createdAt:raw.createdAt||now(),updatedAt:raw.updatedAt||now(),
    revision:Math.max(1,Number(raw.revision)||1),deletedAt:raw.deletedAt||null
  };
}
export function normalizeAsset(raw={}) {
  return {
    id:raw.id||uid(),name:cleanText(raw.name,240)||'attachment',
    mime:cleanText(raw.mime,120)||'application/octet-stream',size:Number(raw.size)||0,
    sha256:raw.sha256||null,createdAt:raw.createdAt||now(),blob:raw.blob||null,
    thumbnailBlob:raw.thumbnailBlob||null,thumbnailAssetId:raw.thumbnailAssetId||null
  };
}
export function normalizeFieldDefinition(raw={}) {
  const key=cleanText(raw.key,64).replace(/[^a-zA-Z0-9_-]/g,'');
  const type=FIELD_TYPES.includes(raw.type)?raw.type:'text';
  return {
    id:cleanText(raw.id,128)||uid(),key:key||uid().replace(/-/g,'').slice(0,12),
    label:cleanText(raw.label,80)||'未命名字段',type,
    enabled:raw.enabled!==false,visible:raw.visible!==false,
    required:raw.required===true,order:Number.isFinite(Number(raw.order))?Number(raw.order):0,
    options:Array.isArray(raw.options)?raw.options.map(x=>cleanText(x,100)).filter(Boolean).slice(0,100):[],
    createdAt:raw.createdAt||now(),updatedAt:raw.updatedAt||now()
  };
}
export function normalizeSavedView(raw={}) {
  const filters=raw.filters&&typeof raw.filters==='object'?raw.filters:{};
  return {
    id:cleanText(raw.id,128)||uid(),name:cleanText(raw.name,60)||'未命名视图',
    slot:Math.max(0,Math.min(5,Number(raw.slot)||0)),
    icon:cleanText(raw.icon,12)||'⌕',
    filters:{
      type:TYPES[filters.type]?filters.type:'all',
      categoryId:cleanText(filters.categoryId,128)||'',
      status:cleanText(filters.status,32)||'',
      rights:cleanText(filters.rights,32)||'',
      tagIds:Array.isArray(filters.tagIds)?filters.tagIds.filter(x=>typeof x==='string').slice(0,30):[],
      query:cleanText(filters.query,120)
    },
    sort:['updated','created','title','rating'].includes(raw.sort)?raw.sort:'updated',
    density:['large','medium','small'].includes(raw.density)?raw.density:'medium',
    createdAt:raw.createdAt||now(),updatedAt:raw.updatedAt||now()
  };
}
export function normalizeSyncMeta(raw={}) {
  return {
    key:'device',deviceId:cleanText(raw.deviceId,128)||uid(),
    createdAt:raw.createdAt||now(),lastSyncedAt:raw.lastSyncedAt||null,
    lastSequence:Math.max(0,Number(raw.lastSequence)||0)
  };
}
export function formatSize(n) {
  if(n<1024)return `${n} B`;
  if(n<1048576)return `${(n/1024).toFixed(1)} KB`;
  if(n<1073741824)return `${(n/1048576).toFixed(1)} MB`;
  return `${(n/1073741824).toFixed(2)} GB`;
}
export function dateLabel(s) {
  if(!s)return '';const d=new Date(s);
  return Number.isNaN(+d)?'':`${d.getFullYear()}.${String(d.getMonth()+1).padStart(2,'0')}.${String(d.getDate()).padStart(2,'0')}`;
}

/** Return a full category path while tolerating missing parents and malformed cycles. */
export function categoryPath(categories, categoryId) {
  const byId = new Map(categories.map(c => [c.id, c]));
  const parts = [], seen = new Set(); let current = byId.get(categoryId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id); if (current.name) parts.push(current.name);
    current = current.parentId ? byId.get(current.parentId) : null;
  }
  return parts.reverse().join(' / ');
}
export function categoryDescendantIds(categories, categoryId) {
  const children = new Map();
  for (const c of categories) {
    const parent=c.parentId||null;
    if (!children.has(parent)) children.set(parent,[]);
    children.get(parent).push(c.id);
  }
  const found=new Set(),pending=[categoryId];
  while(pending.length){const id=pending.pop();if(!id||found.has(id))continue;found.add(id);for(const child of children.get(id)||[])pending.push(child);}
  return found;
}
export function canMoveCategory(categories, categoryId, newParentId) {
  if(newParentId==null||newParentId==='')return true;
  if(newParentId===categoryId||!categories.some(c=>c.id===newParentId))return false;
  return !categoryDescendantIds(categories,categoryId).has(newParentId);
}
