/**
 * Exam mode is a convenience composite. Turning it on applies the stealth
 * bundle through the existing setters. Turning it off restores the disguise
 * and content protection while leaving undetectable and fast response as-is.
 */

export const EXAM_QUICK_ANSWER_PREFIX =
  'This is an exam question. First line: the answer only (letter for multiple choice, True/False, or the shortest correct value). Second line: 1-sentence explanation. Nothing else.';

/**
 * @param {boolean} enabled
 * @param {{
 *   setUndetectable: (on: boolean) => unknown,
 *   setDisguise: (mode: 'terminal' | 'settings' | 'activity' | 'none') => unknown,
 *   setContentProtection: (on: boolean) => unknown,
 *   setFastResponse: (on: boolean) => unknown,
 *   setExamMode: (on: boolean) => unknown,
 * }} setters
 */
export function enableExamMode(enabled, setters) {
  if (enabled) {
    setters.setDisguise('activity');
    setters.setUndetectable(true);
    setters.setContentProtection(true);
    setters.setFastResponse(true);
  } else {
    setters.setDisguise('none');
    setters.setContentProtection(false);
  }
  setters.setExamMode(!!enabled);
}

/**
 * Exam delivery channel. Overlay always stays visible (content-protected).
 * @param {{ examMode?: boolean, phoneConnected?: boolean }} input
 * @returns {'phone-and-clipboard' | 'clipboard-only' | 'overlay'}
 */
export function examAnswerDelivery(input) {
  if (input && input.examMode && input.phoneConnected) return 'phone-and-clipboard';
  // Phone disconnect in exam mode: clipboard + overlay (overlay is content-protected)
  if (input && input.examMode) return 'clipboard-only';
  return 'overlay';
}

/**
 * Prepend the exam format. No-op when exam mode is off, so other prompts
 * stay byte-identical.
 * @param {string} systemPrompt
 * @param {boolean} examMode
 */
export function withExamQuickAnswer(systemPrompt, examMode) {
  const base = typeof systemPrompt === 'string' ? systemPrompt : '';
  if (!examMode) return base;
  if (base.startsWith(EXAM_QUICK_ANSWER_PREFIX)) return base;
  return base ? `${EXAM_QUICK_ANSWER_PREFIX}\n\n${base}` : EXAM_QUICK_ANSWER_PREFIX;
}
