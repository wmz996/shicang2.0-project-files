import test from 'node:test';
import assert from 'node:assert/strict';
import * as zip from '@zip.js/zip.js';
import { Sha256 } from '../src/services/sha256.js';
import { writeBackupArchiveV3 } from '../src/services/backup-archive-v3.js';
import { prepareBackupVolumes, findBackupVolumeManifest } from '../src/services/backup-opfs.js';

function makeBundle(){
  const bytes=new Uint8Array(8192);for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
  return {records:[{id:'r1',title:'分卷恢复测试',type:'video',assetIds:['a1'],coverAssetId:'a1',tagIds:[],categoryId:null}],assets:[{id:'a1',name:'sample.mp4',mime:'video/mp4',size:bytes.length,blob:new Blob([bytes]),thumbnailBlob:new Blob(['thumb'],{type:'image/jpeg'})}],categories:[],tags:[],fieldDefinitions:[],savedViews:[],meta:[],syncMeta:[]};
}
function namedBlob(name,parts,type='application/octet-stream'){return Object.assign(new Blob(parts,{type}),{name});}

test('OPFS split writer accepts async volume generators and sidecar restores verified archive',async()=>{
  globalThis.zip=zip;
  const parts=[];
  async function* volumes(){
    while(true){const chunks=[];parts.push(chunks);yield new WritableStream({write(chunk){chunks.push(Uint8Array.from(chunk));}});}
  }
  const bundle=makeBundle();
  await writeBackupArchiveV3(bundle,{zip,writer:new zip.SplitDataWriter(volumes(),1024)});
  assert.ok(parts.length>1);
  const volumesMeta=parts.map((chunks,index)=>{
    const size=chunks.reduce((n,c)=>n+c.length,0),bytes=new Uint8Array(size);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    const hash=new Sha256().update(bytes).digest();
    return {sequence:index+1,fileName:`backup.part${String(index+1).padStart(3,'0')}.zip`,size,sha256:hash,blob:namedBlob(`backup.part${String(index+1).padStart(3,'0')}.zip`,[bytes])};
  });
  const sidecar={format:'micang-backup-volumes',formatVersion:1,backupId:'test-backup',createdAt:'2026-12-06T00:00:00.000Z',archiveFormat:'micang-backup',archiveVersion:3,totalVolumes:volumesMeta.length,volumes:volumesMeta.map(({blob,...v})=>v)};
  const manifest=namedBlob('backup-metadata.json',[JSON.stringify(sidecar)],'application/json');
  const restored=await prepareBackupVolumes([...volumesMeta.map(v=>v.blob),manifest]);
  assert.equal(restored.bundle.records[0].title,'分卷恢复测试');
  assert.equal(restored.bundle.assets[0].blob.size,8192);
  assert.equal(restored.bundle.assets[0].thumbnailBlob.size,5);
});

test('OPFS split restore rejects a volume whose bytes do not match sidecar SHA-256',async()=>{
  globalThis.zip=zip;
  const bytes=new Uint8Array([1,2,3,4]),hash=new Sha256().update(bytes).digest();
  const sidecar={format:'micang-backup-volumes',formatVersion:1,backupId:'bad',archiveFormat:'micang-backup',archiveVersion:3,totalVolumes:1,volumes:[{sequence:1,fileName:'backup.part001.zip',size:4,sha256:hash}]};
  const wrong=namedBlob('backup.part001.zip',[new Uint8Array([4,3,2,1])]);
  const manifest=namedBlob('backup.manifest.json',[JSON.stringify(sidecar)],'application/json');
  await assert.rejects(()=>prepareBackupVolumes([wrong,manifest]),/分卷校验失败/);
});

test('OPFS restore rejects missing volumes and unexpected extra files before archive parsing',async()=>{
  const bytes=new Uint8Array([9,8,7,6]),hash=new Sha256().update(bytes).digest();
  const sidecar={format:'micang-backup-volumes',formatVersion:1,backupId:'incomplete',archiveFormat:'micang-backup',archiveVersion:3,totalVolumes:2,volumes:[
    {sequence:1,fileName:'backup.part001.zip',size:4,sha256:hash},
    {sequence:2,fileName:'backup.part002.zip',size:4,sha256:hash}
  ]};
  const manifest=namedBlob('backup.manifest.json',[JSON.stringify(sidecar)],'application/json');
  const first=namedBlob('backup.part001.zip',[bytes]);
  await assert.rejects(()=>prepareBackupVolumes([first,manifest]),/缺少备份分卷/);
  const second=namedBlob('backup.part002.zip',[bytes]);
  const extra=namedBlob('unlisted.part999.zip',[bytes]);
  await assert.rejects(()=>prepareBackupVolumes([first,second,extra,manifest]),/额外文件/);
});

test('volume manifest is detected from JSON content even when Android rewrites its filename and MIME type', async()=>{
  const manifest={
    format:'micang-backup-volumes',formatVersion:1,backupId:'test-backup',
    archiveFormat:'micang-backup',archiveVersion:3,totalVolumes:1,
    volumes:[{sequence:1,fileName:'part001.zip',size:0,sha256:'0'.repeat(64)}]
  };
  const file=Object.assign(new Blob([JSON.stringify(manifest)],{type:'application/octet-stream'}),{name:'download'});
  assert.equal(await findBackupVolumeManifest([file]),file);
  const ordinary=Object.assign(new Blob(['{"records":[]}']),{name:'data.json'});
  assert.equal(await findBackupVolumeManifest([ordinary]),null);
});
