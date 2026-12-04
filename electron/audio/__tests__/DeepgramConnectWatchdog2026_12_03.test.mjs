// DeepgramStreamingSTT: a TCP connect that succeeds but whose TLS/upgrade never
// completes (captive portal, middlebox, half-dead Wi-Fi) used to leave
// isConnecting=true forever: the SDK's ws client has no handshake timeout, no
// Close/Error event ever fires, and neither reconnect nor sendAudio's lazy
// connect may run while isConnecting is set. Transcription died silently.
//
// Fault injection: every net connect to :443 is redirected to a local server
// that accepts the socket and never answers, so the real SDK + ws + tls stack
// stalls exactly like that. No internet, no privileged port.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/audio/__tests__/DeepgramConnectWatchdog2026_12_03.test.mjs
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const origLoad = Module._load;
Module._load = function patchedLoad(request) {
  if (request === 'electron') return { app: { getAppPath: () => '/tmp/fake-natively-app', isPackaged: false, isReady: () => false, getPath: () => '/tmp' } };
  return origLoad.apply(this, arguments);
};
const { DeepgramStreamingSTT } = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/audio/DeepgramStreamingSTT.js')).href);

const sockets = new Set();
const hung = net.createServer((s) => { sockets.add(s); s.on('error', () => {}); });
await new Promise((r) => hung.listen(0, '127.0.0.1', r));
const hungPort = hung.address().port;
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = args[0];
  if (o && typeof o === 'object' && o.port === 443) args[0] = { ...o, port: hungPort, host: '127.0.0.1', lookup: undefined };
  return realConnect.apply(this, args);
};
after(() => { net.Socket.prototype.connect = realConnect; for (const s of sockets) s.destroy(); hung.close(); });

const realSetTimeout = globalThis.setTimeout;
test('a handshake that never completes is abandoned and retried with backoff', async () => {
  const stt = new DeepgramStreamingSTT('dg-test');
  stt.on('error', () => {});
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    stt.start();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => realSetTimeout(r, 150)); // let the real socket connect to the silent server
    assert.equal(stt.isConnecting, true, 'precondition: connect is in flight');
    mock.timers.tick(60_000);
    assert.equal(stt.isConnecting, false, 'the stalled connect must be abandoned');
    assert.equal(stt.reconnectAttempts, 1, 'and counted against the bounded reconnect ladder');
    assert.ok(stt.reconnectTimer, 'a backoff retry must be armed');
  } finally {
    mock.timers.reset();
    stt.stop();
  }
});
