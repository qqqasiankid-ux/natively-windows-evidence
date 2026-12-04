import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyExamModeToggle } from '../applyExamMode.ts';

async function runToggle(enabled, examResult, whilePending) {
  const calls = [];
  const storage = new Map();
  const previousWindow = globalThis.window;
  const previousLocalStorage = globalThis.localStorage;

  globalThis.window = {
    electronAPI: {
      setExamMode: async (on) => {
        calls.push(['ipc:examMode', on]);
        if (examResult instanceof Error) throw examResult;
        return examResult;
      },
      setUndetectable: async (on) => {
        calls.push(['ipc:undetectable', on]);
        return { success: true };
      },
      setDisguise: async (mode) => {
        calls.push(['ipc:disguise', mode]);
        return { success: true };
      },
      setContentProtection: async (on) => {
        calls.push(['ipc:contentProtection', on]);
        return { success: true };
      },
      setGroqFastTextMode: async (on) => {
        calls.push(['ipc:fastResponse', on]);
        return { success: true };
      },
    },
  };
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => {
      calls.push(['storage', key, String(value)]);
      storage.set(key, String(value));
    },
  };

  const ui = {
    setUndetectable: (on) => calls.push(['ui:undetectable', on]),
    setFastResponse: (on) => calls.push(['ui:fastResponse', on]),
    setExamMode: (on) => calls.push(['ui:examMode', on]),
    onRejection: (reason) => calls.push(['ui:rejection', reason]),
  };
  const toggle = (nextEnabled = enabled) => applyExamModeToggle(nextEnabled, ui);

  try {
    const pending = toggle();
    if (whilePending) await whilePending(() => toggle(false));
    await pending;
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    globalThis.localStorage = previousLocalStorage;
  }

  return { calls, storage };
}

test('exam mode enable waits for main acceptance before applying the stealth bundle', async () => {
  for (const examResult of [true, { success: true, enabled: true }]) {
    const { calls, storage } = await runToggle(true, examResult);
    assert.deepEqual(calls, [
      ['ipc:examMode', true],
      ['ui:examMode', true],
      ['ui:undetectable', true],
      ['storage', 'natively_undetectable', 'true'],
      ['ipc:undetectable', true],
      ['ipc:disguise', 'activity'],
      ['ipc:contentProtection', true],
      ['ui:fastResponse', true],
      ['ipc:fastResponse', true],
    ]);
    assert.equal(storage.get('natively_undetectable'), 'true');
  }
});

test('exam mode rejection applies no other settings and leaves the UI off', async () => {
  for (const examResult of [
    false,
    { success: false, enabled: false },
    { success: false, reason: 'stealth-proxy-missing' },
    new Error('ipc failed'),
  ]) {
    const { calls, storage } = await runToggle(true, examResult);
    const reason = examResult && typeof examResult === 'object' && !(examResult instanceof Error)
      ? examResult.reason
      : undefined;
    assert.deepEqual(calls, [
      ['ipc:examMode', true],
      ['ui:examMode', false],
      ['ui:rejection', reason],
    ]);
    assert.equal(storage.size, 0);
  }
});

test('a newer toggle cancels an in-flight exam mode enable', async () => {
  let release;
  const gated = new Promise((resolve) => { release = () => resolve({ success: true }); });
  const { calls } = await runToggle(true, gated, async (disable) => {
    await disable();
    release();
  });
  assert.deepEqual(calls, [
    ['ipc:examMode', true],
    ['ipc:disguise', 'none'],
    ['ipc:contentProtection', false],
    ['ui:examMode', false],
    ['ipc:examMode', false],
  ]);
});

test('exam mode disable still clears only the exam flag', async () => {
  const { calls, storage } = await runToggle(false, true);
  assert.deepEqual(calls, [
    ['ipc:disguise', 'none'],
    ['ipc:contentProtection', false],
    ['ui:examMode', false],
    ['ipc:examMode', false],
  ]);
  assert.equal(storage.size, 0);
});
