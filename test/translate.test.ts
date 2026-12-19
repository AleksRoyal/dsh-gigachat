import { describe, expect, it } from 'vitest'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { translateStream } from '../src/translate.js'
import { collect } from './helpers.js'

async function* lines(items: Array<object | string>) {
  for (const item of items) yield typeof item === 'string' ? item : JSON.stringify(item)
}
const run = (items: Array<object | string>) => collect(translateStream(lines(items)))
const last = (chunks: StreamChunk[]) => chunks[chunks.length - 1]

describe('translateStream', () => {
  it('accepts the null fields Cloud.ru sends in every chunk', async () => {
    const chunks = await run([
      { id: 'x', choices: [{ index: 0, delta: { role: 'assistant', content: 'Да', reasoning_content: null, tool_calls: null, function_call: null }, finish_reason: null, logprobs: null }], usage: null },
      { id: 'x', choices: [{ index: 0, delta: { content: null, tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'ls', arguments: '{}' } }] }, finish_reason: 'tool_calls' }], usage: null },
      { id: 'x', choices: [], usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9, precached_prompt_tokens: null } },
      '[DONE]',
    ])
    expect(chunks.filter(c => c.type === 'block-end').map(c => c.type === 'block-end' && c.block)).toEqual([
      { type: 'text', text: 'Да' },
      { type: 'tool-call', id: 'call_1', name: 'ls', arguments: '{}' },
    ])
    expect(chunks).toContainEqual({ type: 'usage', usage: { inputTokens: 7, outputTokens: 2, totalTokens: 9 } })
    expect(last(chunks)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })
  })

  it('streams text and usage', async () => {
    const chunks = await run([
      { choices: [{ delta: { role: 'assistant', content: 'При' } }] },
      { choices: [{ delta: { content: 'вет' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7, precached_prompt_tokens: 3 } },
      '[DONE]',
    ])
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'При' },
      { type: 'text-delta', index: 0, text: 'вет' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'Привет' } },
      { type: 'usage', usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7, cacheReadTokens: 3 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })

  it('assembles OpenAI tool-call fragments and reasoning', async () => {
    const chunks = await run([
      { choices: [{ delta: { reasoning_content: 'hmm' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'read_file', arguments: '{"pa' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"a"}' } }] }, finish_reason: 'tool_calls' }] },
      '[DONE]',
    ])
    const ends = chunks.filter(c => c.type === 'block-end')
    expect(ends.map(c => c.type === 'block-end' && c.block)).toEqual([
      { type: 'reasoning', text: 'hmm' },
      { type: 'tool-call', id: 'call_a', name: 'read_file', arguments: '{"path":"a"}' },
    ])
    expect(last(chunks)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })
  })

  it('handles a GigaChat function_call with object arguments and state id', async () => {
    const chunks = await run([
      { choices: [{ delta: { content: 'Смотрю.' } }] },
      { choices: [{ delta: { content: '', function_call: { name: 'read_file', arguments: { path: 'a' } }, functions_state_id: '9b26f2cd-5efc-4005-a156-6914bdb89ad6' }, finish_reason: 'function_call' }] },
      '[DONE]',
    ])
    const call = chunks.find(c => c.type === 'block-end' && c.block.type === 'tool-call')
    expect(call).toEqual({ type: 'block-end', index: 1, block: { type: 'tool-call', id: 'gc_9b26f2cd-5efc-4005-a156-6914bdb89ad6_0', name: 'read_file', arguments: '{"path":"a"}' } })
    expect(chunks).toContainEqual({ type: 'tool-call-delta', index: 1, id: 'gc_9b26f2cd-5efc-4005-a156-6914bdb89ad6_0', name: 'read_file', argumentsDelta: '{"path":"a"}' })
    expect(last(chunks)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })
  })

  it('maps GigaChat blacklist and error finishes', async () => {
    expect(last(await run([{ choices: [{ delta: { content: 'x' }, finish_reason: 'blacklist' }] }]))).toMatchObject({ reason: { kind: 'error', failure: { code: 'CONTENT_REFUSED' } } })
    expect(last(await run([{ choices: [{ delta: { content: 'x' }, finish_reason: 'error' }] }]))).toMatchObject({ reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS' } } })
    expect(last(await run([{ choices: [{ delta: { content: 'x' }, finish_reason: 'length' }] }]))).toEqual({ type: 'finish', reason: { kind: 'max-tokens' } })
  })

  it('reports an empty completion and in-band errors', async () => {
    expect(last(await run([{ choices: [{ delta: {}, finish_reason: 'stop' }] }, '[DONE]']))).toMatchObject({ reason: { kind: 'error', failure: { code: 'EMPTY_RESPONSE' } } })
    await expect(run([{ error: { message: 'overloaded' } }])).rejects.toMatchObject({ code: 'SERVER' })
    await expect(run(['{nope'])).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' })
  })
})
