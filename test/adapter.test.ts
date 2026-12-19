import { describe, expect, it } from 'vitest'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { GigaChatAdapter } from '../src/adapter.js'
import { resolveConfig } from '../src/config.js'
import type { Config } from '../src/config.js'
import { AUTH_KEY, collect, fakeFetch, json, sse } from './helpers.js'

const user = (text: string) => ({ role: 'user', content: [{ type: 'text', text }] }) as unknown as GenerateOptions['messages'][number]

function make(config: Config, which: 'cloudru' | 'gigachat', fetch: ReturnType<typeof fakeFetch>, secrets: Record<string, string> = { CLOUDRU_API_KEY: 'sk-test', GIGACHAT_AUTH_KEY: AUTH_KEY }) {
  const route = resolveConfig(config)[which]
  return new GigaChatAdapter({ route: () => route, secret: async name => secrets[name], fetch })
}

const finish = (chunks: StreamChunk[]) => chunks[chunks.length - 1]

describe('Cloud.ru route', () => {
  it('streams a reply with a bearer API key and attribution headers', async () => {
    const fetch = fakeFetch(() => sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }, '[DONE]']))
    const adapter = make({}, 'cloudru', fetch)
    const chunks = await collect(adapter.stream({ provider: 'cloudru', model: 'GigaChat/GigaChat-4-708B-A41', messages: [user('hi')] }))
    expect(finish(chunks)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    const call = fetch.calls[0]!
    expect(call.url).toBe('https://foundation-models.api.cloud.ru/v1/chat/completions')
    const headers = new Headers(call.init.headers)
    expect(headers.get('authorization')).toBe('Bearer sk-test')
    expect(headers.get('user-agent')).toBeTruthy()
    expect(call.body).toMatchObject({ model: 'GigaChat/GigaChat-4-708B-A41', stream: true, messages: [{ role: 'user', content: 'hi' }] })
  })

  it('fails before any I/O when the key is missing', async () => {
    const fetch = fakeFetch(() => { throw new Error('no I/O expected') })
    const adapter = make({}, 'cloudru', fetch, {})
    await expect(collect(adapter.stream({ provider: 'cloudru', model: 'm', messages: [user('hi')] }))).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL' })
    expect(fetch.calls).toHaveLength(0)
  })

  it('maps HTTP failures', async () => {
    const cases: Array<[number, unknown, string]> = [
      [401, { error: { message: 'invalid api key' } }, 'AUTH'],
      [402, { error: { message: 'pay' } }, 'QUOTA'],
      [429, { error: { message: 'slow down' } }, 'RATE_LIMIT'],
      [400, { error: { message: 'maximum context length is 8192 tokens' } }, 'CONTEXT_WINDOW_EXCEEDED'],
      [503, 'Service Unavailable', 'SERVER'],
    ]
    for (const [status, body, code] of cases) {
      const fetch = fakeFetch(() => typeof body === 'string' ? new Response(body, { status }) : json(body, status, { 'retry-after': '2' }))
      const adapter = make({}, 'cloudru', fetch)
      await expect(collect(adapter.stream({ provider: 'cloudru', model: 'm', messages: [user('hi')] }))).rejects.toMatchObject({ code })
    }
  })

  it('lists models from the endpoint, drops embedders and applies the filter', async () => {
    const fetch = fakeFetch(() => json({ data: [{ id: 'GigaChat/GigaChat-4-708B-A41' }, { id: 'Qwen/Qwen3-235B' }, { id: 'ai-sage/Giga-Embeddings-instruct' }, { id: 'BAAI/bge-m3' }] }))
    const adapter = make({ cloudru: { modelFilter: 'giga' } }, 'cloudru', fetch)
    const models = await adapter.listModels('cloudru')
    expect(models.map(x => x.id)).toEqual(['GigaChat/GigaChat-4-708B-A41'])
    expect(models[0]?.name).toBe('GigaChat 4 Ultra (708B-A41)')
    await adapter.listModels('cloudru')
    expect(fetch.calls).toHaveLength(1)
  })

  it('falls back to the configured catalog when listing fails', async () => {
    const fetch = fakeFetch(() => json({}, 500))
    const adapter = make({}, 'cloudru', fetch)
    expect((await adapter.listModels('cloudru')).map(x => x.id)).toEqual(['GigaChat/GigaChat-4-708B-A41'])
  })

  it('resolves model capacities', async () => {
    const adapter = make({ cloudru: { defaultContextWindow: 16000, maxTokens: 1000 } }, 'cloudru', fakeFetch(() => json({})))
    expect(await adapter.resolveModel('cloudru', 'GigaChat/GigaChat-4-708B-A41')).toMatchObject({ context: { contextWindow: 1_000_000 }, defaultMaxTokens: 8192 })
    expect(await adapter.resolveModel('cloudru', 'other')).toMatchObject({ context: { contextWindow: 16000 }, defaultMaxTokens: 1000, inputModalities: ['text'] })
  })

  it('times out an idle stream', async () => {
    const fetch = fakeFetch((call) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'))
        call.init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')))
      },
    }), { status: 200 }))
    const adapter = make({ cloudru: { requestTimeoutMs: 50 } }, 'cloudru', fetch)
    await expect(collect(adapter.stream({ provider: 'cloudru', model: 'm', messages: [user('hi')] }))).rejects.toMatchObject({ code: 'TIMEOUT' })
  })
})

describe('GigaChat API route', () => {
  it('gets an OAuth token, reuses it, and sends functions', async () => {
    const fetch = fakeFetch(call => {
      if (call.url.endsWith('/oauth')) return json({ access_token: 'TOKEN', expires_at: Date.now() + 1_800_000 })
      return sse([{ choices: [{ delta: { content: '', function_call: { name: 'ls', arguments: {} }, functions_state_id: 'abc-1' }, finish_reason: 'function_call' }] }, '[DONE]'])
    })
    const adapter = make({}, 'gigachat', fetch)
    const options: GenerateOptions = { provider: 'gigachat', model: 'GigaChat-2-Max', messages: [user('ls')], tools: [{ name: 'ls', description: 'list', parameters: { type: 'object' } }] }
    const first = await collect(adapter.stream(options))
    await collect(adapter.stream(options))
    expect(fetch.calls.map(c => c.url)).toEqual([
      'https://ngw.devices.sberbank.ru:9443/api/v2/oauth',
      'https://api.giga.chat/v1/chat/completions',
      'https://api.giga.chat/v1/chat/completions',
    ])
    expect(new Headers(fetch.calls[1]!.init.headers).get('authorization')).toBe('Bearer TOKEN')
    expect(fetch.calls[1]!.body.functions).toEqual([{ name: 'ls', description: 'list', parameters: { type: 'object', properties: {} } }])
    expect(first).toContainEqual({ type: 'block-end', index: 0, block: { type: 'tool-call', id: 'gc_abc-1_0', name: 'ls', arguments: '{}' } })
  })

  it('does not send tools to a model marked tools: false', async () => {
    const fetch = fakeFetch(call => call.url.endsWith('/oauth') ? json({ access_token: 'T' }) : sse([{ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }]))
    const adapter = make({}, 'gigachat', fetch)
    await collect(adapter.stream({ provider: 'gigachat', model: 'GigaChat-2', messages: [user('x')], tools: [{ name: 'ls', description: 'list', parameters: {} }] }))
    expect(fetch.calls[1]!.body.functions).toBeUndefined()
  })

  it('refreshes the token once after a 401', async () => {
    let n = 0
    const fetch = fakeFetch(call => {
      if (call.url.endsWith('/oauth')) return json({ access_token: `T${++n}` })
      return n === 1 ? json({ message: 'Token has expired' }, 401) : sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }])
    })
    const adapter = make({}, 'gigachat', fetch)
    const chunks = await collect(adapter.stream({ provider: 'gigachat', model: 'GigaChat-2-Max', messages: [user('x')] }))
    expect(finish(chunks)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(new Headers(fetch.calls[3]!.init.headers).get('authorization')).toBe('Bearer T2')
  })

  it('lists chat models only', async () => {
    const fetch = fakeFetch(call => call.url.endsWith('/oauth') ? json({ access_token: 'T' }) : json({ data: [
      { id: 'GigaChat-2-Max', type: 'chat' }, { id: 'GigaChat-2', type: 'chat' }, { id: 'EmbeddingsGigaR', type: 'embedder' },
    ] }))
    const adapter = make({}, 'gigachat', fetch)
    expect((await adapter.listModels('gigachat')).map(x => [x.id, x.name])).toEqual([['GigaChat-2-Max', 'GigaChat 2 Max'], ['GigaChat-2', 'GigaChat 2 Lite']])
  })

  it('runs one request at a time on the personal plan', async () => {
    let active = 0
    let peak = 0
    const fetch = fakeFetch(async call => {
      if (call.url.endsWith('/oauth')) return json({ access_token: 'T' })
      active++
      peak = Math.max(peak, active)
      await new Promise(r => setTimeout(r, 20))
      active--
      return sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }])
    })
    const adapter = make({}, 'gigachat', fetch)
    const req = { provider: 'gigachat', model: 'GigaChat-2-Max', messages: [user('x')] }
    await Promise.all([collect(adapter.stream(req)), collect(adapter.stream(req)), collect(adapter.stream(req))])
    expect(peak).toBe(1)
  })
})
