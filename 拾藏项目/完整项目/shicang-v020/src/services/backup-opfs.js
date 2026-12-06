import { getAll } from '../db.js';
import { writeBackupArchiveV3, readBackupArchiveV3 } from './backup-archive-v3.js';
import { Sha256 } from './sha256.js';

const STORES=['records','assets','categories','tags','fieldDefinitions','savedViews','meta','syncMeta'];
const VOLUME_SIZE=512*1024*1024;
const safeId=()=>globalThis.crypto?.randomUUID?.()||`backup-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const pad=n=>String(n).padStart(3,'0');

async function hashBlob(blob,onProgress=()=>{}){
  const hash=new Sha256(),reader=blob.stream().getReader();let done=0;
  try{while(true){const part=await reader.read();if(part.done)break;hash.update(part.value);done+=part.value.byteLength;onProgress(done,blob.size);}}
  finally{reader.releaseLock();}
  return hash.digest();
}

async function collectBundle(){
  const rows=await Promise.all(STORES.map(getAll));
  return Object.fromEntries(STORES.map((name,index)=>[name,rows[index]]));
}

/**
 * Write a ZIP64 backup into OPFS as bounded-size split volumes.
 * Each volume is hashed while bytes are written; attachment blobs are streamed by zip.js.
 */
export async function exportBackupToOPFS(onProgress=()=>{}){
  if(!navigator.storage?.getDirectory)throw new Error('当前浏览器不支持 OPFS，暂不能安全生成大文件分卷备份。请使用支持 OPFS 的新版 Chrome/Edge。');
  const bundle=await collectBundle();
  const root=await navigator.storage.getDirectory();
  const parent=await root.getDirectoryHandle('micang-backups',{create:true});
  const backupId=safeId(),dir=await parent.getDirectoryHandle(backupId,{create:true});
  const createdAt=new Date().toISOString(),volumeMeta=[];
  const baseName=`micang-${createdAt.slice(0,10)}-${backupId.slice(0,8)}`;
  let currentIndex=0;
  async function* volumeStreams(){
    while(true){
      currentIndex++;
      const fileName=`${baseName}.part${pad(currentIndex)}.zip`;
      const handle=await dir.getFileHandle(fileName,{create:true});
      const fileWritable=await handle.createWritable({keepExistingData:false});
      const hash=new Sha256();let size=0;
      yield new WritableStream({
        async write(chunk){hash.update(chunk);size+=chunk.byteLength;await fileWritable.write(chunk);},
        async close(){await fileWritable.close();volumeMeta.push({sequence:currentIndex,fileName,size,sha256:hash.digest()});onProgress({phase:'volume',done:currentIndex,total:null,fileName,size});},
        async abort(reason){try{await fileWritable.abort(reason);}catch{}}
      });
    }
  }
  try{
    await writeBackupArchiveV3(bundle,{writer:new (globalThis.zip.SplitDataWriter)(volumeStreams(),VOLUME_SIZE),onProgress:p=>onProgress(p),createdAt});
    if(!volumeMeta.length)throw new Error('ZIP 引擎没有生成备份分卷');
    const sidecar={format:'micang-backup-volumes',formatVersion:1,backupId,createdAt,archiveFormat:'micang-backup',archiveVersion:3,totalVolumes:volumeMeta.length,volumeSizeLimit:VOLUME_SIZE,volumes:volumeMeta};
    const manifestName=`${baseName}.manifest.json`;
    const manifestHandle=await dir.getFileHandle(manifestName,{create:true});
    const manifestWriter=await manifestHandle.createWritable();await manifestWriter.write(JSON.stringify(sidecar,null,2));await manifestWriter.close();
    const downloads=[];
    for(const volume of volumeMeta){const handle=await dir.getFileHandle(volume.fileName);const file=await handle.getFile();downloads.push({name:volume.fileName,size:file.size,url:URL.createObjectURL(file)});}
    const manifestFile=await manifestHandle.getFile();
    downloads.push({name:manifestName,size:manifestFile.size,url:URL.createObjectURL(manifestFile),manifest:true});
    return {backupId,manifest:sidecar,downloads,totalBytes:volumeMeta.reduce((n,v)=>n+v.size,0)};
  }catch(error){
    try{await parent.removeEntry(backupId,{recursive:true});}catch{}
    throw error;
  }
}

export async function findBackupVolumeManifest(files){
  for(const file of [...files]){
    if(file.size>1024*1024)continue;
    const name=String(file.name||'').toLowerCase();
    if(!name.endsWith('.json')&&!name.includes('manifest')&&!String(file.type||'').includes('json'))continue;
    try{
      const value=JSON.parse(await file.text());
      if(value?.format==='micang-backup-volumes'&&value?.archiveFormat==='micang-backup'&&value?.archiveVersion===3)return file;
    }catch{}
  }
  return null;
}

async function verifyFileHash(file,expected,onProgress=()=>{}){
  const hash=new Sha256(),reader=file.stream().getReader();let done=0;
  try{while(true){const part=await reader.read();if(part.done)break;hash.update(part.value);done+=part.value.byteLength;onProgress(done,file.size);}}
  finally{reader.releaseLock();}
  const actual=hash.digest();
  if(actual!==expected)throw new Error(`分卷校验失败：${file.name}`);
  return actual;
}

/** Validate sidecar, file order, exact sizes and SHA-256 before opening the archive. */
export async function prepareBackupVolumes(files,onProgress=()=>{}){
  const list=[...files],manifestFile=await findBackupVolumeManifest(list);
  if(!manifestFile)throw new Error('缺少分卷清单文件（.manifest.json）');
  const sidecar=JSON.parse(await manifestFile.text());
  if(sidecar.format!=='micang-backup-volumes'||sidecar.formatVersion!==1||sidecar.archiveFormat!=='micang-backup'||sidecar.archiveVersion!==3)throw new Error('分卷清单格式或版本不受支持');
  if(!Number.isInteger(sidecar.totalVolumes)||sidecar.totalVolumes<1||!Array.isArray(sidecar.volumes)||sidecar.volumes.length!==sidecar.totalVolumes)throw new Error('分卷清单数量无效');
  const byName=new Map(list.filter(file=>file!==manifestFile).map(file=>[file.name,file]));
  if(byName.size!==list.length-1)throw new Error('选择的分卷文件存在重名');
  const readers=[];
  for(let i=0;i<sidecar.volumes.length;i++){
    const volume=sidecar.volumes[i];
    if(volume.sequence!==i+1||typeof volume.fileName!=='string'||! /^[a-zA-Z0-9._-]+$/.test(volume.fileName)||!/^[a-f0-9]{64}$/.test(volume.sha256)||!Number.isSafeInteger(volume.size)||volume.size<0)throw new Error('分卷清单包含无效条目');
    const file=byName.get(volume.fileName);
    if(!file)throw new Error(`缺少备份分卷：${volume.fileName}`);
    if(file.size!==volume.size)throw new Error(`分卷大小不匹配：${volume.fileName}`);
    onProgress({phase:'verify',done:i,total:sidecar.totalVolumes,fileName:file.name});
    await verifyFileHash(file,volume.sha256,(done,total)=>onProgress({phase:'hash',done,total,fileName:file.name}));
    readers.push(new globalThis.zip.BlobReader(file));
    byName.delete(volume.fileName);
  }
  if(byName.size)throw new Error('选择了清单中不存在的额外文件');
  onProgress({phase:'reading',done:0,total:1});
  const restored=await readBackupArchiveV3(readers,{onProgress});
  return {...restored,sidecar};
}

/** Remove only generated backup folders; the IndexedDB library is never touched. */
export async function cleanupOpfsBackups(){
  if(!navigator.storage?.getDirectory)throw new Error('当前浏览器不支持 OPFS');
  const root=await navigator.storage.getDirectory();
  let parent;
  try{parent=await root.getDirectoryHandle('micang-backups');}
  catch(error){if(error?.name==='NotFoundError')return 0;throw error;}
  const names=[];
  for await(const [name,handle] of parent.entries())if(handle.kind==='directory')names.push(name);
  for(const name of names)await parent.removeEntry(name,{recursive:true});
  return names.length;
}
