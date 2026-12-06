import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { BlobReader, ZipReader } from '@zip.js/zip.js';
async function entries(path){const info=await stat(path);assert.ok(info.size>0,path+' must not be empty');const bytes=await readFile(path);const reader=new ZipReader(new BlobReader(new Blob([bytes])));try{return(await reader.getEntries()).map(entry=>entry.filename);}finally{await reader.close();}}
const source=await entries('downloads/source-code.zip');
for(const name of ['index.html','src/app.js','src/services/backup-opfs.js','tests/sha256.test.js','tests/service-worker.test.js','scripts/build.mjs','vendor/zip-native.min.js'])assert.ok(source.includes(name),'source archive missing '+name);
const handoff=await entries('downloads/developer-handoff.zip');
for(const name of ['README.md','STATUS.md','CHANGELOG-0.2.0.md','docs/AI_HANDOFF.md','docs/ARCHITECTURE.md','docs/BACKUP_FORMAT.md','docs/TESTING.md'])assert.ok(handoff.includes(name),'handoff archive missing '+name);
console.log('Verified generated downloads: source-code.zip ('+source.length+' files), developer-handoff.zip ('+handoff.length+' files)');
