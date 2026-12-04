// SttFailover probe: while a stand-in leads, the primary was restarted every
// 60 s with no end and no backoff (60 fresh connections an hour, per channel,
// against a provider that is down or rate-limiting). It now backs off, stops
// after a bounded number of attempts (the stand-in keeps leading; main's own
// reconnect still hands the channel back at the primary's first final), and
// stop() cancels the timer.
//
// Run with: NATIVELY_CORE_SMOKE=1 node scripts/build-electron.js && node --test electron/audio/__tests__/SttFailoverProbeBounded2026_12_03.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { SttFailover } = require(path.resolve(__dirname, '../../../dist-electron/electron/audio/sttFailover.js'));

const MIN = 60_000;

function rig(options = {}) {
  let t = 0;
  const timers = new Map();
  let seq = 0;
  const probesAt = [];
  const logs = [];
  const stand = Object.assign(new EventEmitter(), { setSampleRate() {}, start() {}, write() {}, stop() {} });
  const failover = new SttFailover({
    source: 'mic',
    primary: 'soniox',
    candidates: () => ['deepgram'],
    create: () => stand,
    onTranscript: () => {},
    onStatus: () => {},
    restartPrimary: () => { probesAt.push(t); },
    now: () => t,
    setInterval: (fn, ms) => { const id = ++seq; timers.set(id, { fn, ms, next: t + ms }); return id; },
    clearInterval: (id) => timers.delete(id),
    log: (line) => logs.push(line),
  }, { probeMs: MIN, ...options });
  const advance = (ms) => {
    const end = t + ms;
    while (true) {
      const due = [...timers.values()].filter((iv) => iv.next <= end).sort((a, b) => a.next - b.next)[0];
      if (!due) break;
      t = due.next; due.next += due.ms; due.fn();
    }
    t = end;
  };
  return { failover, advance, timers, probesAt, logs };
}

test('a primary that never comes back is probed with growing gaps, a bounded number of times, then the timer is gone', () => {
  const { failover, advance, timers, probesAt, logs } = rig();
  assert.equal(failover.engage(), true);
  advance(6 * 60 * MIN); // six hours of outage
  const gaps = probesAt.map((at, i) => at - (probesAt[i - 1] ?? 0));
  assert.deepEqual(gaps.slice(0, 3), [MIN, MIN, MIN], 'a short outage is still probed every minute at first');
  assert.ok(gaps.every((g, i) => i === 0 || g >= gaps[i - 1]), `gaps must never shrink: ${gaps.map((g) => g / MIN)}`);
  assert.ok(Math.max(...gaps) <= 8 * MIN, `gap ceiling is 8 min, saw ${Math.max(...gaps) / MIN}`);
  assert.ok(Math.max(...gaps) > MIN, 'the gap actually grows');
  assert.ok(probesAt.length <= 20, `probes must be bounded, saw ${probesAt.length} in 6 h`);
  assert.equal(timers.size, 0, 'the probe timer is cancelled once the budget is spent, not left ticking');
  assert.equal(failover.active, true, 'the stand-in keeps leading');
  assert.equal(logs.filter((l) => /probe/i.test(l) && /stop|giv|enough|no more/i.test(l)).length, 1, 'said once');
});

test('stop() cancels the probe timer and a later outage starts from the quick cadence again', () => {
  const { failover, advance, timers, probesAt } = rig();
  failover.engage();
  advance(10 * MIN);
  const before = probesAt.length;
  assert.ok(before >= 4);
  failover.stop();
  assert.equal(timers.size, 0, 'dispose cancels the timer');
  advance(60 * MIN);
  assert.equal(probesAt.length, before, 'no probe after stop()');

  failover.engage();
  const start = probesAt.length;
  advance(MIN);
  assert.equal(probesAt.length, start + 1, 'the backoff restarts with the next outage');
});
