/**
 * Politeness rules for the drop monitor, in one place:
 *  - one request at a time per host, with a gap between them (HostQueue)
 *  - each source's poll_minutes is a floor; jitter only ever adds time
 *  - exponential backoff on 429/403, honouring Retry-After
 *  - auto-disable after MAX_CONSECUTIVE_BLOCKS blocks in a row
 */

import type { ServerConfig } from './config';

export const MAX_CONSECUTIVE_BLOCKS = 3;
/** Jitter added on top of the floor: 0-20% of the interval. */
export const JITTER_FRACTION = 0.2;
/** Never wait longer than a day between attempts. */
export const MAX_BACKOFF_MS = 24 * 60 * 60_000;
/** robots.txt is re-read at most this often. */
export const ROBOTS_TTL_MS = 24 * 60 * 60_000;

const MIN = 60_000;

/** When to poll next after a good poll: the floor plus 0-20% jitter. */
export function nextPollAfterSuccess(nowMs: number, pollMinutes: number, random: () => number): number {
  return nowMs + pollMinutes * MIN * (1 + JITTER_FRACTION * random());
}

/**
 * Wait after the n-th consecutive 429/403 (or error): floor × 2^n, at least
 * Retry-After, at most a day, plus jitter.
 */
export function backoffMs(pollMinutes: number, n: number, retryAfterSec: number | null, random: () => number): number {
  const exp = pollMinutes * MIN * 2 ** Math.min(n, 10);
  const base = Math.max(exp, (retryAfterSec ?? 0) * 1000);
  return Math.min(MAX_BACKOFF_MS, base * (1 + JITTER_FRACTION * random()));
}

/** Retry-After is either seconds or an HTTP date. */
export function parseRetryAfter(header: string | null, nowMs: number): number | null {
  if (!header) return null;
  const secs = Number(header.trim());
  if (Number.isFinite(secs) && secs >= 0) return secs;
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, Math.round((at - nowMs) / 1000));
}

/**
 * Serialises requests per host: the next one starts only after the previous
 * one finished and the gap has passed. Different hosts run independently.
 */
export class HostQueue {
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly lastEnd = new Map<string, number>();
  private readonly crawlDelayMs = new Map<string, number>();
  private readonly active = new Map<string, number>();
  /** Highest number of simultaneous requests seen to one host (should be 1). */
  maxConcurrentSeen = 0;

  constructor(
    private readonly gapMs: number,
    private readonly random: () => number = Math.random,
  ) {}

  /** robots.txt Crawl-delay raises the gap for that host. */
  setCrawlDelay(host: string, seconds: number | null) {
    if (seconds && seconds > 0) this.crawlDelayMs.set(host, Math.min(seconds, 120) * 1000);
    else this.crawlDelayMs.delete(host);
  }

  run<T>(host: string, task: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(host) ?? Promise.resolve();
    const next = prev.then(async () => {
      const gap = Math.max(this.gapMs * (1 + 0.5 * this.random()), this.crawlDelayMs.get(host) ?? 0);
      const wait = (this.lastEnd.get(host) ?? 0) + gap - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const n = (this.active.get(host) ?? 0) + 1;
      this.active.set(host, n);
      this.maxConcurrentSeen = Math.max(this.maxConcurrentSeen, n);
      try {
        return await task();
      } finally {
        this.active.set(host, (this.active.get(host) ?? 1) - 1);
        this.lastEnd.set(host, Date.now());
      }
    });
    this.tails.set(host, next.catch(() => undefined));
    return next;
  }
}

/**
 * "FlipScoreBeta/0.2 (drop monitor; alerts only, never purchases; contact: you@example.com)".
 * Null when no contact address is configured: the monitor won't run without one.
 */
export function monitorUserAgent(config: Pick<ServerConfig, 'userAgent' | 'contactEmail'>): string | null {
  if (!config.contactEmail) return null;
  return `${robotsToken(config)} (drop monitor; alerts only, never purchases; contact: ${config.contactEmail})`;
}

/** The product token robots.txt groups are matched against, e.g. "FlipScoreBeta/0.2". */
export function robotsToken(config: Pick<ServerConfig, 'userAgent'>): string {
  return /^[A-Za-z0-9._-]+(?:\/[\w.-]+)?/.exec(config.userAgent.trim())?.[0] ?? 'FlipScoreBeta/0.2';
}
