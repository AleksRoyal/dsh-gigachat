/**
 * A small FIFO semaphore: at most `limit` requests run at once; the rest wait
 * up to a timeout and honor the caller's abort signal.
 * @module dsh-gigachat/gate
 */

import { LlmError } from '@deepseek-ai/dsh-llm'

interface Waiter {
  grant: () => void
  fail: (error: unknown) => void
}

export class Gate {
  private active = 0
  private readonly queue: Waiter[] = []

  constructor(readonly limit: number) {}

  /** Number of requests currently running (for tests and diagnostics). */
  get running(): number {
    return this.active
  }

  /**
   * Wait for a slot.
   * @param timeoutMs - how long to wait in the queue (0 = no limit).
   * @param signal - caller cancellation.
   * @param label - route name for the timeout message.
   * @returns a release function; call it exactly once.
   */
  acquire(timeoutMs: number, signal: AbortSignal | undefined, label: string): Promise<() => void> {
    const release = (): void => {
      this.active--
      const next = this.queue.shift()
      if (next !== undefined) next.grant()
    }
    let released = false
    const once = (): void => {
      if (released) return
      released = true
      release()
    }
    if (this.active < this.limit) {
      this.active++
      return Promise.resolve(once)
    }
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        const i = this.queue.indexOf(waiter)
        if (i >= 0) this.queue.splice(i, 1)
      }
      const waiter: Waiter = {
        grant: () => {
          cleanup()
          this.active++
          resolve(once)
        },
        fail: error => {
          cleanup()
          reject(error)
        },
      }
      const onAbort = (): void => waiter.fail(new LlmError(`${label}: request aborted while queued`, 'ABORTED'))
      if (signal?.aborted === true) {
        reject(new LlmError(`${label}: request aborted while queued`, 'ABORTED'))
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      if (timeoutMs > 0) {
        timer = setTimeout(() => waiter.fail(new LlmError(
          `${label}: waited ${timeoutMs} ms for a free slot (maxConcurrentRequests is ${this.limit})`,
          'RATE_LIMIT',
        )), timeoutMs)
      }
      this.queue.push(waiter)
    })
  }
}
