// Build the TelemetryService sink list.
//
// PRIVACY CONTRACT: the only sink is local JSONL, written to the app's own
// userData folder. There is deliberately NO remote (PostHog / Axiom / Sentry /
// any third-party) sink and no environment variable that can add one — a build
// cannot ship captured or usage data to a third party through this module. Do
// not reintroduce a remote sink here; first-party calls (licensing, AI proxy)
// live elsewhere and are not telemetry.
//
// Dependency-free (no electron / SettingsManager imports) so it can be
// unit-tested in bare `node --test`.

export function buildTelemetrySinks(): Array<{ name: 'local-jsonl'; enabled: true }> {
  return [{ name: 'local-jsonl', enabled: true }];
}
