/**
 * GigaChat API authorization: the Authorization key (base64 of
 * `client_id:client_secret`) is exchanged at the OAuth endpoint for an access
 * token that lives 30 minutes. Tokens are cached in memory per key + scope and
 * refreshed a minute before they expire; concurrent requests share one
 * exchange.
 * @module dsh-gigachat/auth
 */

import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { attributionHeaders, LlmError } from '@deepseek-ai/dsh-llm'
import type { FetchLike } from './http.js'
import { httpError, safeEndpoint } from './http.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

/**
 * Normalize what a user pasted as the Authorization key. Strips an
 * `Authorization: Basic` prefix, quotes and whitespace; encodes a raw
 * `client_id:client_secret`; rejects a bare Client ID with a clear message.
 * @param raw - the stored credential value.
 * @returns the base64 key for the `Authorization: Basic` header.
 */
export function normalizeAuthKey(raw: string): string {
  let key = raw.trim()
    .replace(/^(authorization:\s*)?basic\s+/iu, '')
    .replace(/[\s"'<>]+/gu, '')
  if (key.includes(':')) key = Buffer.from(key, 'utf8').toString('base64')
  if (UUID.test(key)) {
    throw new LlmError(
      'GigaChat: the stored value is a Client ID. Store the Authorization key instead — the long string the Sber developer console shows after "Get new key".',
      'INVALID_CREDENTIAL',
    )
  }
  const decoded = Buffer.from(key, 'base64').toString('utf8')
  if (key.length === 0 || !decoded.includes(':')) {
    throw new LlmError(
      'GigaChat: this does not look like an Authorization key (expected base64 of client_id:client_secret).',
      'INVALID_CREDENTIAL',
    )
  }
  return key
}

interface CachedToken {
  token: string
  /** Epoch ms after which the token must not be used. */
  usableUntil: number
}

/** Settings needed to obtain a token. */
export interface TokenRequest {
  authURL: string
  scope: string
  authKey: string
  fetch: FetchLike
  signal?: AbortSignal
}

/** In-memory token cache shared by one route. */
export class TokenCache {
  private readonly tokens = new Map<string, CachedToken>()
  private readonly pending = new Map<string, Promise<CachedToken>>()

  constructor(private readonly now: () => number = Date.now) {}

  private keyOf(request: TokenRequest): string {
    return createHash('sha256').update(`${request.authURL}\n${request.scope}\n${request.authKey}`).digest('hex')
  }

  /** Forget the cached token, e.g. after a 401 from the chat endpoint. */
  invalidate(request: TokenRequest): void {
    this.tokens.delete(this.keyOf(request))
  }

  /** Return a valid access token, exchanging the key when needed. */
  async get(request: TokenRequest): Promise<string> {
    const key = this.keyOf(request)
    const cached = this.tokens.get(key)
    if (cached !== undefined && cached.usableUntil > this.now()) return cached.token
    let inflight = this.pending.get(key)
    if (inflight === undefined) {
      inflight = this.exchange(request).finally(() => this.pending.delete(key))
      this.pending.set(key, inflight)
    }
    const fresh = await inflight
    this.tokens.set(key, fresh)
    return fresh.token
  }

  private async exchange(request: TokenRequest): Promise<CachedToken> {
    let response: Response
    try {
      response = await request.fetch(request.authURL, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
          rqUID: randomUUID(),
          authorization: `Basic ${request.authKey}`,
          ...attributionHeaders(),
        },
        body: new URLSearchParams({ scope: request.scope }).toString(),
        ...request.signal === undefined ? {} : { signal: request.signal },
      })
    } catch (error: unknown) {
      if (request.signal?.aborted) throw error
      throw new LlmError(
        `GigaChat OAuth request to ${safeEndpoint(request.authURL)} failed. If this is a certificate error, install the Russian Trusted Root CA (caFile or NODE_EXTRA_CA_CERTS).`,
        'TRANSPORT',
        { cause: error },
      )
    }
    if (!response.ok) throw await httpError(response, 'GigaChat OAuth')
    const body = await response.json() as { access_token?: unknown; expires_at?: unknown }
    if (typeof body.access_token !== 'string' || body.access_token.length === 0) {
      throw new LlmError('GigaChat OAuth returned no access_token', 'INVALID_RESPONSE')
    }
    const now = this.now()
    // expires_at is epoch milliseconds; fall back to the documented 30 minutes.
    const expiresAt = typeof body.expires_at === 'number' && body.expires_at > now ? body.expires_at : now + 30 * 60_000
    return { token: body.access_token, usableUntil: Math.max(now + 30_000, expiresAt - 60_000) }
  }
}
