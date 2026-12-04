// BYOK-only mode (NATIVELY_BYOK_ONLY=1): no traffic to the managed backend.
//
// The app can run entirely on the user's own OpenAI/Anthropic/Gemini/OpenRouter/
// Ollama keys. In that mode any call to the vendor's managed endpoints is
// pointless at best and a privacy surprise at worst, so every global `fetch` to
// a proprietary host is answered locally with 503 `byok_only` — identical in
// shape to an outage, so existing callers fall back/word the failure as usual.
//
// Only the managed hosts are blocked. Provider, OAuth, updater and localhost
// traffic is untouched. Record-only by default; the switch is explicit.

const MANAGED_HOSTS = [
  'natively.software',
  'natively.workers.dev',
];

export function isManagedHost(host: string): boolean {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  return MANAGED_HOSTS.some((suffix) => h === suffix || h.endsWith(`.${suffix}`));
}

/** Env override or the persisted `byokOnly` setting; safe before SettingsManager exists. */
export function byokOnlyEnabled(): boolean {
  if (process.env.NATIVELY_BYOK_ONLY === '1') return true;
  try {
    const { SettingsManager } = require('../services/SettingsManager') as typeof import('../services/SettingsManager');
    return SettingsManager.getInstance().get('byokOnly') === true;
  } catch {
    return false;
  }
}

/** Wrap fetch so managed hosts never leave the machine. Idempotent; the mode is
 *  re-read per request, so turning the setting off takes effect immediately. */
export function installByokOnlyFetchGuard(
  target: typeof fetch = globalThis.fetch,
  enabled: () => boolean = byokOnlyEnabled,
): typeof fetch {
  if ((globalThis as any).__nativelyByokGuardInstalled) return target;
  (globalThis as any).__nativelyByokGuardInstalled = true;
  const wrapped = (async (input: any, init?: any) => {
    let host = '';
    try {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input?.url ?? '';
      host = new URL(raw).hostname;
    } catch { /* non-URL input: leave it to the original */ }
    if (host && enabled() && isManagedHost(host)) {
      return new Response(JSON.stringify({ ok: false, error: 'byok_only' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }
    return target(input, init);
  }) as typeof fetch;
  globalThis.fetch = wrapped;
  return wrapped;
}

export const BYOK_ONLY = (): boolean => process.env.NATIVELY_BYOK_ONLY === '1';
