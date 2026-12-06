import { getAll, get, commitImport } from './db.js';
import { APP_VERSION, FORMAT_VERSION, uid, now, normalizeRecord, normalizeAsset, normalizeCategory, normalizeTag, safeHttpUrl } from './model.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const crcTable = (() => { const t = new Uint32Array(256); for (let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t; })();
function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return(c^0xffffffff)>>>0;}
function concat(parts){const size=parts.reduce((s,p)=>s+p.length,0);const out=new Uint8Array(size);let o=0;for(const p of parts){out.set(p,o);o+=p.length;}return out;}
export function zipStore(files){
  const locals=[],centrals=[];let offset=0;const d=new Date();const time=(d.getHours()<<11)|(d.getMinutes()<<5)|Math.floor(d.getSeconds()/2);const date=((Math.max(1980,d.getFullYear())-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate();
  for(const f of files){const name=enc.encode(f.name);const data=f.bytes instanceof Uint8Array?f.bytes:new Uint8Array(f.bytes);const crc=crc32(data);const lh=new Uint8Array(30+name.length);const lv=new DataView(lh.buffer);lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0x0800,true);lv.setUint16(8,0,true);lv.setUint16(10,time,true);lv.setUint16(12,date,true);lv.setUint32(14,crc,true);lv.setUint32(18,data.length,true);lv.setUint32(22,data.length,true);lv.setUint16(26,name.length,true);lh.set(name,30);locals.push(lh,data);
    const ch=new Uint8Array(46+name.length);const cv=new DataView(ch.buffer);cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x0800,true);cv.setUint16(10,0,true);cv.setUint16(12,time,true);cv.setUint16(14,date,true);cv.setUint32(16,crc,true);cv.setUint32(20,data.length,true);cv.setUint32(24,data.length,true);cv.setUint16(28,name.length,true);cv.setUint32(42,offset,true);ch.set(name,46);centrals.push(ch);offset+=lh.length+data.length;
  }
  const central=concat(centrals);const eocd=new Uint8Array(22);const ev=new DataView(eocd.buffer);ev.setUint32(0,0x06054b50,true);ev.setUint16(8,files.length,true);ev.setUint16(10,files.length,true);ev.setUint32(12,central.length,true);ev.setUint32(16,offset,true);return new Blob([...locals,central,eocd],{type:'application/zip'});
}
export async function unzip(buffer){
  if(ArrayBuffer.isView(buffer))buffer=buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength);
  const bytes=new Uint8Array(buffer);const dv=new DataView(buffer);let end=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-70000);i--){if(dv.getUint32(i,true)===0x06054b50){end=i;break;}}if(end<0)throw new Error('ZIP 文件结构无效');
  const count=dv.getUint16(end+10,true);if(count>100000)throw new Error('ZIP 文件条目过多');let p=dv.getUint32(end+16,true);const files=new Map();
  for(let n=0;n<count;n++){if(p+46>bytes.length||dv.getUint32(p,true)!==0x02014b50)throw new Error('ZIP 中央目录损坏');const method=dv.getUint16(p+10,true),compressed=dv.getUint32(p+20,true),nameLen=dv.getUint16(p+28,true),extraLen=dv.getUint16(p+30,true),commentLen=dv.getUint16(p+32,true),local=dv.getUint32(p+42,true);const name=dec.decode(bytes.subarray(p+46,p+46+nameLen));p+=46+nameLen+extraLen+commentLen;
    if(name.startsWith('/')||name.split('/').includes('..'))throw new Error('ZIP 中包含不安全路径');if(local+30>bytes.length||dv.getUint32(local,true)!==0x04034b50)throw new Error('ZIP 本地文件头损坏');const nl=dv.getUint16(local+26,true),el=dv.getUint16(local+28,true),start=local+30+nl+el;const raw=bytes.subarray(start,start+compressed);let out;
    if(method===0)out=raw.slice();else if(method===8&&'DecompressionStream'in window){const stream=new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));out=new Uint8Array(await new Response(stream).arrayBuffer());}else throw new Error(`不支持 ZIP 压缩方式：${method}`);
    files.set(name,out);
  }return files;
}
async function sha256(blobOrBytes){const data=blobOrBytes instanceof Blob?await blobOrBytes.arrayBuffer():blobOrBytes;const hash=await crypto.subtle.digest('SHA-256',data);return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('');}
function ext(name,mime){const byName=(String(name||'').match(/\.([a-z0-9]{1,8})$/i)||[])[1];if(byName)return byName.toLowerCase();return ({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov'})[mime]||'bin';}
function jsonBytes(value){return enc.encode(JSON.stringify(value,null,2));}

export async function exportBackup(onProgress=()=>{}){
  const [records,categories,tags,assets]=await Promise.all([getAll('records'),getAll('categories'),getAll('tags'),getAll('assets')]);
  const liveRecords=records;const assetIds=new Set(liveRecords.flatMap(r=>[...(r.assetIds||[]),r.coverAssetId].filter(Boolean)));for(const a of assets)if(assetIds.has(a.id)&&a.thumbnailAssetId)assetIds.add(a.thumbnailAssetId);const selected=assets.filter(a=>assetIds.has(a.id));const selectedBytes=selected.reduce((sum,a)=>sum+(a.size||a.blob?.size||0)+(a.thumbnailBlob?.size||0),0);if(selectedBytes>100*1024*1024)throw new Error('当前旧版备份引擎仍会将文件读入内存。为避免大文件造成浏览器崩溃，暂时限制在 100MB 以内；ZIP64 流式备份引擎完成后再开放大文件备份。');const files=[];const assetMeta=[];const checksums={};let total=0;
  for(let i=0;i<selected.length;i++){const a=selected[i];if(!a.blob)throw new Error(`附件 ${a.name} 缺少原始文件，无法完整导出`);const bytes=new Uint8Array(await a.blob.arrayBuffer());const path=`assets/${a.id}.${ext(a.name,a.mime)}`;const hash=await sha256(bytes);files.push({name:path,bytes});const meta={id:a.id,name:a.name,mime:a.mime,size:bytes.length,sha256:hash,createdAt:a.createdAt,thumbnailAssetId:a.thumbnailAssetId||null};if(a.thumbnailBlob){const thumbPath=`assets/${a.id}.thumbnail.jpg`;const thumbBytes=new Uint8Array(await a.thumbnailBlob.arrayBuffer());const thumbHash=await sha256(thumbBytes);files.push({name:thumbPath,bytes:thumbBytes});checksums[thumbPath]=thumbHash;meta.thumbnailPath=thumbPath;meta.thumbnailSha256=thumbHash;total+=thumbBytes.length;}assetMeta.push(meta);checksums[path]=hash;total+=bytes.length;onProgress({phase:'assets',done:i+1,total:selected.length});}
  const recordsOut=liveRecords.map(r=>({...r}));
  const manifest={format:'shicang-backup',formatVersion:FORMAT_VERSION,appVersion:APP_VERSION,createdAt:now(),counts:{records:recordsOut.length,assets:assetMeta.length,categories:categories.length,tags:tags.length},assetBytes:total};
  files.push({name:'manifest.json',bytes:jsonBytes(manifest)},{name:'records.json',bytes:jsonBytes(recordsOut)},{name:'assets.json',bytes:jsonBytes(assetMeta)},{name:'categories.json',bytes:jsonBytes(categories)},{name:'tags.json',bytes:jsonBytes(tags)},{name:'checksums.json',bytes:jsonBytes(checksums)},{name:'README.txt',bytes:enc.encode('拾藏备份包\n\n本压缩包包含 JSON 数据与原始附件。数据格式公开，可由其他程序读取。\n请勿手动修改 ID 或附件路径。\n')});
  onProgress({phase:'packing',done:0,total:1});const blob=zipStore(files);onProgress({phase:'packing',done:1,total:1});return blob;
}

function legacyConvert(oldItems,files){
  const categories=[],tags=[],records=[],assets=[];const catMap=new Map(),tagMap=new Map();
  const getCat=name=>{if(!name)return null;if(!catMap.has(name)){const c=normalizeCategory({name});catMap.set(name,c);categories.push(c);}return catMap.get(name).id;};
  const getTag=(name,group)=>{const key=`${group}\0${name}`;if(!tagMap.has(key)){const t=normalizeTag({name,group:group||'未分组'});tagMap.set(key,t);tags.push(t);}return tagMap.get(key).id;};
  for(const old of oldItems){const oldType=old.type||'other';let type=oldType==='image'?'image':oldType==='video'?'video':oldType==='text'?'text':'web';const assetIds=[];let coverAssetId=null;
    for(const a of old.assets||[]){const keys=[a.file,a.id?`images/${a.id}.${ext(a.name,a.mime)}`:null,a.id?`images/${a.id}.jpg`:null,a.id?`images/${a.id}.png`:null,a.id?`images/${a.id}.webp`:null].filter(Boolean);let bytes=null;for(const k of keys){if(files.has(k)){bytes=files.get(k);break;}}if(!bytes)continue;const id=uid(),mime=a.mime||'image/jpeg',name=a.name||`legacy-${id}.${ext('',mime)}`,blob=new Blob([bytes],{type:mime});assets.push(normalizeAsset({id,name,mime,size:bytes.length,blob}));assetIds.push(id);if(a.id===old.coverId)coverAssetId=id;}
    const oldTags=Array.isArray(old.tags)?old.tags:String(old.tags||'').split(/[,，\s]+/).filter(Boolean);const tagIds=oldTags.map(t=>getTag(t,(old.tagGroups||{})[t]||'未分组'));
    const links=[old.sourceUrl, ...(Array.isArray(old.urls)?old.urls:[])].map(safeHttpUrl).filter(Boolean);
    const note=[old.notes,old.series?`系列：${old.series}`:'',old.localPath?`原记录本地路径：${old.localPath}`:'',old.quantityNote?`数量备注：${old.quantityNote}`:''].filter(Boolean).join('\n');
    const oldStatus=old.status==='inbox'?'record':(['triage','archived','broken','duplicate'].includes(old.status)?old.status:'triage');const oldRights=old.rights==='unknown'?'unmarked':old.rights==='pirated'?'suspected':(['official','licensed','unclear','unmarked','suspected'].includes(old.rights)?old.rights:'unmarked');const r=normalizeRecord({id:old.id||uid(),type,title:old.title||'未命名收藏',author:old.creator||old.author||'',source:old.sourceName||old.source||'',categoryId:getCat(old.category||''),tagIds,note,links,assetIds,coverAssetId:coverAssetId||assetIds[0]||null,createdAt:old.createdAt,updatedAt:old.updatedAt,deletedAt:old.deletedAt||null,content:{legacyType:oldType,subjects:old.subjects||[],series:old.series||'',foundAt:old.foundAt||'',status:oldStatus,rights:oldRights,rating:old.rating||0,imageCount:old.imageCount??null,videoCount:old.videoCount??null,quantityNote:old.quantityNote||'',localPath:old.localPath||'',textContent:old.textContent||''}});records.push(r);
  }
  return {records,categories,tags,assets,legacy:true};
}

export async function prepareImport(file){
  const name=file.name.toLowerCase();let bundle;let report={legacy:false,notes:[],conflicts:[]};
  if(name.endsWith('.zip')){
    if(file.size>100*1024*1024)throw new Error('当前兼容导入器会将 ZIP 读入内存，暂时只接受 100MB 以内的旧版 ZIP。大文件分卷导入将在 ZIP64 恢复引擎中提供。');
    const files=await unzip(await file.arrayBuffer());
    if(files.has('manifest.json')&&files.has('records.json')){
      const manifest=JSON.parse(dec.decode(files.get('manifest.json')));if(manifest.format!=='shicang-backup')throw new Error('这不是拾藏备份包');if(Number(manifest.formatVersion)>FORMAT_VERSION)throw new Error('备份版本高于当前程序，请升级程序后再导入');
      const records=JSON.parse(dec.decode(files.get('records.json'))),assetMeta=JSON.parse(dec.decode(files.get('assets.json'))),categories=JSON.parse(dec.decode(files.get('categories.json'))),tags=JSON.parse(dec.decode(files.get('tags.json'))),checksums=files.has('checksums.json')?JSON.parse(dec.decode(files.get('checksums.json'))):{};const assets=[];
      for(const meta of assetMeta){const path=Object.keys(checksums).find(k=>k.startsWith(`assets/${meta.id}.`))||`assets/${meta.id}.${ext(meta.name,meta.mime)}`;const bytes=files.get(path);if(!bytes)throw new Error(`备份缺少附件：${meta.name}`);const actual=await sha256(bytes);if(checksums[path]&&actual!==checksums[path])throw new Error(`附件校验失败：${meta.name}`);let thumbnailBlob=null;if(meta.thumbnailPath){const thumb=files.get(meta.thumbnailPath);if(!thumb)throw new Error(`备份缺少缩略图：${meta.name}`);const thumbHash=await sha256(thumb);if(meta.thumbnailSha256&&thumbHash!==meta.thumbnailSha256)throw new Error(`缩略图校验失败：${meta.name}`);thumbnailBlob=new Blob([thumb],{type:'image/jpeg'});}assets.push(normalizeAsset({...meta,blob:new Blob([bytes],{type:meta.mime}),thumbnailBlob}));}
      bundle={records:records.map(normalizeRecord),categories:categories.map(normalizeCategory),tags:tags.map(normalizeTag),assets};
    }else if(files.has('collection.json')){const old=JSON.parse(dec.decode(files.get('collection.json')));bundle=legacyConvert(old.items||[],files);report.legacy=true;report.notes.push('识别为旧版收藏索引 ZIP。旧版不支持的视频文件附件若未被旧备份打包，无法从备份中恢复。');}
    else throw new Error('ZIP 中没有可识别的数据文件');
  }else if(name.endsWith('.json')){
    const doc=JSON.parse(await file.text());if(doc.format==='shicang-backup-json'||Array.isArray(doc.records)){bundle={records:(doc.records||[]).map(normalizeRecord),categories:(doc.categories||[]).map(normalizeCategory),tags:(doc.tags||[]).map(normalizeTag),assets:[]};report.notes.push('这是 JSON 数据导出，不包含原始附件。');}else if(Array.isArray(doc.items)){bundle=legacyConvert(doc.items,new Map());report.legacy=true;report.notes.push('识别为旧版 JSON；旧版附件不在 JSON 中，图片和视频文件无法恢复。');}else throw new Error('JSON 数据格式无法识别');
  }else throw new Error('仅支持 ZIP 完整备份或 JSON 数据文件');
  return reconcile(bundle,report);
}

async function reconcile(incoming,report){
  const [currentRecords,currentAssets,currentCats,currentTags]=await Promise.all([getAll('records'),getAll('assets'),getAll('categories'),getAll('tags')]);
  const existingR=new Map(currentRecords.map(x=>[x.id,x])),existingA=new Map(currentAssets.map(x=>[x.id,x])),existingC=new Map(currentCats.map(x=>[x.id,x])),existingT=new Map(currentTags.map(x=>[x.id,x]));
  const catMap=new Map(),tagMap=new Map(),assetMap=new Map();const cats=[],tags=[],assets=[],records=[];let skipped=0,added=0;
  for(const c of incoming.categories){const old=existingC.get(c.id);if(old&&old.name!==c.name){const id=uid();catMap.set(c.id,id);cats.push({...c,id});report.conflicts.push(`分类 ID 冲突：${c.name}（已另存）`);}else if(!old){cats.push(c);added++;}}
  for(const c of cats){if(c.parentId)c.parentId=catMap.get(c.parentId)||c.parentId;}
  // 保留完整 parentId 链；当前版本支持无限层级分类，不再压平导入树。
  for(const t of incoming.tags){const old=existingT.get(t.id);if(old&&(old.name!==t.name||old.group!==t.group)){const id=uid();tagMap.set(t.id,id);tags.push({...t,id});report.conflicts.push(`标签 ID 冲突：${t.name}（已另存）`);}else if(!old){tags.push(t);added++;}}
  for(const a of incoming.assets){const old=existingA.get(a.id);if(!old){assets.push(a);assetMap.set(a.id,a.id);}else{let oldHash=old.sha256||null;if(!oldHash&&old.blob)oldHash=await sha256(old.blob);const incomingHash=a.sha256||(a.blob?await sha256(a.blob):null);if(oldHash&&incomingHash&&oldHash===incomingHash){assetMap.set(a.id,a.id);skipped++;}else{const id=uid();assets.push({...a,id,sha256:incomingHash});assetMap.set(a.id,id);report.conflicts.push(`附件 ID 冲突：${a.name}（已另存）`);}}}for(const a of assets)if(a.thumbnailAssetId)a.thumbnailAssetId=assetMap.get(a.thumbnailAssetId)||a.thumbnailAssetId;
  for(const raw of incoming.records){const r=normalizeRecord(raw);r.categoryId=catMap.get(r.categoryId)||r.categoryId;r.tagIds=r.tagIds.map(id=>tagMap.get(id)||id);r.assetIds=r.assetIds.map(id=>assetMap.get(id)||id);r.coverAssetId=assetMap.get(r.coverAssetId)||r.coverAssetId;const old=existingR.get(r.id);if(old){const comparable=x=>JSON.stringify({...x,updatedAt:null});if(comparable(old)===comparable(r)){skipped++;continue;}const id=uid();report.conflicts.push(`记录 ID 冲突：${r.title}（已作为新记录导入）`);r.id=id;}
    records.push(r);added++;}
  const validCatIds=new Set([...existingC.keys(),...cats.map(x=>x.id)]),validTagIds=new Set([...existingT.keys(),...tags.map(x=>x.id)]),validAssetIds=new Set([...existingA.keys(),...assets.map(x=>x.id)]);
  for(const c of cats){if(c.parentId&&!validCatIds.has(c.parentId)){c.parentId=null;report.notes.push(`分类「${c.name}」的上级不存在，已调整为一级分类。`);}}
  for(const r of records){if(r.categoryId&&!validCatIds.has(r.categoryId)){r.categoryId=null;report.notes.push(`记录「${r.title}」引用了不存在的分类，已设为未分类。`);}r.tagIds=r.tagIds.filter(id=>validTagIds.has(id));r.assetIds=r.assetIds.filter(id=>validAssetIds.has(id));if(r.coverAssetId&&!r.assetIds.includes(r.coverAssetId))r.coverAssetId=r.assetIds[0]||null;}
  return {bundle:{records,categories:cats,tags,assets},report:{...report,counts:{records:records.length,categories:cats.length,tags:tags.length,assets:assets.length},skipped}};
}

export async function commitPreparedImport(prepared){await commitImport(prepared.bundle);}
export async function checkIntegrity(){const [records,assets]=await Promise.all([getAll('records'),getAll('assets')]);const ids=new Set(assets.map(a=>a.id)),used=new Set(records.flatMap(r=>[...(r.assetIds||[]),r.coverAssetId].filter(Boolean))),missing=[];for(const r of records)for(const id of r.assetIds||[])if(!ids.has(id))missing.push({record:r.title,assetId:id});for(const a of assets)if(a.thumbnailAssetId){if(!ids.has(a.thumbnailAssetId))missing.push({asset:a.name,thumbnailAssetId:a.thumbnailAssetId});if(used.has(a.id))used.add(a.thumbnailAssetId);}const thumbnailIds=new Set(assets.map(a=>a.thumbnailAssetId).filter(Boolean));const orphanAssets=assets.filter(a=>!used.has(a.id)&&!thumbnailIds.has(a.id)).map(a=>({id:a.id,name:a.name,mime:a.mime,size:a.size||a.blob?.size||0,thumbnailAssetId:a.thumbnailAssetId||null}));return {records:records.length,assets:assets.length,missing,orphanAssets};}
