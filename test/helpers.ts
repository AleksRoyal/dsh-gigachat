import type { FetchLike } from '../src/http.js'

/** Build an SSE response body from payload objects (or raw strings). */
export function sse(payloads: Array<object | string>, status = 200): Response {
  const text = payloads.map(p => `data: ${typeof p === 'string' ? p : JSON.stringify(p)}\n\n`).join('')
  return new Response(text, { status, headers: { 'content-type': 'text/event-stream' } })
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

export interface Call { url: string; init: RequestInit; body: any }

/** A scripted fetch: each handler gets the call and returns a Response. */
export function fakeFetch(handler: (call: Call, n: number) => Response | Promise<Response>): FetchLike & { calls: Call[] } {
  const calls: Call[] = []
  const fn = (async (url: string, init: RequestInit) => {
    let body: any = init.body
    if (typeof body === 'string') {
      try { body = JSON.parse(body) } catch { /* form body */ }
    }
    const call = { url, init, body }
    calls.push(call)
    return handler(call, calls.length - 1)
  }) as FetchLike & { calls: Call[] }
  fn.calls = calls
  return fn
}

export async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const x of it) out.push(x)
  return out
}

export const AUTH_KEY = Buffer.from('11111111-2222-3333-4444-555555555555:secret').toString('base64')
