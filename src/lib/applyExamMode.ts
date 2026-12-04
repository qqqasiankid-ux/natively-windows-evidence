import { enableExamMode } from './examMode.mjs';

let toggleGeneration = 0;

/** The settings toggles call the existing IPC setters through enableExamMode. */
export async function applyExamModeToggle(
  enabled: boolean,
  ui: {
    setUndetectable?: (on: boolean) => void;
    setFastResponse?: (on: boolean) => void;
    setExamMode?: (on: boolean) => void;
    onRejection?: (reason?: string) => void;
  } = {},
): Promise<void> {
  const myGeneration = ++toggleGeneration;
  const api = window.electronAPI;

  if (enabled) {
    const result: unknown = await api?.setExamMode(true).catch(() => undefined);
    if (toggleGeneration !== myGeneration) return;
    const accepted = typeof result === 'object' && result !== null &&
      'success' in result ? (result as any).success === true : result === true;
    if (!accepted) {
      const reason = typeof result === 'object' && result !== null && 'reason' in result
        ? (result as any).reason as string : undefined;
      ui.setExamMode?.(false);
      ui.onRejection?.(reason);
      return;
    }

    ui.setExamMode?.(true);
    ui.setUndetectable?.(true);
    try { localStorage.setItem('natively_undetectable', 'true'); } catch { /* storage unavailable */ }
    await api?.setUndetectable(true).catch((e: unknown) => console.warn('[ExamMode] setUndetectable failed:', e));
    if (toggleGeneration !== myGeneration) return;
    await api?.setDisguise('activity').catch((e: unknown) => console.warn('[ExamMode] setDisguise failed:', e));
    if (toggleGeneration !== myGeneration) return;
    await api?.setContentProtection(true).catch((e: unknown) => console.warn('[ExamMode] setContentProtection failed:', e));
    if (toggleGeneration !== myGeneration) return;
    ui.setFastResponse?.(true);
    await api?.setGroqFastTextMode(true).catch((e: unknown) => console.warn('[ExamMode] setGroqFastTextMode failed:', e));
    if (toggleGeneration !== myGeneration) return;
    return;
  }

  enableExamMode(false, {
    setUndetectable: (on) => {
      ui.setUndetectable?.(on);
      try { localStorage.setItem('natively_undetectable', String(on)); } catch { /* storage unavailable */ }
      void api?.setUndetectable(on).catch((e: unknown) => console.warn('[ExamMode] setUndetectable failed:', e));
    },
    setDisguise: (mode) => { void api?.setDisguise(mode).catch((e: unknown) => console.warn('[ExamMode] setDisguise failed:', e)); },
    setContentProtection: (on) => { void api?.setContentProtection(on).catch((e: unknown) => console.warn('[ExamMode] setContentProtection failed:', e)); },
    setFastResponse: (on) => {
      ui.setFastResponse?.(on);
      void api?.setGroqFastTextMode(on).catch((e: unknown) => console.warn('[ExamMode] setGroqFastTextMode failed:', e));
    },
    setExamMode: (on) => {
      ui.setExamMode?.(on);
      void api?.setExamMode(on).catch((e: unknown) => console.warn('[ExamMode] setExamMode failed:', e));
    },
  });
}
