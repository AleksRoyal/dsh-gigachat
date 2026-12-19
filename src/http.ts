/**
 * HTTP helpers: a fetch that can trust an extra CA bundle, SSE line reading,
 * and mapping of provider error responses to `LlmError`.
 *
 * Sber endpoints (the OAuth host in particular) are signed by the Russian
 * Trusted Root CA, which Node does not ship. Either start DSH with
 * `NODE_EXTRA_CA_CERTS=/path/russian_trusted_root_ca.pem`, or set `caFile` on
 * the route: then that route's requests go through `node:https` with the
 * default roots plus the given bundle, and nothing else in the process is
 * affected.
 * @module dsh-gigachat/http
 */

import { readFileSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import { rootCertificates } from 'node:tls'
import { Readable } from 'node:stream'
import { CONTEXT_WINDOW_EXCEEDED_CODE, isContextWindowExceededError, isQuotaExceededError, LlmError, QUOTA_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import type { BuiltinLlmFailureCode } from '@deepseek-ai/dsh-llm'

/** Minimal fetch signature the adapter uses (injectable in tests). */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/**
 * Build the fetch used by one route.
 * @param caFile - optional PEM bundle trusted in addition to Node's roots.
 * @param base - fallback fetch (global fetch by default).
 */
export function createFetch(caFile: string, base?: FetchLike): FetchLike {
  const plain: FetchLike = base ?? ((url, init) => globalThis.fetch(url, init))
  if (caFile.length === 0) return plain
  let ca: string[] | undefined
  return (url, init) => {
    if (!url.startsWith('https:')) return plain(url, init)
    ca ??= [...rootCertificates, readFileSync(caFile, 'utf8')]
    return nodeHttpsFetch(url, init, ca)
  }
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  new Headers(headers).forEach((value, key) => { out[key] = value })
  return out
}

/** A small fetch over `node:https` so a per-route CA can be supplied. */
function nodeHttpsFetch(url: string, init: RequestInit, ca: string[]): Promise<Response> {
  return new Promise((resolve, reject) => {
    const signal = init.signal ?? undefined
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const req = httpsRequest(url, {
      method: init.method ?? 'GET',
      headers: headerRecord(init.headers),
      ca,
      ...signal === undefined ? {} : { signal },
    }, res => {
      const headers = new Headers()
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue
        headers.set(key, Array.isArray(value) ? value.join(', ') : value)
      }
      const status = res.statusCode ?? 0
      const body = status === 204 || status === 304 ? null : Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>
      resolve(new Response(body, { status, statusText: res.statusMessage ?? '', headers }))
    })
    req.on('error', reject)
    if (typeof init.body === 'string') req.write(init.body)
    req.end()
  })
}

/**
 * Decode a response body into SSE `data:` payloads (including `[DONE]`).
 * @param body - the response body stream.
 */
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/u, '')
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
        if (line.startsWith('data:')) yield line.slice(5).trimStart()
      }
    }
    buffer += decoder.decode()
    if (buffer.startsWith('data:')) yield buffer.slice(5).trimStart().replace(/\r?\n$/u, '')
  } finally {
    reader.releaseLock()
  }
}

/** Remove credentials and query strings from a URL for messages. */
export function safeEndpoint(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return '(invalid URL)'
  }
}

/** Pull a human message out of the usual error body shapes. */
export function errorText(body: unknown): string | undefined {
  if (typeof body === 'string') return body.length > 0 ? body.slice(0, 500) : undefined
  if (body === null || typeof body !== 'object') return undefined
  const record = body as Record<string, unknown>
  for (const key of ['message', 'error_description', 'detail']) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) return value.slice(0, 500)
  }
  const error = record.error
  if (typeof error === 'string' && error.length > 0) return error.slice(0, 500)
  if (error !== null && typeof error === 'object') return errorText(error)
  return undefined
}

function retryAfterMs(response: Response): number | undefined {
  const raw = response.headers.get('retry-after')
  if (raw === null) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000
  const date = Date.parse(raw)
  if (Number.isFinite(date)) {
    const delta = date - Date.now()
    return delta > 0 ? delta : undefined
  }
  return undefined
}

/**
 * Turn a non-2xx response into an `LlmError` with a harness failure code.
 * @param response - the failed response (its body is consumed).
 * @param label - who failed, for the message (e.g. "GigaChat API").
 */
export async function httpError(response: Response, label: string): Promise<LlmError> {
  let detail: string | undefined
  try {
    const text = await response.text()
    try {
      detail = errorText(JSON.parse(text))
    } catch {
      detail = errorText(text.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim())
    }
  } catch {
    // The status still identifies the failure.
  }
  const status = response.status
  const message = `${label}: HTTP ${status}${detail === undefined ? '' : ` — ${detail}`}`
  let code: BuiltinLlmFailureCode
  if (detail !== undefined && isContextWindowExceededError(detail)) code = CONTEXT_WINDOW_EXCEEDED_CODE
  else if (status === 402 || (detail !== undefined && [400, 403, 429].includes(status) && isQuotaExceededError(detail))) code = QUOTA_EXCEEDED_CODE
  else if (status === 401 || status === 403) code = 'AUTH'
  else if (status === 429) code = 'RATE_LIMIT'
  else if (status === 400 || status === 422) code = 'INVALID_REQUEST'
  else if (status === 404) code = 'UNKNOWN_MODEL'
  else if (status >= 500) code = 'SERVER'
  else code = `HTTP_${status}`
  const after = retryAfterMs(response)
  return new LlmError(message, code, {
    ...status >= 100 && status <= 599 ? { status } : {},
    ...after === undefined ? {} : { providerRetryAfterMs: after },
  })
}
