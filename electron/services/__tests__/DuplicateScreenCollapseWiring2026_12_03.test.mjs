// The within-request duplicate-screenshot collapse (services/screen/FrameChangeGate.ts) is wired into the
// paths that send several attachments to a model: the answer handler (generate-what-to-say) and the shared
// vision helper behind code-hint / brainstorm. Source-pinned, like the neighbouring IPC wiring tests; the
// behaviour itself is covered by FrameChangeGate.test.mjs and the replay benchmark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ipc = fs.readFileSync(path.join(root, 'electron/ipcHandlers.ts'), 'utf8');

test('the helper never touches the extension formula images and never throws', () => {
  const start = ipc.indexOf('async function dropDuplicateScreens(');
  assert.ok(start > 0);
  const body = ipc.slice(start, ipc.indexOf('async function optimizeImagesForVision(', start));
  assert.match(body, /FORMULA_IMAGE_PREFIX/);
  assert.match(body, /collapseNearDuplicateFrames/);
  assert.match(body, /catch\s*\{\s*return paths;/);
});

test('generate-what-to-say collapses the validated paths BEFORE the pre-pass / answer / record read them', () => {
  const handler = ipc.indexOf("\n    'generate-what-to-say',");
  assert.ok(handler > 0);
  const collapse = ipc.indexOf("dropDuplicateScreens(validatedImagePaths!, 'generate-what-to-say')", handler);
  const prepass = ipc.indexOf('getScreenUnderstandingService', handler);
  const answer = ipc.indexOf('runWhatShouldISay(', handler);
  assert.ok(collapse > handler, 'collapse is wired');
  assert.ok(collapse < prepass && collapse < answer, 'and runs before any consumer of the paths');
});

test('code-hint and brainstorm share optimizeImagesForVision, which collapses first', () => {
  const start = ipc.indexOf('async function optimizeImagesForVision(');
  const head = ipc.slice(start, start + 600);
  assert.match(head, /paths = await dropDuplicateScreens\(paths, handlerLabel\)/);
});
