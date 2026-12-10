// Small in-memory limits. They live in this process only: counts reset when the api restarts,
// and several api processes would each keep their own. Fine for a single server; a shared store
// (database or Redis) would be needed to run more than one.

export type TakeResult = { ok: true } | { ok: false; retryAfterMs: number }

// Allows `limit` actions per key in any rolling window of `windowMs`.
export class RateLimiter {
  private readonly hits = new Map<string, number[]>()
  private readonly limit: number
  private readonly windowMs: number
  private readonly now: () => number

  constructor({ limit, windowMs, now = Date.now }: { limit: number; windowMs: number; now?: () => number }) {
    this.limit = limit
    this.windowMs = windowMs
    this.now = now
  }

  // Records an action for `key` if it's allowed; otherwise says how long until the next one is.
  take(key: string): TakeResult {
    const now = this.now()
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs)
    if (recent.length >= this.limit) {
      this.hits.set(key, recent)
      return { ok: false, retryAfterMs: recent[0] + this.windowMs - now }
    }
    recent.push(now)
    this.hits.set(key, recent)
    if (this.hits.size > 10_000) this.sweep(now)
    return { ok: true }
  }

  reset(): void {
    this.hits.clear()
  }

  // Drops keys with nothing left in the window, so memory doesn't grow with every user ever seen.
  private sweep(now: number): void {
    for (const [key, times] of this.hits) {
      if (times.every((t) => now - t >= this.windowMs)) this.hits.delete(key)
    }
  }
}

export class QueueFullError extends Error {
  constructor() {
    super('Too many tasks waiting')
  }
}

// Runs at most `concurrency` tasks at once; up to `maxQueued` more wait their turn, and any
// beyond that are refused with QueueFullError straight away.
export class TaskLimiter {
  private active = 0
  private readonly waiting: Array<() => void> = []
  private readonly concurrency: number
  private readonly maxQueued: number

  constructor({ concurrency, maxQueued }: { concurrency: number; maxQueued: number }) {
    this.concurrency = concurrency
    this.maxQueued = maxQueued
  }

  get running(): number {
    return this.active
  }

  get queued(): number {
    return this.waiting.length
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) {
      if (this.waiting.length >= this.maxQueued) throw new QueueFullError()
      await new Promise<void>((resolve) => this.waiting.push(resolve))
    } else {
      this.active++
    }
    try {
      return await task()
    } finally {
      // Hand the slot straight to the next waiter, or free it.
      const next = this.waiting.shift()
      if (next) next()
      else this.active--
    }
  }
}
