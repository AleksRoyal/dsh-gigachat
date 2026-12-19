import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const nodeRequire = createRequire(import.meta.url)

/** Load client/client.js the way the DSH browser module loader does. */
function loadClient(): any {
  let registered: any
  const window = { __ModuleLoader__: { load: (record: any) => { registered = record } } }
  new Function('window', readFileSync(new URL('../client/client.js', import.meta.url), 'utf8'))(window)
  expect(registered.id).toBe('dsh-gigachat')
  return registered.factory((name: string) => nodeRequire(name))
}

function fakeCredentials(initial: Record<string, string> = {}, opts: { writable?: boolean } = {}) {
  const values = new Map(Object.entries(initial))
  const calls: string[] = []
  return {
    calls,
    values,
    async describe(refs: string[]) {
      calls.push(`describe ${refs.join(',')}`)
      return { ok: true, value: Object.fromEntries(refs.map(ref => [ref, values.has(ref)
        ? { configured: true, source: 'store', writable: opts.writable ?? true, masked: 'sk-…' + values.get(ref)!.slice(-2) }
        : { configured: false, writable: opts.writable ?? true }])) }
    },
    async set(ref: string, value: string) { calls.push(`set ${ref}`); values.set(ref, value); return { ok: true, value: undefined } },
    async unset(ref: string) { calls.push(`unset ${ref}`); values.delete(ref); return { ok: true, value: undefined } },
  }
}

describe('browser half', () => {
  const client = loadClient()

  it('exports a client plugin with the expected services', () => {
    expect(client.inject).toEqual(['slots', 'locale', 'remote', 'remote.credentials'])
    expect(client.KEYS.map((k: any) => k.ref)).toEqual(['CLOUDRU_API_KEY', 'GIGACHAT_AUTH_KEY'])
  })

  it('validates typed keys', () => {
    expect(client.validate('  ', true)).toBe('empty')
    expect(client.validate('CLOUDRU_API_KEY=abc', true)).toBe('envLine')
    expect(client.validate('has space', true)).toBe('badChars')
    expect(client.validate('11111111-2222-3333-4444-555555555555', false)).toBe('clientId')
    expect(client.validate('abc.def-123', true)).toBeUndefined()
    expect(client.validate('Basic ZXhhbXBsZQ==', false)).toBeUndefined()
  })

  it('stores, reports and removes a key without reading it back', async () => {
    const creds = fakeCredentials()
    const store = new client.KeyStore(creds)
    await store.refresh()
    expect(store.getSnapshot().cloudru.info.configured).toBe(false)
    store.edit('cloudru', '  sk-secret-42  ')
    expect(await store.save('cloudru')).toBe(true)
    expect(creds.values.get('CLOUDRU_API_KEY')).toBe('sk-secret-42')
    expect(store.getSnapshot().cloudru).toMatchObject({ draft: '', notice: 'saved', info: { configured: true } })
    expect(JSON.stringify(store.getSnapshot())).not.toContain('sk-secret-42')
    expect(await store.clear('cloudru')).toBe(true)
    expect(creds.values.has('CLOUDRU_API_KEY')).toBe(false)
    expect(creds.calls).toContain('unset CLOUDRU_API_KEY')
  })

  it('refuses an invalid draft before any write', async () => {
    const creds = fakeCredentials()
    const store = new client.KeyStore(creds)
    store.edit('gigachat', '11111111-2222-3333-4444-555555555555')
    expect(await store.save('gigachat')).toBe(false)
    expect(store.getSnapshot().gigachat.error).toBe('clientId')
    expect(creds.calls.some((c: string) => c.startsWith('set'))).toBe(false)
  })

  it('reports a refused write', async () => {
    const creds = { ...fakeCredentials(), set: async () => ({ ok: false, error: { message: 'read-only' } }) }
    const store = new client.KeyStore(creds)
    store.edit('cloudru', 'sk-x')
    expect(await store.save('cloudru')).toBe(false)
    expect(store.getSnapshot().cloudru.error).toBe('failed')
  })

  it('renders both sections, the summary view, and stored state', async () => {
    const creds = fakeCredentials({ GIGACHAT_AUTH_KEY: 'abcdef' })
    const store = new client.KeyStore(creds)
    await store.refresh()
    const Page = client.makePage(store)
    const React = nodeRequire('react')
    const html = renderToStaticMarkup(React.createElement(Page, { view: 'page' }))
    expect(html).toContain('Cloud.ru Foundation Models')
    expect(html).toContain('GigaChat API (Сбер)')
    expect(html).toContain('CLOUDRU_API_KEY')
    expect(html).toContain('Ключ сохранён')
    expect(html).toContain('sk-…ef')
    expect(html).not.toContain('abcdef')
    expect(html.match(/type="password"/g)).toHaveLength(1)
    expect(renderToStaticMarkup(React.createElement(Page, { view: 'summary' }))).toContain('GigaChat')
  })

  it('registers the page in the bundle config slot', () => {
    const effects: Array<() => unknown> = []
    const registered: any[] = []
    const ctx = {
      effect: (fn: () => unknown) => { effects.push(fn) },
      locale: { register: () => () => {} },
      remote: { credentials: fakeCredentials() },
      slots: {
        inject: (name: string, fn: () => unknown) => { registered.push(['inject', name]); return fn() },
        register: (options: any, component: unknown) => { registered.push(['register', options, typeof component]); return () => {} },
      },
    }
    client.apply(ctx)
    effects.forEach(fn => fn())
    expect(registered).toContainEqual(['inject', 'plugins.bundle.config'])
    expect(registered).toContainEqual(['register', { name: 'plugins.bundle.config', key: 'dsh-gigachat', locale: 'dshGigachat' }, 'function'])
  })
})
