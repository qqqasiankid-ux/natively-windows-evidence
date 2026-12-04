let _undetectable = false;

export function setRendererUndetectable(on: boolean): void { _undetectable = on; }
export function isRendererUndetectable(): boolean { return _undetectable; }

/** Returns brandName when visible, neutral fallback when undetectable. */
export function brandOrNeutral(brandName: string, neutral = 'App'): string {
  return _undetectable ? neutral : brandName;
}

/** Replaces brand mentions inside a complete user-visible string. */
export function neutralizeBrandText(text: string): string {
  if (!_undetectable) return text;
  return text
    .replace(/\bNatively API\b/g, 'Managed API')
    .replace(/\bNatively Pro\b/g, 'Pro')
    .replace(/\bNatively\b/g, 'App');
}
