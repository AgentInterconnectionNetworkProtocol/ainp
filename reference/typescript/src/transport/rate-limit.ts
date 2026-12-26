/** Fixed-window per-peer rate limiting (spec §12.4). Reference-grade; use Redis or similar in production. */

export interface RateLimits {
  hello: number;
  feedback: number;
  intents: number;
  channels: number;
  messages: number;
  directory: number;
}

export const DEFAULT_RATE_LIMITS: RateLimits = {
  hello: 20,
  feedback: 60,
  intents: 60, // per peer per minute
  channels: 30,
  messages: 300,
  directory: 60,
};

export class RateLimiter {
  #limits: RateLimits;
  #windows = new Map<string, { start: number; count: number }>();
  #windowMs: number;

  constructor(limits: Partial<RateLimits> = {}, windowMs = 60_000) {
    this.#limits = { ...DEFAULT_RATE_LIMITS, ...limits };
    this.#windowMs = windowMs;
  }

  /** Consume one unit. Returns 0 when allowed, otherwise seconds until the window resets. */
  take(peer: string, bucket: keyof RateLimits, now = Date.now()): number {
    // Windows have a fixed duration. Renewal appends a new entry at the end.
    for (const [key, window] of this.#windows) {
      if (now - window.start < this.#windowMs) break;
      this.#windows.delete(key);
    }
    const key = `${peer}|${bucket}`;
    let w = this.#windows.get(key);
    if (!w) {
      w = { start: now, count: 0 };
      this.#windows.set(key, w);
    }
    if (w.count >= this.#limits[bucket]) return Math.max(1, Math.ceil((w.start + this.#windowMs - now) / 1000));
    w.count += 1;
    return 0;
  }
}
