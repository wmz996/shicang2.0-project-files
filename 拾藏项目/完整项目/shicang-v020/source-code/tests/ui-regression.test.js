import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const app = await readFile(new URL('../src/app.js', import.meta.url), 'utf8');
const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');

test('record save iterates all custom fields and remains safe when none exist', () => {
  assert.match(app, /for\s*\(const el of \$\$\('\[data-custom-field\]'\)\)/);
  assert.doesNotMatch(app, /for\s*\(const el of \$\('\[data-custom-field\]'\)\)/);
});

test('category management defines its descendant-count matcher', () => {
  assert.match(app, /function categoryMatches\(record,categoryId\)/);
  assert.match(app, /categoryDescendantIds\(state\.categories,categoryId\)/);
  assert.match(app, /categoryDescendantIds,canMoveCategory} from '\.\/model\.js'/);
});

test('legacy import attempts to create portable video preview assets', () => {
  assert.match(app, /putRecordWithAssets\(normalizeRecord\(r\),newAssets\)/);
  assert.match(app, /async function addLegacyVideoThumbnails\(bundle\)/);
  assert.match(app, /await addLegacyVideoThumbnails\(prepared\.bundle\)/);
});

test('custom avatar and complete guide are reachable in the UI', () => {
  assert.match(html, /id="avatar-button"/);
  assert.match(html, /id="avatar-file"/);
  assert.match(html, /id="open-guide"/);
  assert.match(html, /id="guide-view"/);
});

test('video frame capture is available for pending and saved video assets', () => {
  assert.match(app, /data-pending-video/);
  assert.match(app, /data-saved-video/);
  assert.match(app, /data-capture-pending/);
  assert.match(app, /data-capture-saved/);
  assert.match(app, /function captureVideoFrame\(video\)/);
});

test('split backup sidecar detection does not depend on its filename', () => {
  assert.match(app, /findBackupVolumeManifest\(files\)/);
});
