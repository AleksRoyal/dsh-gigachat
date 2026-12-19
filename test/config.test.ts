import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../src/config.js'

describe('resolveConfig', () => {
  it('applies defaults for both routes', () => {
    const c = resolveConfig({})
    expect(c.cloudru).toMatchObject({ dialect: 'openai', provider: 'cloudru', baseURL: 'https://foundation-models.api.cloud.ru/v1', secretEnv: 'CLOUDRU_API_KEY', maxConcurrentRequests: 4 })
    expect(c.gigachat).toMatchObject({ dialect: 'gigachat', provider: 'gigachat', baseURL: 'https://api.giga.chat/v1', scope: 'GIGACHAT_API_PERS', secretEnv: 'GIGACHAT_AUTH_KEY', maxConcurrentRequests: 1 })
    expect(c.gigachat.authURL).toBe('https://ngw.devices.sberbank.ru:9443/api/v2/oauth')
    expect(c.gigachat.models.map(m => m.id)).toContain('GigaChat-2-Max')
    expect(c.gigachat.models.find(m => m.id === 'GigaChat-2')?.tools).toBe(false)
  })

  it('strips a trailing slash and validates URLs', () => {
    expect(resolveConfig({ cloudru: { baseURL: 'https://example.test/v1/' } }).cloudru.baseURL).toBe('https://example.test/v1')
    expect(() => resolveConfig({ cloudru: { baseURL: 'not a url' } })).toThrow(/baseURL/)
  })

  it('rejects bad credential names, regexps and clashing provider ids', () => {
    expect(() => resolveConfig({ gigachat: { authKeyEnv: 'bad name' } })).toThrow(/credential reference/)
    expect(() => resolveConfig({ cloudru: { modelFilter: '(' } })).toThrow(/modelFilter/)
    expect(() => resolveConfig({ cloudru: { provider: 'x' }, gigachat: { provider: 'x' } })).toThrow(/must differ/)
    expect(() => resolveConfig({ cloudru: { models: [{ id: 'a' }, { id: 'a' }] } })).toThrow(/twice/)
  })

  it('rejects an unknown scope', () => {
    expect(() => resolveConfig({ gigachat: { scope: 'NOPE' as never } })).toThrow()
  })
})
