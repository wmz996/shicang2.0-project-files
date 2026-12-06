import test from 'node:test';
import assert from 'node:assert/strict';
import * as zip from '@zip.js/zip.js';
import { writeBackupArchiveV3, readBackupArchiveV3, serializeBackupManifestV3 } from '../src/services/backup-archive-v3.js';

const bundle = () => ({
  records:[{id:'r1',title:'大文件测试',type:'video',assetIds:['a1'],coverAssetId:'a1',tagIds:[],categoryId:'c2'}],
  assets:[{id:'a1',name:'sample.mp4',mime:'video/mp4',size:6,blob:new Blob([new Uint8Array([0,1,2,3,254,255])]),thumbnailBlob:new Blob(['thumb'],{type:'image/jpeg'})}],
  categories:[{id:'c1',name:'根',parentId:null},{id:'c2',name:'视频',parentId:'c1'}],
  tags:[],fieldDefinitions:[],savedViews:[],meta:[],syncMeta:[]
});

test('v3 manifest reports portable dataset counts',()=>{
  const manifest=serializeBackupManifestV3(bundle(),'2026-12-06T00:00:00.000Z');
  assert.equal(manifest.format,'micang-backup');
  assert.equal(manifest.formatVersion,3);
  assert.equal(manifest.counts.records,1);
  assert.equal(manifest.counts.assets,1);
  assert.equal(manifest.storage,'zip64-stream');
});

test('v3 archive streams original blobs and thumbnail blobs as separate entries',async()=>{
  const output=new zip.BlobWriter('application/zip');
  const blob=await writeBackupArchiveV3(bundle(),{zip,writer:output,createdAt:'2026-12-06T00:00:00.000Z'});
  const reader=new zip.ZipReader(new zip.BlobReader(blob));
  try {
    const entries=await reader.getEntries();
    const byName=new Map(entries.map(entry=>[entry.filename,entry]));
    assert.ok(byName.has('manifest.json'));
    assert.ok(byName.has('records.json'));
    assert.ok(byName.has('assets/a1.blob'));
    assert.ok(byName.has('assets/a1.thumbnail.jpg'));
    const original=await byName.get('assets/a1.blob').getData(new zip.Uint8ArrayWriter());
    assert.deepEqual([...original],[0,1,2,3,254,255]);
    const thumb=await byName.get('assets/a1.thumbnail.jpg').getData(new zip.TextWriter());
    assert.equal(thumb,'thumb');
  } finally {
    await reader.close();
  }
});

test('v3 writer refuses missing output streams and invalid attachment references',async()=>{
  await assert.rejects(()=>writeBackupArchiveV3(bundle(),{zip}),/缺少 ZIP 输出流/);
  const broken=bundle();broken.records[0].assetIds=['missing'];
  await assert.rejects(()=>writeBackupArchiveV3(broken,{zip,writer:new zip.BlobWriter()}),/不存在的附件/);
});


test('v3 archive supports split ZIP output and reads volumes in order',async()=>{
  const parts=[];
  function* disks(){
    while(true){
      const chunks=[];
      parts.push(chunks);
      yield new WritableStream({write(chunk){chunks.push(Uint8Array.from(chunk));}});
    }
  }
  const large=bundle();
  const payload=new Uint8Array(8192);
  for(let i=0;i<payload.length;i++)payload[i]=i%251;
  large.assets[0].blob=new Blob([payload]);
  large.assets[0].size=payload.length;
  await writeBackupArchiveV3(large,{zip,writer:new zip.SplitDataWriter(disks(),1024)});
  assert.ok(parts.length>1);
  const readers=parts.map(chunks=>{
    const size=chunks.reduce((n,c)=>n+c.length,0);
    const bytes=new Uint8Array(size);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    return new zip.Uint8ArrayReader(bytes);
  });
  const reader=new zip.ZipReader(new zip.SplitDataReader(readers));
  try {
    const entries=await reader.getEntries();
    const asset=entries.find(entry=>entry.filename==='assets/a1.blob');
    assert.ok(asset);
    const restored=await asset.getData(new zip.Uint8ArrayWriter());
    assert.deepEqual(restored,payload);
  } finally { await reader.close(); }
});


test('v3 reader restores complete dataset and blob attachments',async()=>{
  const source=bundle();
  const blob=await writeBackupArchiveV3(source,{zip,writer:new zip.BlobWriter()});
  const {bundle:restored,manifest}=await readBackupArchiveV3(new zip.BlobReader(blob),{zip});
  assert.equal(manifest.formatVersion,3);
  assert.equal(restored.records[0].title,source.records[0].title);
  assert.equal(restored.assets[0].blob.size,source.assets[0].blob.size);
  assert.equal(await restored.assets[0].thumbnailBlob.text(),'thumb');
  assert.equal(restored.records[0].coverAssetId,'a1');
});

test('v3 reader rejects missing entries and unsafe paths',async()=>{
  const invalidZip=new zip.BlobWriter();
  const writer=new zip.ZipWriter(invalidZip);
  await writer.add('../escape.txt',new zip.TextReader('bad'));
  const blob=await writer.close();
  await assert.rejects(()=>readBackupArchiveV3(new zip.BlobReader(blob),{zip}),/不安全的文件路径/);
});
