// GoogleSTT's write()-driven lazy reconnect: a retryable stream failure (network
// down: gRPC UNAVAILABLE) was answered by a fresh stream on the next chunk once a
// second had passed since the last attempt — one dial a second, with no backoff
// and no end, for as long as audio keeps arriving. Now: backoff with jitter
// (1 s doubling to 30 s), a cap on consecutive failed openings that ends in ONE
// terminal typed error (main shows "failed", sttFailover can move on), and the
// counter resets on any transcript, an idle timeout, a long-lived stream or a
// fresh start().
//
// Same stub-client strategy as GoogleSttAuthFailureTerminal2026_10_05.test.mjs.
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/audio/__tests__/GoogleSttLazyReconnectBounded2026_12_03.test.mjs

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
    data() { handlers.emit('data', { results: [{ isFinal: false, alternatives: [{ transcript: 'hello', confidence: 0.9 }] }] }); },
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



const realNow = Date.now;
const realConsole = { log: console.log, warn: console.warn, error: console.error };
const chunk = Buffer.alloc(640, 1); // real audio, never the all-zero keepalive
let t = 1_000_000;

/** A GoogleSTT whose clock is `t`; every stream it opens is handed to `onStream(stream, index)` at the moment it opens. */
function rig(onStream) {
  Date.now = () => t;
  console.log = console.warn = console.error = () => {}; // thousands of simulated dials
  const r = makeStt();
  const connectAt = [];
  let seen = 0;
  const pump = () => { while (seen < r.streams.length) { connectAt.push(t); onStream?.(r.streams[seen], seen, r); seen++; } };
  /** Audio every 100 ms of simulated time. */
  const run = (ms) => { for (let i = 0; i < ms / 100; i++) { t += 100; r.stt.write(chunk); pump(); } };
  return { ...r, connectAt, pump, run };
}
const restore = () => { Date.now = realNow; Object.assign(console, realConsole); };

test('a network that stays down: backed-off dials, a bounded number of them, one terminal error, then silence', () => {
  const r = rig((s) => s.fail(14, 'UNAVAILABLE: no connection'));
  try {
    r.stt.start(); r.pump();
    r.run(10 * 60_000); // ten minutes of audio against a dead network
    const gaps = r.connectAt.map((at, i) => at - (r.connectAt[i - 1] ?? at)).slice(1);
    assert.ok(r.streams.length <= 10, `${r.streams.length} dials in 10 min: unbounded`);
    // After failure k the wait is jittered into [exp/2, exp] (exp = 1 s doubling, 30 s ceiling), never under the old 1 s floor; +100 ms is the test's tick.
    gaps.forEach((g, i) => {
      const exp = Math.min(30_000, 1_000 * 2 ** i);
      assert.ok(g >= Math.max(1_000, exp / 2) && g <= Math.max(1_000, exp) + 100, `dial ${i + 2} came ${g} ms after the previous; expected within [${exp / 2}, ${exp}]`);
    });
    assert.ok(Math.max(...gaps) > 10_000, `the gap actually grows, saw ${Math.max(...gaps)}`);
    const terminal = r.emitted.filter((e) => e.terminal === true);
    assert.equal(terminal.length, 1, 'exactly one terminal error');
    assert.equal(r.emitted.at(-1), terminal[0], 'and it is the last thing said');
    const dials = r.streams.length;
    r.run(5 * 60_000);
    assert.equal(r.streams.length, dials, 'no dial after giving up');

    // An explicit start() (the user restarts the meeting) re-arms a fresh budget.
    r.stt.stop(); r.stt.start(); r.pump();
    assert.ok(r.streams.length > dials, 'start() must be able to retry again');
  } finally { r.stt.stop(); restore(); }
});

test('Google\'s own 10 s no-audio timeout never counts: it can recur for hours and the next chunk reconnects at once', () => {
  const r = rig((s) => s.fail(11, 'Audio Timeout Error: Long duration elapsed without audio'));
  try {
    r.stt.start(); r.pump();
    r.run(30 * 60_000);
    assert.equal(r.emitted.length, 0, 'benign, not re-emitted');
    const gaps = r.connectAt.map((at, i) => at - (r.connectAt[i - 1] ?? at)).slice(1);
    assert.ok(Math.max(...gaps) <= 1_200, `no backoff for a benign timeout, saw ${Math.max(...gaps)}`);
    assert.ok(r.streams.length > 1000, 'still reconnects on the next chunk');
  } finally { r.stt.stop(); restore(); }
});

test('a stream that delivers a transcript resets the budget: the next failure reconnects after ~1 s again', () => {
  // streams 0-3 fail at once; stream 4 produces text, then fails; stream 5+ fail at once.
  const r = rig((s, i) => { if (i === 4) { s.data(); s.fail(14, 'UNAVAILABLE'); } else s.fail(14, 'UNAVAILABLE'); });
  try {
    r.stt.start(); r.pump();
    r.run(5 * 60_000);
    const gaps = r.connectAt.map((at, i) => at - (r.connectAt[i - 1] ?? at)).slice(1);
    assert.ok(gaps[3] > 4_000 - 1, `after four failures the wait has grown: ${gaps.slice(0, 8)}`);
    assert.ok(gaps[4] <= 1_200, `the transcript reset it: ${gaps.slice(0, 8)}`);
  } finally { r.stt.stop(); restore(); }
});
