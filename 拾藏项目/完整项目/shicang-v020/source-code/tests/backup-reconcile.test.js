import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { initDB, put } from '../src/db.js';
import { prepareImport, zipStore } from '../src/backup.js';

test('legacy single-file merge remaps linked thumbnail IDs after attachment conflicts',async()=>{
  const storage=new Map();
  globalThis.localStorage={getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)};
  await initDB();
  await put('assets',{id:'asset-original',name:'existing.mp4',mime:'video/mp4',size:3,blob:new Blob(['old']),thumbnailAssetId:'asset-thumb'});
  await put('assets',{id:'asset-thumb',name:'existing-cover.jpg',mime:'image/jpeg',size:3,blob:new Blob(['old'])});
  const original=new Uint8Array([1,2,3]),thumb=new Uint8Array([4,5,6]);
  const manifest={format:'shicang-backup',formatVersion:3,appVersion:'0.2.0',createdAt:'2026-12-06T00:00:00.000Z',counts:{records:1,assets:2,categories:0,tags:0}};
  const records=[{id:'incoming-record',type:'video',title:'新视频',assetIds:['asset-original'],coverAssetId:'asset-original',tagIds:[],categoryId:null,links:[]}];
  const assets=[
    {id:'asset-original',name:'new.mp4',mime:'video/mp4',size:3,thumbnailAssetId:'asset-thumb'},
    {id:'asset-thumb',name:'new-cover.jpg',mime:'image/jpeg',size:3}
  ];
  const encoder=new TextEncoder();
  const archive=zipStore([
    {name:'manifest.json',bytes:encoder.encode(JSON.stringify(manifest))},
    {name:'records.json',bytes:encoder.encode(JSON.stringify(records))},
    {name:'assets.json',bytes:encoder.encode(JSON.stringify(assets))},
    {name:'categories.json',bytes:encoder.encode('[]')},
    {name:'tags.json',bytes:encoder.encode('[]')},
    {name:'checksums.json',bytes:encoder.encode('{}')},
    {name:'assets/asset-original.mp4',bytes:original},
    {name:'assets/asset-thumb.jpg',bytes:thumb}
  ]);
  const file=Object.assign(archive,{name:'merge-test.zip'});
  const prepared=await prepareImport(file);
  const newOriginal=prepared.bundle.assets.find(a=>a.name==='new.mp4');
  const newThumbnail=prepared.bundle.assets.find(a=>a.name==='new-cover.jpg');
  assert.notEqual(newOriginal.id,'asset-original');
  assert.notEqual(newThumbnail.id,'asset-thumb');
  assert.equal(newOriginal.thumbnailAssetId,newThumbnail.id);
  assert.equal(prepared.bundle.records[0].assetIds[0],newOriginal.id);
});
