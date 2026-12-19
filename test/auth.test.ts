import { describe, expect, it } from 'vitest'
import { normalizeAuthKey, TokenCache } from '../src/auth.js'
import { AUTH_KEY, fakeFetch, json } from './helpers.js'

describe('normalizeAuthKey', () => {
  it('accepts the key with a Basic prefix, quotes and line breaks', () => {
    expect(normalizeAuthKey(`Authorization: Basic "${AUTH_KEY.slice(0, 10)}\n${AUTH_KEY.slice(10)}"`)).toBe(AUTH_KEY)
  })
  it('encodes a raw client_id:secret pair', () => {
    expect(normalizeAuthKey('11111111-2222-3333-4444-555555555555:secret')).toBe(AUTH_KEY)
  })
  it('explains a pasted Client ID', () => {
    expect(() => normalizeAuthKey('11111111-2222-3333-4444-555555555555')).toThrow(/Client ID/)
  })
  it('rejects garbage', () => {
    expect(() => normalizeAuthKey('hello')).toThrow(/Authorization key/)
  })
})

describe('TokenCache', () => {
  it('exchanges once, caches, and refreshes before expiry', async () => {
    let now = 1_000_000
    const fetch = fakeFetch(() => json({ access_token: `tok${fetch.calls.length}`, expires_at: now + 30 * 60_000 }))
    const cache = new TokenCache(() => now)
    const req = { authURL: 'https://auth.test/oauth', scope: 'GIGACHAT_API_PERS', authKey: AUTH_KEY, fetch }
    const [a, b] = await Promise.all([cache.get(req), cache.get(req)])
    expect(a).toBe('tok1')
    expect(b).toBe('tok1')
    expect(fetch.calls).toHaveLength(1)
    const call = fetch.calls[0]!
    const headers = new Headers(call.init.headers)
    expect(headers.get('authorization')).toBe(`Basic ${AUTH_KEY}`)
    expect(headers.get('rquid')).toMatch(/^[0-9a-f-]{36}$/)
    expect(call.init.body).toBe('scope=GIGACHAT_API_PERS')
    now += 28 * 60_000
    expect(await cache.get(req)).toBe('tok1')
    now += 90_000
    expect(await cache.get(req)).toBe('tok2')
  })

  it('maps a rejected key to AUTH', async () => {
    const fetch = fakeFetch(() => json({ code: 6, message: 'Credentials doesn\'t match db data' }, 401))
    const cache = new TokenCache()
    await expect(cache.get({ authURL: 'https://auth.test/oauth', scope: 'GIGACHAT_API_PERS', authKey: AUTH_KEY, fetch }))
      .rejects.toMatchObject({ code: 'AUTH', message: expect.stringContaining('match db data') })
  })
})
