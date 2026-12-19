import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { BlockAssembler } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import * as plugin from '../src/index.js'
import { collect, json, sse } from './helpers.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function mount(config: plugin.GigaChatPluginConfig = {}) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime as never, undefined as never)
  await ctx.plugin(plugin as never, config as never)
  return ctx
}

describe('plugin with the real DSH LLM runtime', () => {
  it('registers both routes', async () => {
    const ctx = await mount()
    expect(ctx.llm.listProviders().map(p => [p.id, p.name])).toEqual([
      ['cloudru', 'Cloud.ru Foundation Models'],
      ['gigachat', 'GigaChat API'],
    ])
  })

  it('honours enabled: false and custom provider ids', async () => {
    const ctx = await mount({ cloudru: { enabled: false }, gigachat: { provider: 'sber' } })
    expect(ctx.llm.listProviders().map(p => p.id)).toEqual(['sber'])
  })

  it('streams through ctx.llm.stream and assembles a message', async () => {
    vi.stubEnv('CLOUDRU_API_KEY', 'sk-env')
    const seen: string[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      seen.push(`${url} ${new Headers(init.headers).get('authorization')}`)
      return sse([
        { choices: [{ delta: { content: 'Готово' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'ls', arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 4 } },
        '[DONE]',
      ])
    })
    const ctx = await mount({ gigachat: { enabled: false } })
    const chunks: StreamChunk[] = await collect(ctx.llm.stream({
      provider: 'cloudru',
      model: 'GigaChat/GigaChat-4-708B-A41',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'привет' }] }],
      tools: [{ name: 'ls', description: 'list', parameters: { type: 'object', properties: {} } }],
    }))
    expect(seen).toEqual(['https://foundation-models.api.cloud.ru/v1/chat/completions Bearer sk-env'])
    const assembler = new BlockAssembler()
    for (const chunk of chunks) assembler.push(chunk)
    expect(assembler.blocks()).toEqual([
      { type: 'text', text: 'Готово' },
      { type: 'tool-call', id: 'call_1', name: 'ls', arguments: '{}' },
    ])
    expect(chunks[chunks.length - 1]).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })
  })

  it('reports a missing credential as a terminal finish', async () => {
    vi.stubEnv('GIGACHAT_AUTH_KEY', '')
    vi.stubGlobal('fetch', async () => json({}))
    const ctx = await mount({ cloudru: { enabled: false } })
    const chunks = await collect(ctx.llm.stream({ provider: 'gigachat', model: 'GigaChat-2-Max', messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] }))
    expect(chunks[chunks.length - 1]).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'MISSING_CREDENTIAL' } } })
  })

  it('resolves model info through the runtime', async () => {
    const ctx = await mount()
    const info = await ctx.llm.resolveModelInfo('gigachat', 'GigaChat-2-Max')
    expect(info).toMatchObject({ provider: 'gigachat', id: 'GigaChat-2-Max', context: { contextWindow: 131072 }, defaultMaxTokens: 8192 })
  })
})
