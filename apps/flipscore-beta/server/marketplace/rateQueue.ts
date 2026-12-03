/**
 * One queue per marketplace API, shared by every caller on the server (drop
 * scoring, listing import, judgments, writes). Requests run one at a time,
 * spaced to stay under the API's rate limit, and the queue slows down when
 * the API's own rate-limit headers say the window is nearly used up.
 *
 * Discogs: 60 authenticated requests per moving 60-second window. We aim for
 * ~50/min and read X-Discogs-Ratelimit / -Remaining on every response.
 */

export interface QueueClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: QueueClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export interface RateQueueOptions {
  /** Minimum gap between request starts. 1200 ms = 50/min. */
  minIntervalMs: number;
  /** When the API says this many or fewer requests are left in the window, pause. */
  lowWater?: number;
  /** How long to pause at low water. */
  lowWaterPauseMs?: number;
  /** Pause after a 429 with no Retry-After. */
  tooManyPauseMs?: number;
  clock?: QueueClock;
}

export class RateQueue {
  private chain: Promise<unknown> = Promise.resolve();
  private lastStart = Number.NEGATIVE_INFINITY;
  private pausedUntil = 0;
  /** Latest figures from the API's headers. */
  remaining: number | null = null;
  limit: number | null = null;
  /** For tests and the status line. */
  inFlight = 0;
  maxInFlight = 0;
  readonly starts: number[] = [];
  private readonly clock: QueueClock;
  private readonly lowWater: number;
  private readonly lowWaterPauseMs: number;
  private readonly tooManyPauseMs: number;

  constructor(private readonly opts: RateQueueOptions) {
    this.clock = opts.clock ?? realClock;
    this.lowWater = opts.lowWater ?? 3;
    this.lowWaterPauseMs = opts.lowWaterPauseMs ?? 10_000;
    this.tooManyPauseMs = opts.tooManyPauseMs ?? 60_000;
  }

  /** Run `task` when it's this request's turn. Tasks never overlap. */
  run<T>(task: () => Promise<T>): Promise<T> {
    const turn = this.chain.then(async () => {
      const now = this.clock.now();
      let at = Math.max(this.lastStart + this.opts.minIntervalMs, this.pausedUntil);
      if (this.remaining !== null && this.remaining <= this.lowWater) at = Math.max(at, now + this.lowWaterPauseMs);
      if (at > now) await this.clock.sleep(at - now);
      this.lastStart = this.clock.now();
      this.starts.push(this.lastStart);
      this.inFlight++;
      this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
      try {
        return await task();
      } finally {
        this.inFlight--;
      }
    });
    this.chain = turn.catch(() => undefined);
    return turn;
  }

  /** Read the API's rate-limit headers off a response. */
  observe(headers: Headers): void {
    const n = (k: string) => {
      const v = Number.parseInt(headers.get(k) ?? '', 10);
      return Number.isFinite(v) ? v : null;
    };
    const remaining = n('x-discogs-ratelimit-remaining');
    const limit = n('x-discogs-ratelimit');
    if (remaining !== null) this.remaining = remaining;
    if (limit !== null) this.limit = limit;
  }

  /** A 429: hold every request until Retry-After (or a full window) has passed. */
  tooMany(retryAfterSec: number | null): void {
    const ms = retryAfterSec !== null && retryAfterSec >= 0 ? Math.min(retryAfterSec * 1000, 5 * 60_000) : this.tooManyPauseMs;
    this.pausedUntil = Math.max(this.pausedUntil, this.clock.now() + ms);
  }
}
