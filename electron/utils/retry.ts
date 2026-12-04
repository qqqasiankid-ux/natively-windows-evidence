/**
 * Bounded retry with exponential backoff + jitter. Pure Node, no Electron, so
 * it behaves the same on macOS and Windows and runs under plain `node --test`.
 *
 * Contract: at most `maxAttempts` calls, every wait <= `maxMs`, the wait is
 * cancelled the moment `signal` aborts, and the LAST error is what rejects.
 */

export interface RetryOptions {
  /** Total calls, first one included. Default 3. */
  maxAttempts?: number;
  /** First wait before jitter. Default 500 ms. */
  baseMs?: number;
  /** Ceiling for any single wait, a server Retry-After included. Default 8 s. */
  maxMs?: number;
  signal?: AbortSignal;
  /** Default: isTransientError. */
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
  /** Injectable for tests. */
  random?: () => number;
}

/** A non-2xx answer worth retrying (429/5xx), carrying the server's Retry-After. */
export class RetryableHttpError extends Error {
  constructor(public readonly status: number, public readonly retryAfterMs?: number, message?: string) {
    super(message ?? `HTTP ${status}`);
    this.name = 'RetryableHttpError';
  }
}

const TRANSIENT_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE',
  'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
]);

/** Network failure, timeout, or a retryable HTTP status (408/425/429/5xx). */
export function isTransientError(err: unknown): boolean {
  if (err instanceof RetryableHttpError) return true;
  for (let e: any = err, depth = 0; e && depth < 4; e = e.cause, depth++) {
    if (TRANSIENT_CODES.has(e.code) || e.name === 'TimeoutError') return true;
  }
  return false;
}

/** Retry-After as milliseconds (delta-seconds or HTTP-date); undefined when absent/unusable. */
export function parseRetryAfterMs(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

/**
 * Equal jitter: the wait lands in [exp/2, exp], so concurrent clients (mic +
 * system channel, many installs after one outage) spread out but a reconnect
 * can never spin at ~0 ms. Never exceeds `exp`.
 */
export function jitterMs(exp: number, random: () => number = Math.random): number {
  return Math.round(exp / 2 + (exp / 2) * random());
}

/** attempt 0 -> ~baseMs, doubling up to maxMs, jittered. Never exceeds maxMs. */
export function backoffDelayMs(attempt: number, baseMs: number, maxMs: number, random: () => number = Math.random): number {
  return jitterMs(Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt)), random);
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => { clearTimeout(timer); reject(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function retryWithBackoff<T>(
  fn: (attempt: number) => Promise<T>,
  opts: RetryOptions = {},
): Promise<T> {
  const { maxAttempts = 3, baseMs = 500, maxMs = 8_000, signal, shouldRetry = isTransientError, onRetry, random } = opts;
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw signal.reason;
    try {
      return await fn(attempt);
    } catch (err) {
      if (signal?.aborted) throw signal.reason;
      if (attempt + 1 >= maxAttempts || !shouldRetry(err, attempt)) throw err;
      const hinted = err instanceof RetryableHttpError ? err.retryAfterMs : undefined;
      const delay = hinted !== undefined ? Math.min(hinted, maxMs) : backoffDelayMs(attempt, baseMs, maxMs, random);
      try { onRetry?.(err, attempt + 1, delay); } catch { /* a logger must not end the retry */ }
      await abortableSleep(delay, signal);
    }
  }
}
