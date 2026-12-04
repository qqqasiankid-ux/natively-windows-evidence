export declare const EXAM_QUICK_ANSWER_PREFIX: string;

export declare function enableExamMode(enabled: boolean, setters: {
  setUndetectable: (on: boolean) => unknown;
  setDisguise: (mode: 'terminal' | 'settings' | 'activity' | 'none') => unknown;
  setContentProtection: (on: boolean) => unknown;
  setFastResponse: (on: boolean) => unknown;
  setExamMode: (on: boolean) => unknown;
}): void;

export declare function examAnswerDelivery(input: {
  examMode?: boolean;
  phoneConnected?: boolean;
}): 'phone-and-clipboard' | 'clipboard-only' | 'overlay';

export declare function withExamQuickAnswer(systemPrompt: string, examMode: boolean): string;
