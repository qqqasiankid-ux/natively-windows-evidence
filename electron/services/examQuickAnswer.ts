import { withExamQuickAnswer } from '../../src/lib/examMode.mjs';

/** Exam format for the screenshot→answer prompt only. Other callers stay unchanged. */
export function withExamScreenshotAnswer(systemPrompt: string): string {
  try {
    const { SettingsManager } = require('./SettingsManager') as typeof import('./SettingsManager');
    return withExamQuickAnswer(systemPrompt, SettingsManager.getInstance().get('examMode') === true);
  } catch {
    return systemPrompt;
  }
}
