// GoogleSTT: a stream error that lands AFTER main.ts has torn the channel down
// (googleSTT.stop(); googleSTT.removeAllListeners() on resume / device switch /
// end of meeting) must not throw. EventEmitter throws on emit('error') with no
// listener; from a gRPC stream callback that is an uncaughtException, which main
// answers by closing the database and exiting. The credential-failure emits were
// already guarded with listenerCount('error'); the generic stream-error emit was not.
//
// Same stub-client strategy as GoogleSttAuthFailureTerminal2026_10_05.test.mjs.
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/audio/__tests__/GoogleSttLateErrorAfterTeardown2026_12_03.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DUMMY_KEY = path.join(os.tmpdir(), `natively-stt-auth-test-sa-${process.pid}.json`);
fs.writeFileSync(
  DUMMY_KEY,
  JSON.stringify({
    type: 'service_account',
    project_id: 'natively-stt-test',
    private_key_id: 'test',
    private_key: '-----BEGIN PRIVATE KEY-----\nMIIBVAIBADAN\n-----END PRIVATE KEY-----\n',
    client_email: 'test@natively-stt-test.iam.gserviceaccount.com',
    client_id: '0',
    token_uri: 'https://oauth2.googleapis.com/token',
  }),
);
process.env.GOOGLE_APPLICATION_CREDENTIALS = DUMMY_KEY;
process.env.GOOGLE_SDK_NODE_LOGGING = 'off';
process.on('unhandledRejection', (err) => {
  const msg = String(err && (err.message || err));
  if (/metadata|ENOTFOUND|ECONNREFUSED|EHOSTUNREACH|could not load the default credentials|GoogleAuth|fetch failed|network timeout|invalid_grant|DECODER|private key/i.test(msg)) {
    return; // expected stray SpeechClient auth artifact; no RPC is ever made here
  }
  throw err;
});
process.on('exit', () => { try { fs.unlinkSync(DUMMY_KEY); } catch { /* ignore */ } });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distRoot = path.resolve(__dirname, '../../../dist-electron/electron/audio');
const { GoogleSTT } = await import(pathToFileURL(path.join(distRoot, 'GoogleSTT.js')).href);

function makeFakeStream() {
  const handlers = new EventEmitter();
  const stream = {
    destroyed: false,
    writable: true,
    write() { return true; },
    end() { },
    destroy() { stream.destroyed = true; },
    on(event, fn) { handlers.on(event, fn); return stream; },
    /** Fire an error the way the real stream would. Pass code=undefined for a codeless (auth) error. */
    fail(code, message) {
      const err = new Error(message ?? `fake grpc error ${code}`);
      if (code !== undefined) err.code = code;
      handlers.emit('error', err);
    },
  };
  return stream;
}

function makeStt() {
  const stt = new GoogleSTT('test');
  const requests = [];
  const streams = [];
  const emitted = [];
  // The recording stub. Kept as a named value so a test that calls the REAL
  // setCredentials() (which installs a live SpeechClient and would open real
  // auth handles that hang `node --test`) can immediately re-stub.
  const stubClient = {
    streamingRecognize(request) {
      requests.push(request);
      const s = makeFakeStream();
      streams.push(s);
      return s;
    },
  };
  const restub = () => { stt.client = stubClient; };
  restub();
  stt.on('error', (err) => emitted.push(err));
  return { stt, requests, streams, emitted, restub };
}


test('a transient stream error after removeAllListeners() is logged, not thrown', () => {
  const { stt, streams } = makeStt();
  stt.start();
  stt.removeAllListeners(); // exactly what main.ts does after stop()
  const realError = console.error;
  console.error = () => {};
  try {
    assert.doesNotThrow(() => streams[0].fail(14, 'UNAVAILABLE: No connection established'));
    assert.doesNotThrow(() => streams[0].fail(7, 'PERMISSION_DENIED'));
  } finally { console.error = realError; stt.stop(); }
});

test('with a listener attached the same error still reaches it', () => {
  const { stt, streams, emitted } = makeStt();
  stt.start();
  streams[0].fail(14, 'UNAVAILABLE');
  assert.equal(emitted.length, 1);
  stt.stop();
});
