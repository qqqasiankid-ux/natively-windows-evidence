/**
 * Undetectable (exam) mode prefers on-device Whisper over a cloud STT socket.
 *
 * Preference only: a missing model, or hardware that cannot load ONNX, leaves
 * the user's cloud provider in place. Apple Speech and an explicit "off" stay
 * as chosen. Undetectable off never changes the provider.
 */

const KEEP_AS_CHOSEN = new Set(['local-whisper', 'apple-speech', 'none']);

export function resolveUndetectableSttProvider({
  isUndetectable,
  configuredProvider,
  localWhisperReady,
} = {}) {
  const configured = typeof configuredProvider === 'string' && configuredProvider
    ? configuredProvider
    : 'none';
  if (!isUndetectable) return configured;
  if (KEEP_AS_CHOSEN.has(configured)) return configured;
  if (localWhisperReady) return 'local-whisper';
  return configured;
}

/** True when every selected local model is on disk and this machine can load ONNX. */
export function localWhisperModelsReady({
  onnxSupported,
  vcRuntimePresent,
  modelIds,
  isCached,
} = {}) {
  if (onnxSupported !== true || vcRuntimePresent !== true) return false;
  const ids = Array.isArray(modelIds)
    ? modelIds.filter((id) => typeof id === 'string' && id.length > 0)
    : [];
  if (ids.length === 0 || typeof isCached !== 'function') return false;
  return ids.every((id) => isCached(id) === true);
}

/** Live check. Lazy-requires Electron-touching modules so unit tests can import the pure helpers. */
export function probeLocalWhisperReady() {
  try {
    const { onnxRuntimeSupportedOnThisMac } = require('./whisper/onnxMacSupport');
    const { listMissingVcRuntimeDlls } = require('./whisper/windowsVcRuntime');
    const { isModelCached, selectedLocalModelIds } = require('./whisper/modelManager');
    const { resolveInferenceConfig } = require('./whisper/inferenceConfig');
    const { SettingsManager } = require('../services/SettingsManager');
    let dtype;
    try { dtype = resolveInferenceConfig().dtype; } catch { dtype = undefined; }
    const ids = selectedLocalModelIds((key) => SettingsManager.getInstance().get(key));
    return localWhisperModelsReady({
      onnxSupported: onnxRuntimeSupportedOnThisMac() === true,
      vcRuntimePresent: listMissingVcRuntimeDlls().length === 0,
      modelIds: ids,
      isCached: (id) => isModelCached(id, dtype),
    });
  } catch {
    return false;
  }
}
