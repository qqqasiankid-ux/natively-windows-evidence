import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveUndetectableSttProvider,
  localWhisperModelsReady,
} from '../undetectableSttPreference.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const ready = { onnxSupported: true, vcRuntimePresent: true, modelIds: ['Xenova/whisper-tiny.en'], isCached: () => true };

test('undetectable off keeps the cloud provider', () => {
  assert.equal(resolveUndetectableSttProvider({
    isUndetectable: false,
    configuredProvider: 'deepgram',
    localWhisperReady: true,
  }), 'deepgram');
});

test('undetectable prefers local whisper only when the model can run', () => {
  assert.equal(resolveUndetectableSttProvider({
    isUndetectable: true,
    configuredProvider: 'soniox',
    localWhisperReady: true,
  }), 'local-whisper');
  assert.equal(resolveUndetectableSttProvider({
    isUndetectable: true,
    configuredProvider: 'openai',
    localWhisperReady: false,
  }), 'openai');
});

test('an explicit local or off choice is left alone', () => {
  for (const configuredProvider of ['local-whisper', 'apple-speech', 'none']) {
    assert.equal(resolveUndetectableSttProvider({
      isUndetectable: true,
      configuredProvider,
      localWhisperReady: true,
    }), configuredProvider);
  }
});

test('readiness needs ONNX, the VC runtime, and every selected model on disk', () => {
  assert.equal(localWhisperModelsReady(ready), true);
  assert.equal(localWhisperModelsReady({ ...ready, onnxSupported: false }), false);
  assert.equal(localWhisperModelsReady({ ...ready, vcRuntimePresent: false }), false);
  assert.equal(localWhisperModelsReady({ ...ready, isCached: () => false }), false);
  assert.equal(localWhisperModelsReady({ ...ready, modelIds: ['a', 'b'], isCached: (id) => id === 'a' }), false);
  assert.equal(localWhisperModelsReady({ ...ready, modelIds: [] }), false);
});

test('createSTTProvider asks the preference helper', () => {
  const main = fs.readFileSync(path.join(repo, 'electron/main.ts'), 'utf8');
  const start = main.indexOf('private createSTTProvider(speaker');
  const body = main.slice(start, main.indexOf('stt.setRecognitionLanguage(sttLanguage);', start));
  assert.match(body, /resolveUndetectableSttProvider\(/);
  assert.match(body, /probeLocalWhisperReady\(/);
});
