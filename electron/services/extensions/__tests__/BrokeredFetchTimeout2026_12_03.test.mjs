// The main process proxies an extension's fetch(). A hung server used to pin
// that request (socket + a pending broker reply) for as long as the server
// cared to stay silent, because the brokered fetch had no deadline.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/services/extensions/__tests__/BrokeredFetchTimeout2026_12_03.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const base = path.resolve(__dirname, '../../../../dist-electron/electron/services/extensions');
const { createExtensionHost } = require(path.join(base, 'ExtensionHost.js'));
const { createPermissionBroker } = require(path.join(base, 'PermissionBroker.js'));

const tick = () => new Promise((r) => setImmediate(r));
const servers = [];
after(() => { for (const s of servers) { s.closeAllConnections?.(); s.close(); } });

test('a brokered fetch to a hung server is answered with an error within the deadline and frees the socket', async () => {
  const state = { hits: 0, closed: 0 };
  const server = http.createServer((req) => { state.hits++; req.socket.on('close', () => state.closed++); });
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));

  const listeners = {};
  const child = {
    pid: 1, sent: [], postMessage(m) { child.sent.push(m); }, kill() { return true; },
    on(e, fn) { (listeners[e] ||= []).push(fn); },
    emit(e, ...a) { (listeners[e] || []).forEach((f) => f(...a)); },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-host-'));
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dist', 'index.js'), 'module.exports = {};');
  const host = createExtensionHost({
    manifest: {
      id: 'x', name: 'X', version: '1.0.0', apiVersion: '1', type: 'reranker', entrypoint: 'dist/index.js', author: 'community',
      homepage: 'https://github.com/example/x', engines: { natively: '>=2.8.0' }, permissions: ['network.localhost'], allowedBinaries: [], models: [],
    },
    extensionDir: dir, modelDir: path.join(dir, 'models'), broker: createPermissionBroker('darwin'), config: {},
    timeouts: { initMs: 200, rerankMs: 200, disposeMs: 20, brokeredFetchMs: 150 },
    forkOverride: () => child,
  });
  const started = host.start();
  await tick();
  child.emit('message', { direction: 'extension-to-host', id: 0, body: { kind: 'ready' } });
  await tick();
  const init = child.sent.filter((m) => m.body?.kind === 'init').pop();
  child.emit('message', { direction: 'extension-to-host', id: init.id, body: { kind: 'init', ok: true } });
  await started;

  const port = server.address().port;
  child.emit('message', {
    direction: 'extension-to-host', id: 9,
    body: { kind: 'broker', request: { kind: 'network.connect', host: '127.0.0.1', port }, payload: { url: `http://127.0.0.1:${port}/` } },
  });
  const t0 = Date.now();
  while (!child.sent.find((m) => m.id === 9) && Date.now() - t0 < 2000) await new Promise((r) => setTimeout(r, 20));
  const reply = child.sent.find((m) => m.id === 9);
  assert.ok(reply, 'no reply: the brokered fetch never gave up');
  assert.equal(reply.body.ok, false);
  assert.match(reply.body.reason, /timed out|timeout|aborted/i);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(state.hits, 1);
  assert.equal(state.closed, 1, 'aborted request must close its socket');
  await host.stop();
});
