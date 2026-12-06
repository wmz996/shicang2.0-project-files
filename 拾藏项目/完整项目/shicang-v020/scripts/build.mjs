import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js';

const source='node_modules/@zip.js/zip.js/dist/zip-native.min.js';
const target='vendor/zip-native.min.js';
await mkdir(dirname(target),{recursive:true});
await copyFile(source,target);
await copyFile('node_modules/@zip.js/zip.js/LICENSE','vendor/zip.js.LICENSE');
console.log('Prepared local ZIP64 engine: zip.js 2.25.1');

async function walk(directory, base=directory) {
  const rows=[];
  for(const item of await readdir(directory,{withFileTypes:true})){
    if(item.name==='node_modules'||item.name==='.git'||item.name==='.DS_Store')continue;
    const full=join(directory,item.name);
    if(item.isDirectory())rows.push(...await walk(full,base));
    else if(item.isFile())rows.push({full,name:relative(base,full).split(sep).join('/')});
  }
  return rows;
}

async function createArchive(entries,destination) {
  await mkdir(dirname(destination),{recursive:true});
  const output=new BlobWriter('application/zip');
  const writer=new ZipWriter(output,{zip64:true,bufferedWrite:false});
  try {
    for(const entry of entries){
      const bytes=await readFile(entry.full);
      await writer.add(entry.name,new BlobReader(new Blob([bytes])),{level:0});
    }
    const blob=await writer.close();
    await writeFile(destination,new Uint8Array(await blob.arrayBuffer()));
    console.log(`Generated ${destination} (${entries.length} files)`);
  } catch(error) {
    try{await writer.close();}catch{}
    throw error;
  }
}

// The full repository creates in-app download bundles. A standalone source archive
// does not contain docs/ or source-code/, so its own build remains self-contained.
try {
  const sourceEntries=await walk('source-code');
  if(sourceEntries.length) {
    await createArchive(sourceEntries.map(x=>({...x,name:x.name})), 'downloads/source-code.zip');
  }
} catch(error) {
  if(error.code!=='ENOENT')throw error;
}

try {
  const docs=await walk('docs');
  const handoffFiles=[];
  for(const p of ['README.md','STATUS.md','package.json','source-code/README.md']){
    try{await readFile(p);handoffFiles.push({full:p,name:p});}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  handoffFiles.push(...docs.map(x=>({...x,name:'docs/'+x.name})));
  if(handoffFiles.length)await createArchive(handoffFiles,'downloads/developer-handoff.zip');
} catch(error) {
  if(error.code!=='ENOENT')throw error;
}
