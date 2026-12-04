// Per-session AI budget (token proxy).
//
// A meeting can generate an unbounded number of automatic answers, and every one
// is a paid provider call. `sessionTokenCap` (or NATIVELY_SESSION_TOKEN_CAP)
// caps the estimated tokens a single meeting may spend; once reached, further
// automatic/manual AI calls are refused in the main process instead of billing.
//
// Token counts are ESTIMATED from characters (~4 chars/token) because not every
// provider reports usage. That is the right trade-off for a spending guard: it
// is deterministic, works for streaming and non-streaming providers alike, and
// errs on the side of stopping earlier for CJK-heavy text.
//
// 0 / unset = unlimited (the pre-existing behaviour).

export const CHARS_PER_TOKEN = 4;

export interface SessionBudgetSnapshot {
  /** 0 when unlimited. */
  capTokens: number;
  spentTokens: number;
  remainingTokens: number;
  exhausted: boolean;
  refusedCalls: number;
}

export function estimateTokensFromText(text: unknown): number {
  if (typeof text !== 'string' || text.length === 0) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export class SessionTokenBudget {
  private spent = 0;
  private refused = 0;

  constructor(private capTokens = 0) {
    this.capTokens = Number.isFinite(capTokens) && capTokens > 0 ? Math.floor(capTokens) : 0;
  }

  /** Change the cap live (Settings); spend is preserved. */
  setCap(capTokens: number): void {
    this.capTokens = Number.isFinite(capTokens) && capTokens > 0 ? Math.floor(capTokens) : 0;
  }

  get enabled(): boolean {
    return this.capTokens > 0;
  }

  get exhausted(): boolean {
    return this.enabled && this.spent >= this.capTokens;
  }

  remainingTokens(): number {
    return this.enabled ? Math.max(0, this.capTokens - this.spent) : Number.POSITIVE_INFINITY;
  }

  /** Record the estimated cost of an answer that was actually produced. */
  recordAnswer(question: unknown, answer: unknown, contextChars = 0): number {
    const tokens = estimateTokensFromText(question)
      + estimateTokensFromText(answer)
      + Math.max(0, Math.ceil((Number(contextChars) || 0) / CHARS_PER_TOKEN));
    this.spent += tokens;
    return tokens;
  }

  /** Count a call refused because the budget was already exhausted. */
  recordRefusal(): void {
    this.refused += 1;
  }

  reset(): void {
    this.spent = 0;
    this.refused = 0;
  }

  snapshot(): SessionBudgetSnapshot {
    return {
      capTokens: this.capTokens,
      spentTokens: this.spent,
      remainingTokens: this.enabled ? Math.max(0, this.capTokens - this.spent) : -1,
      exhausted: this.exhausted,
      refusedCalls: this.refused,
    };
  }
}
