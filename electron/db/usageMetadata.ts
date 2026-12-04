/*
 * ai_interactions.metadata_json, read and written in one place.
 *
 * Only text metadata is stored. Screenshot previews stay out of SQLite; legacy
 * { items?, images? } rows remain readable for backwards compatibility.
 */

const isPreviewUrl = (value: unknown): value is string =>
    typeof value === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(value);

/** The metadata_json to store for a usage entry, or null for none. */
export function encodeUsageMetadata(usage: { type?: string; answer?: unknown; items?: unknown; images?: unknown }): string | null {
    let items: unknown[] | undefined;
    if (Array.isArray(usage.items)) items = usage.items;
    else if (usage.type === 'followup_questions' && Array.isArray(usage.answer)) items = usage.answer;
    // Screenshots are volatile; `images` is intentionally never persisted.
    return items ? JSON.stringify(items) : null;
}

/** Reads either form back. Anything unexpected yields no items and no images. */
export function decodeUsageMetadata(json: string | null | undefined): { items?: string[]; images?: string[] } {
    if (!json) return {};
    let parsed: unknown;
    try { parsed = JSON.parse(json); } catch { return {}; }
    if (Array.isArray(parsed)) return { items: parsed };
    if (!parsed || typeof parsed !== 'object') return {};
    const obj = parsed as { items?: unknown; images?: unknown };
    const out: { items?: string[]; images?: string[] } = {};
    if (Array.isArray(obj.items)) out.items = obj.items;
    if (Array.isArray(obj.images)) {
        const images = obj.images.filter(isPreviewUrl);
        if (images.length > 0) out.images = images;
    }
    return out;
}
