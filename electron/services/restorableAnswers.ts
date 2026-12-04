// Main-process memory of the answers that were actually shown, so a renderer
// crash (render-process-gone) can be reloaded and rehydrated instead of coming
// back as an empty overlay. The renderer is not trusted to remember: it is the
// thing that crashed. Bounded and in-memory only (an answer is meeting-scoped,
// not persisted history — that lives in the meeting journal/DB).

export type RestorableAnswerKind = 'suggested' | 'manual' | 'refined';

export interface RestorableAnswer {
  kind: RestorableAnswerKind;
  answer: string;
  question: string;
  /** Epoch ms, for the renderer's staleness label and the snapshot window. */
  at: number;
}

export const MAX_RESTORABLE_ANSWERS = 20;
export const RESTORABLE_ANSWER_MAX_AGE_MS = 30 * 60_000;

export class RestorableAnswerCache {
  private rows: RestorableAnswer[] = [];

  constructor(
    private readonly max = MAX_RESTORABLE_ANSWERS,
    private readonly maxAgeMs = RESTORABLE_ANSWER_MAX_AGE_MS,
  ) {}

  record(kind: RestorableAnswerKind, answer: unknown, question: unknown, at = Date.now()): void {
    if (typeof answer !== 'string' || answer.trim() === '') return;
    const row: RestorableAnswer = {
      kind,
      answer,
      question: typeof question === 'string' ? question : '',
      at,
    };
    // A regeneration of the same turn replaces the identical tail instead of
    // stacking duplicate rows into the restored overlay.
    const tail = this.rows[this.rows.length - 1];
    if (tail && tail.kind === kind && tail.answer === answer && tail.question === row.question) {
      this.rows[this.rows.length - 1] = row;
      return;
    }
    this.rows.push(row);
    if (this.rows.length > this.max) this.rows.splice(0, this.rows.length - this.max);
  }

  snapshot(now = Date.now()): RestorableAnswer[] {
    this.rows = this.rows.filter((row) => now - row.at <= this.maxAgeMs);
    return this.rows.map((row) => ({ ...row }));
  }

  clear(): void {
    this.rows = [];
  }
}
