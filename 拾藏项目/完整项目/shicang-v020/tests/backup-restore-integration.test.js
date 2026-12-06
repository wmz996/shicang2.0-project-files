import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import * as zip from '@zip.js/zip.js';
import { Sha256 } from '../src/services/sha256.js';
import { writeBackupArchiveV3 } from '../src/services/backup-archive-v3.js';
import { prepareBackupVolumes } from '../src/services/backup-opfs.js';
import { initDB, getAll, createStagingDatabase, activateStagingDatabase, getActiveDatabaseName } from '../src/db.js';

function namedBlob(name,parts,type='application/octet-stream'){return Object.assign(new Blob(parts,{type}),{name});}

test('verified split archive restores through staging database before activation',async()=>{
  globalThis.zip=zip;
  const values=new Map();
  globalThis.localStorage={getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value)};
  await initDB();
  const payload=new Uint8Array([9,8,7,6,5,4,3,2,1]);
  const bundle={records:[{id:'restored-record',title:'已恢复',type:'video',assetIds:['restored-asset'],coverAssetId:'restored-asset',tagIds:[],categoryId:null}],assets:[{id:'restored-asset',name:'restored.mp4',mime:'video/mp4',size:payload.length,blob:new Blob([payload])}],categories:[],tags:[],fieldDefinitions:[],savedViews:[],meta:[],syncMeta:[]};
  const parts=[];
  async function* volumes(){while(true){const chunks=[];parts.push(chunks);yield new WritableStream({write(chunk){chunks.push(Uint8Array.from(chunk));}});}}
  await writeBackupArchiveV3(bundle,{zip,writer:new zip.SplitDataWriter(volumes(),1024)});
  const volumeFiles=parts.map((chunks,index)=>{
    const size=chunks.reduce((n,c)=>n+c.length,0),bytes=new Uint8Array(size);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    return {sequence:index+1,fileName:`restore.part${String(index+1).padStart(3,'0')}.zip`,size,sha256:new Sha256().update(bytes).digest(),blob:namedBlob(`restore.part${String(index+1).padStart(3,'0')}.zip`,[bytes])};
  });
  const sidecar={format:'micang-backup-volumes',formatVersion:1,backupId:'restore-test',archiveFormat:'micang-backup',archiveVersion:3,totalVolumes:volumeFiles.length,volumes:volumeFiles.map(({blob,...row})=>row)};
  const manifest=namedBlob('restore.manifest.json',[JSON.stringify(sidecar)],'application/json');
  const parsed=await prepareBackupVolumes([...volumeFiles.map(v=>v.blob),manifest]);
  const staged=await createStagingDatabase(parsed.bundle);
  assert.notEqual(staged.name,getActiveDatabaseName());
  await activateStagingDatabase(staged.name);
  assert.equal(getActiveDatabaseName(),staged.name);
  assert.equal((await getAll('records'))[0].title,'已恢复');
  assert.deepEqual([...new Uint8Array(await (await getAll('assets'))[0].blob.arrayBuffer())],[...payload]);
});
