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

test('v3 archive reader rejects Windows-style backslash paths',async()=>{
  const output=new zip.BlobWriter('application/zip');
  const writer=new zip.ZipWriter(output);
  await writer.add('abc.txt',new zip.TextReader('bad'));
  const blob=await writer.close();
  const bytes=new Uint8Array(await blob.arrayBuffer());
  const from=new TextEncoder().encode('abc.txt');
  const to=new TextEncoder().encode('..\\\\evil');
  let replacements=0;
  for(let i=0;i<=bytes.length-from.length;i++){
    let match=true;for(let j=0;j<from.length;j++)if(bytes[i+j]!==from[j]){match=false;break;}
    if(match){bytes.set(to,i);replacements++;i+=from.length-1;}
  }
  assert.equal(replacements,2);
  await assert.rejects(()=>readBackupArchiveV3(new zip.BlobReader(new Blob([bytes])),{zip}),/不安全的文件路径|Unsafe filename/);
});

test('v3 archive round-trips thumbnail as an independent linked asset',async()=>{
  const data=bundle();
  data.assets[0].thumbnailAssetId='thumb-asset';
  data.assets.push({id:'thumb-asset',name:'sample.mp4.thumbnail.jpg',mime:'image/jpeg',size:5,blob:new Blob(['thumb'])});
  const output=new zip.BlobWriter('application/zip');
  const archive=await writeBackupArchiveV3(data,{zip,writer:output});
  const restored=await readBackupArchiveV3(new zip.BlobReader(archive),{zip});
  const original=restored.bundle.assets.find(x=>x.id==='a1');
  const thumbnail=restored.bundle.assets.find(x=>x.id==='thumb-asset');
  assert.equal(original.thumbnailAssetId,'thumb-asset');
  assert.equal(await thumbnail.blob.text(),'thumb');
});
