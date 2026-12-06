import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const sw=await readFile(new URL('../sw.js',import.meta.url),'utf8');
const app=await readFile(new URL('../src/app.js',import.meta.url),'utf8');
test('service worker version-busts precache requests',()=>{assert.match(sw,/micang-static-v4/);assert.match(sw,/cache:'reload'/);});
test('navigation is network-first and offline fallback is limited to HTML',()=>{assert.match(sw,/request.mode==='navigate'/);assert.match(sw,/cache:'no-cache'/);assert.match(sw,/cache.match\(new URL\('\.\/index\.html'/);});
test('activation only deletes Micang-owned old caches',()=>{assert.match(sw,/key.startsWith\(CACHE_PREFIX\)&&key!==CACHE/);});
test('an already-open page is notified about available updates',()=>{assert.match(app,/updateViaCache:'none'/);assert.match(app,/米仓新版本已准备好，请刷新页面后使用/);});
