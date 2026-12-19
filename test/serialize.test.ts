import { describe, expect, it } from 'vitest'
import type { GenerateOptions, RequestMessage } from '@deepseek-ai/dsh-llm'
import { resolveConfig } from '../src/config.js'
import { decodeGigaChatStateId, encodeGigaChatCallId, functionResultContent, serializeRequest } from '../src/serialize.js'

const cfg = resolveConfig({})
const m = (x: object) => x as unknown as RequestMessage
const tools = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }]

const history: RequestMessage[] = [
  m({ role: 'system', content: [{ type: 'text', text: 'You are helpful.' }] }),
  m({ role: 'user', content: [{ type: 'text', text: 'Read a and b' }, { type: 'image' }] }),
  m({ role: 'assistant', content: [
    { type: 'reasoning', text: 'thinking' },
    { type: 'text', text: 'Reading.' },
    { type: 'tool-call', id: 'gc_9b26f2cd-5efc_0', name: 'read_file', arguments: '{"path":"a"}' },
    { type: 'tool-call', id: 'call_2', name: 'read_file', arguments: '{"path":' },
  ] }),
  m({ role: 'tool', toolCallId: 'gc_9b26f2cd-5efc_0', content: [{ type: 'text', text: 'AAA' }] }),
  m({ role: 'tool', toolCallId: 'call_2', isError: true, content: [{ type: 'text', text: 'bad args' }] }),
  m({ role: 'developer', content: [{ type: 'tool-addition', toolName: 'x' }] }),
  m({ role: 'system', content: [{ type: 'text', text: 'Later note.' }] }),
]

const opts = (provider: string, extra: Partial<GenerateOptions> = {}): GenerateOptions => ({ provider, model: 'M', messages: history, tools, ...extra })

describe('call ids', () => {
  it('round-trips functions_state_id', () => {
    const id = encodeGigaChatCallId('9b26f2cd-5efc-4005-a156-6914bdb89ad6', 0)
    expect(decodeGigaChatStateId(id)).toBe('9b26f2cd-5efc-4005-a156-6914bdb89ad6')
    expect(decodeGigaChatStateId(encodeGigaChatCallId(undefined, 3))).toBeUndefined()
    expect(decodeGigaChatStateId('call_1')).toBeUndefined()
  })
  it('wraps function results as JSON-object strings', () => {
    expect(functionResultContent('{"a":1}', false)).toBe('{"a":1}')
    expect(JSON.parse(functionResultContent('plain', false))).toEqual({ result: 'plain' })
    expect(JSON.parse(functionResultContent('[1]', false))).toEqual({ result: '[1]' })
    expect(JSON.parse(functionResultContent('boom', true))).toEqual({ error: 'boom' })
  })
})

describe('openai dialect (Cloud.ru)', () => {
  it('serializes tools, tool calls and results', () => {
    const body = serializeRequest(opts('cloudru', { temperature: 0.3, maxTokens: 100, stop: ['END'] }), cfg.cloudru, true)
    expect(body).toMatchObject({ model: 'M', stream: true, temperature: 0.3, max_tokens: 100, stop: ['END'], stream_options: { include_usage: true } })
    expect(body.tools).toEqual([{ type: 'function', function: tools[0] }])
    expect(body.messages).toEqual([
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'Read a and b[image omitted: this model accepts text only]' },
      { role: 'assistant', content: 'Reading.', tool_calls: [
        { id: 'gc_9b26f2cd-5efc_0', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } },
        { id: 'call_2', type: 'function', function: { name: 'read_file', arguments: '{"value":"{\\"path\\":"}' } },
      ] },
      { role: 'tool', tool_call_id: 'gc_9b26f2cd-5efc_0', content: 'AAA' },
      { role: 'tool', tool_call_id: 'call_2', content: 'bad args' },
      { role: 'system', content: 'Later note.' },
    ])
  })
})

describe('gigachat dialect', () => {
  it('uses functions, one call per message, function results and state ids', () => {
    const body = serializeRequest(opts('gigachat'), cfg.gigachat, true)
    expect(body.tools).toBeUndefined()
    expect(body.stream_options).toBeUndefined()
    expect(body.function_call).toBe('auto')
    expect(body.functions?.[0]?.name).toBe('read_file')
    expect(body.messages).toEqual([
      { role: 'system', content: 'You are helpful.\n\nLater note.' },
      { role: 'user', content: 'Read a and b[image omitted: this model accepts text only]' },
      { role: 'assistant', content: 'Reading.', function_call: { name: 'read_file', arguments: { path: 'a' } }, functions_state_id: '9b26f2cd-5efc' },
      { role: 'function', name: 'read_file', content: '{"result":"AAA"}' },
      { role: 'assistant', content: '', function_call: { name: 'read_file', arguments: { value: '{"path":' } } },
      { role: 'function', name: 'read_file', content: '{"error":"bad args"}' },
    ])
  })

  it('renders tool history as text for a model without tools', () => {
    const body = serializeRequest(opts('gigachat', { model: 'GigaChat-2' }), cfg.gigachat, false)
    expect(body.functions).toBeUndefined()
    expect(body.messages.map(x => x.role)).toEqual(['system', 'user', 'assistant', 'user', 'user'])
    expect(body.messages[2]?.content).toContain('[tool call read_file({"path":"a"})]')
    expect(body.messages[4]?.content).toContain('(error)')
  })

  it('adds a one-shot system prompt first', () => {
    const body = serializeRequest({ provider: 'gigachat', model: 'M', system: 'S', messages: [m({ role: 'user', content: [{ type: 'text', text: 'hi' }] })] }, cfg.gigachat, true)
    expect(body.messages).toEqual([{ role: 'system', content: 'S' }, { role: 'user', content: 'hi' }])
  })
})

describe('extraBody', () => {
  it('merges extra fields without overriding protocol fields', () => {
    const route = resolveConfig({ cloudru: { extraBody: { provider: { sort: 'price' }, model: 'nope', top_p: 0.95 } } }).cloudru
    const body = serializeRequest({ provider: 'cloudru', model: 'M', messages: [m({ role: 'user', content: [{ type: 'text', text: 'x' }] })] }, route, true)
    expect(body).toMatchObject({ model: 'M', provider: { sort: 'price' }, top_p: 0.95, stream: true })
  })
})
