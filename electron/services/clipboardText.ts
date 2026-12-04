import { clipboard } from 'electron';

/** Body of the `clipboard:write-text` IPC. Exam-mode delivery uses the same write. */
export function writeClipboardText(text: unknown): { success: boolean } {
  if (typeof text !== 'string' || !text || text.length > 2_000_000) return { success: false };
  try {
    clipboard.writeText(text);
  } catch {
    return { success: false };
  }
  return { success: true };
}
