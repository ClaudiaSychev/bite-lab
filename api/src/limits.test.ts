import { describe, expect, it } from 'vitest'
import { QueueFullError, RateLimiter, TaskLimiter } from './limits.ts'

describe('RateLimiter', () => {
  it('allows `limit` actions per key in a rolling window, then says when the next is allowed', () => {
    let now = 0
    const limiter = new RateLimiter({ limit: 3, windowMs: 1000, now: () => now })
    for (const t of [0, 100, 200]) {
      now = t
      expect(limiter.take('a')).toEqual({ ok: true })
    }
    now = 300
    expect(limiter.take('a')).toEqual({ ok: false, retryAfterMs: 700 })
    // Other keys are independent.
    expect(limiter.take('b')).toEqual({ ok: true })
    // Refused attempts don't extend the wait.
    now = 999
    expect(limiter.take('a')).toEqual({ ok: false, retryAfterMs: 1 })
    // Once the oldest action leaves the window, one more is allowed.
    now = 1000
    expect(limiter.take('a')).toEqual({ ok: true })
    expect(limiter.take('a')).toEqual({ ok: false, retryAfterMs: 100 })
  })

  it('reset clears all counts', () => {
    const limiter = new RateLimiter({ limit: 1, windowMs: 1000, now: () => 0 })
    limiter.take('a')
    expect(limiter.take('a').ok).toBe(false)
    limiter.reset()
    expect(limiter.take('a').ok).toBe(true)
  })
})

function deferred() {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('TaskLimiter', () => {
  it('runs at most `concurrency` tasks at once, queues the rest, and refuses when the queue is full', async () => {
    const limiter = new TaskLimiter({ concurrency: 2, maxQueued: 1 })
    const gates = [deferred(), deferred(), deferred()]
    const started: number[] = []
    const runs = gates.map((gate, i) =>
      limiter.run(async () => {
        started.push(i)
        await gate.promise
        return i
      }),
    )
    await Promise.resolve()
    expect(started).toEqual([0, 1])
    expect({ running: limiter.running, queued: limiter.queued }).toEqual({ running: 2, queued: 1 })

    // Two running and one waiting: a fourth is refused at once.
    await expect(limiter.run(async () => 'x')).rejects.toBeInstanceOf(QueueFullError)

    gates[0].resolve()
    expect(await runs[0]).toBe(0)
    await new Promise((r) => setTimeout(r, 0))
    expect(started).toEqual([0, 1, 2])
    expect({ running: limiter.running, queued: limiter.queued }).toEqual({ running: 2, queued: 0 })

    gates[1].resolve()
    gates[2].resolve()
    expect(await Promise.all(runs)).toEqual([0, 1, 2])
    expect({ running: limiter.running, queued: limiter.queued }).toEqual({ running: 0, queued: 0 })
  })

  it('frees the slot when a task fails', async () => {
    const limiter = new TaskLimiter({ concurrency: 1, maxQueued: 0 })
    await expect(limiter.run(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(limiter.running).toBe(0)
    await expect(limiter.run(async () => 'ok')).resolves.toBe('ok')
  })
})
