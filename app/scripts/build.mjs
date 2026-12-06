import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js';

await mkdir('vendor',{recursive:true});
await copyFile('node_modules/@zip.js/zip.js/dist/zip-native.min.js','vendor/zip-native.min.js');
await copyFile('node_modules/@zip.js/zip.js/LICENSE','vendor/zip.js.LICENSE');
console.log('Prepared local ZIP64 engine: zip.js 2.25.1');

async function walk(directory,base=directory){
 const rows=[];
 for(const item of await readdir(directory,{withFileTypes:true})){
  if(['node_modules','.git','downloads','.DS_Store'].includes(item.name))continue;
  const full=join(directory,item.name);
  if(item.isDirectory())rows.push(...await walk(full,base));
  else if(item.isFile())rows.push({full,name:relative(base,full).split(sep).join('/')});
 }
 return rows;
}
async function createArchive(entries,destination){
 await mkdir(dirname(destination),{recursive:true});
 const output=new BlobWriter('application/zip'),writer=new ZipWriter(output,{zip64:true,bufferedWrite:false});
 try{
  for(const entry of entries){const bytes=await readFile(entry.full);await writer.add(entry.name,new BlobReader(new Blob([bytes])),{level:0});}
  const blob=await writer.close();await writeFile(destination,new Uint8Array(await blob.arrayBuffer()));
  console.log(`Generated ${destination} (${entries.length} files)`);
 }catch(error){try{await writer.close();}catch{}throw error;}
}
// Generate source distribution from the single authoritative working tree.
const sourceEntries=[];
for(const name of ['README.md','package.json','index.html','styles.css','manifest.webmanifest','sw.js','icon.svg','icon-192.png','icon-512.png'])sourceEntries.push({full:name,name});
for(const directory of ['src','tests','scripts','vendor'])sourceEntries.push(...await walk(directory,'.'));
await createArchive(sourceEntries,'downloads/source-code.zip');
// Generate handoff distribution from current canonical docs.
const handoff=[];
for(const name of ['README.md','STATUS.md','CHANGELOG-0.2.0.md','package.json']){try{await readFile(name);handoff.push({full:name,name});}catch(error){if(error.code!=='ENOENT')throw error;}}
handoff.push(...(await walk('docs')).map(x=>({...x,name:'docs/'+x.name})));
await createArchive(handoff,'downloads/developer-handoff.zip');
