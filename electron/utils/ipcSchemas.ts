// Zod schemas for the IPC arguments where a renderer bug or a compromised
// renderer could otherwise hand the main process an arbitrary value: a URL the
// OS will open, a model id the LLM helper will route. The handlers parse with
// these schemas and refuse before touching shell / settings / providers.
//
// Pure: no Electron imports, so both platform branches use the same rules.
import { z } from 'zod';

/** `shell.openExternal` may only receive a real, bounded URL on an allowed scheme. */
export const ExternalUrlSchema = z.url().max(2048).refine((value) => {
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'https:' || protocol === 'x-apple.systempreferences:';
  } catch {
    return false;
  }
}, 'allowed scheme');

/** A model id is a short selector, never a path or a JSON blob. */
export const ModelIdSchema = z.string().min(1).max(256);

/** A pasted provider/licence key: bounded, no control characters. */
export const ApiKeySchema = z.string().min(1).max(4096).refine((s) => !/[\u0000-\u001f]/.test(s), 'control characters');

/** The key box also accepts '' to clear the stored key. */
export const ApiKeyInputSchema = z.string().max(4096).refine((s) => !/[\u0000-\u001f]/.test(s), 'control characters');

/** The free-form value of `set-model`'s companion setters; callers refine further. */
export const ShortStringSchema = z.string().max(512);

export function parseIpc<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}

/** Settings the renderer is allowed to write (mirrors ipcHandlers' allowlist). */
export const RendererSettingKeySchema = z.enum([
  'isUndetectable', 'stealthProxy', 'disguiseMode', 'examMode', 'examDeliveryMode', 'byokOnly', 'sessionTokenCap',
]);

export const DisguiseModeSchema = z.enum(['none', 'terminal', 'settings', 'activity']);

/** Validate a renderer settings write by key: booleans, enums, bounded strings. */
export function parseRendererSetting(
  keyRaw: unknown,
  valueRaw: unknown,
): { key: z.infer<typeof RendererSettingKeySchema>; value: boolean | string | number } | null {
  const key = parseIpc(RendererSettingKeySchema, keyRaw);
  if (key === null) return null;
  if (key === 'isUndetectable' || key === 'examMode' || key === 'byokOnly') {
    const value = parseIpc(z.boolean(), valueRaw);
    return value === null ? null : { key, value };
  }
  if (key === 'sessionTokenCap') {
    const value = parseIpc(z.number().int().min(0).max(10_000_000), valueRaw);
    return value === null ? null : { key, value };
  }
  if (key === 'disguiseMode') {
    const value = parseIpc(DisguiseModeSchema, valueRaw);
    return value === null ? null : { key, value };
  }
  const value = parseIpc(z.string().max(256), valueRaw);
  return value === null ? null : { key, value };
}

/**
 * Channels whose FIRST renderer argument has a strict shape. The central
 * safeHandle guard parses it before the handler runs, so a renderer bug cannot
 * hand the main process an object where an id/array belongs.
 */
export const IPC_FIRST_ARG_SCHEMAS = new Map<string, z.ZodTypeAny>([
  ['delete-meeting', z.string().min(1).max(128)],
  ['modes:set-active', z.string().min(1).max(128).nullable()],
  ['switch-to-custom-provider', z.string().min(1).max(128)],
  ['switch-to-ollama', z.string().max(256).optional()],
  ['set-disabled-providers', z.array(z.string().max(128)).max(100)],
  ['set-cloud-enabled-models', z.string().min(1).max(128)],
]);

/** Parse the registered first argument; null means "refuse this call". */
export function parseFirstArg(channel: string, value: unknown): { ok: boolean; value?: unknown } {
  const schema = IPC_FIRST_ARG_SCHEMAS.get(channel);
  if (!schema) return { ok: true, value };
  const result = schema.safeParse(value);
  return result.success ? { ok: true, value: result.data } : { ok: false };
}
