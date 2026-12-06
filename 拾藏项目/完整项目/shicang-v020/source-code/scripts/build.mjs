import { copyFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const source='node_modules/@zip.js/zip.js/dist/zip-native.min.js';
const target='vendor/zip-native.min.js';
await mkdir(dirname(target),{recursive:true});
await copyFile(source,target);
await copyFile('node_modules/@zip.js/zip.js/LICENSE','vendor/zip.js.LICENSE');
console.log('Prepared local ZIP64 engine: zip.js 2.25.1');
