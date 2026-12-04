/**
 * When answer generation should use the local Ollama runtime.
 *
 * Two opt-ins, both valid in a packaged build (the old `!app.isPackaged`
 * gate on USE_OLLAMA blocked that):
 *   - USE_OLLAMA=true, and the user has not saved a different model
 *   - a saved model id from the picker (`ollama-<tag>` or `ollama:<tag>`)
 *
 * autoStartOllama only starts the daemon (main.ts). It does not by itself
 * redirect answers away from a cloud model the user picked.
 * A saved non-Ollama model wins over the env var so a stray shell variable
 * cannot override Settings.
 */

export function ollamaTagFromModelId(modelId) {
  if (typeof modelId !== 'string') return null;
  const prefix = modelId.startsWith('ollama-') ? 'ollama-'
    : modelId.startsWith('ollama:') ? 'ollama:'
    : null;
  if (!prefix) return null;
  const tag = modelId.slice(prefix.length);
  return tag ? tag : null;
}

export function isOllamaAnswerModel(modelId) {
  return ollamaTagFromModelId(modelId) !== null;
}

export function shouldAnswerWithOllama({ useOllamaEnv, explicitDefaultModel } = {}) {
  if (isOllamaAnswerModel(explicitDefaultModel)) return true;
  return useOllamaEnv === 'true' && !explicitDefaultModel;
}
