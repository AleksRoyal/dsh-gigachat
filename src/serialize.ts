/**
 * Serialize a harness request into the two wire dialects.
 *
 * - `openai` (Cloud.ru): standard chat-completions with `tools` /
 *   `tool_calls` and `role: 'tool'` results.
 * - `gigachat` (Sber GigaChat API): `functions` / `function_call`, one call per
 *   assistant message, arguments as a JSON object, results as
 *   `role: 'function'` messages whose content is a JSON-object string, and the
 *   `functions_state_id` that GigaChat expects back with the history.
 *
 * GigaChat issues no tool-call ids, so the adapter mints them as
 * `gc_<functions_state_id>_<n>`; the state id is recovered from the id here,
 * which keeps it in the durable session log without any side storage.
 *
 * Images and files are not sent: these routes are declared text-only, and a
 * placeholder line keeps older history (e.g. from another provider) valid
 * instead of failing every later request.
 * @module dsh-gigachat/serialize
 */

import type { ContentBlock, GenerateOptions, RequestMessage, ToolSchema } from '@deepseek-ai/dsh-llm'
import type { Dialect, ResolvedRoute } from './config.js'
import { sanitizeSchema } from './schema.js'

/** Prefix of tool-call ids minted for GigaChat calls. */
export const GIGACHAT_CALL_PREFIX = 'gc_'

/** Encode a GigaChat functions_state_id into a harness tool-call id. */
export function encodeGigaChatCallId(stateId: string | undefined, n: number): string {
  const state = stateId !== undefined && /^[0-9a-z-]+$/iu.test(stateId) ? stateId : 'x'
  return `${GIGACHAT_CALL_PREFIX}${state}_${n.toString(36)}`
}

/** Recover the functions_state_id from a minted tool-call id. */
export function decodeGigaChatStateId(callId: string): string | undefined {
  if (!callId.startsWith(GIGACHAT_CALL_PREFIX)) return undefined
  const body = callId.slice(GIGACHAT_CALL_PREFIX.length)
  const cut = body.lastIndexOf('_')
  const state = cut > 0 ? body.slice(0, cut) : ''
  return state.length > 0 && state !== 'x' ? state : undefined
}

export interface WireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool' | 'function'
  content: string | null
  name?: string
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
  tool_call_id?: string
  function_call?: { name: string; arguments: Record<string, unknown> }
  functions_state_id?: string
}

export interface WireRequest {
  [extra: string]: unknown
  model: string
  messages: WireMessage[]
  stream: true
  temperature?: number
  max_tokens?: number
  stop?: string[]
  tools?: Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }>
  functions?: Array<{ name: string; description: string; parameters: Record<string, unknown> }>
  function_call?: 'auto'
  stream_options?: { include_usage: true }
}

/** Placeholder text for content these routes cannot carry. */
function placeholder(block: ContentBlock): string | undefined {
  switch (block.type) {
    case 'image': return '[image omitted: this model accepts text only]'
    case 'file': return '[file omitted: this model accepts text only]'
    default: return undefined
  }
}

/** Join the model-visible text of a message. */
function textOf(blocks: readonly ContentBlock[]): string {
  const parts: string[] = []
  for (const block of blocks) {
    if (block.type === 'text') parts.push(block.text)
    else {
      const note = placeholder(block)
      if (note !== undefined) parts.push(note)
    }
  }
  return parts.join('')
}

/** Parse tool-call arguments into an object; malformed values degrade to `{ value }`. */
export function parseArguments(raw: string): Record<string, unknown> {
  if (raw.trim().length === 0) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    // fall through
  }
  return { value: raw }
}

/** GigaChat wants a function result as a string holding a JSON object. */
export function functionResultContent(text: string, isError: boolean): string {
  const trimmed = text.trim()
  if (!isError && trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return trimmed
    } catch {
      // not JSON: wrap below
    }
  }
  return JSON.stringify(isError ? { error: text || 'tool failed' } : { result: text.length > 0 ? text : '(no output)' })
}

interface ToolCall { id: string; name: string; arguments: string }

function toolCallsOf(message: RequestMessage): ToolCall[] {
  const calls: ToolCall[] = []
  for (const block of message.content) {
    if (block.type === 'tool-call') calls.push({ id: String(block.id), name: block.name, arguments: block.arguments })
  }
  return calls
}

interface ToolResult { text: string; isError: boolean }

/** Index every tool result by its call id. */
function resultsById(messages: readonly RequestMessage[]): Map<string, ToolResult> {
  const out = new Map<string, ToolResult>()
  for (const message of messages) {
    if (message.role === 'tool') {
      out.set(String(message.toolCallId), { text: textOf(message.content), isError: message.isError === true })
    }
  }
  return out
}

/**
 * Serialize the conversation for one dialect.
 * @param messages - request history in order.
 * @param dialect - wire dialect.
 * @param useTools - false renders tool calls and results as plain text (for
 *   models that are sent no tool declarations).
 * @param system - optional one-shot system prompt.
 */
export function serializeMessages(
  messages: readonly RequestMessage[],
  dialect: Dialect,
  useTools: boolean,
  system?: string,
): WireMessage[] {
  const systemParts: string[] = []
  if (system !== undefined && system.length > 0) systemParts.push(system)
  const body: WireMessage[] = []
  const results = resultsById(messages)
  const consumed = new Set<string>()
  const callNames = new Map<string, string>()

  for (const message of messages) {
    switch (message.role) {
      case 'system': {
        const text = textOf(message.content)
        if (text.length === 0) break
        // GigaChat reads one leading system message; merge them all there.
        if (dialect === 'gigachat' || body.length === 0) systemParts.push(text)
        else body.push({ role: 'system', content: text })
        break
      }
      case 'developer':
        // Tool activation/removal only; the request's tool list already reflects it.
        break
      case 'user':
        body.push({ role: 'user', content: textOf(message.content) })
        break
      case 'assistant': {
        const text = textOf(message.content)
        const calls = toolCallsOf(message)
        for (const call of calls) callNames.set(call.id, call.name)
        if (calls.length === 0) {
          if (text.length > 0) body.push({ role: 'assistant', content: text })
          break
        }
        if (!useTools) {
          const lines = calls.map(call => `[tool call ${call.name}(${call.arguments})]`)
          body.push({ role: 'assistant', content: [text, ...lines].filter(part => part.length > 0).join('\n') })
          break
        }
        if (dialect === 'openai') {
          body.push({
            role: 'assistant',
            content: text.length > 0 ? text : null,
            tool_calls: calls.map(call => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: JSON.stringify(parseArguments(call.arguments)) },
            })),
          })
          break
        }
        // GigaChat: one function call per assistant message, each followed by its result.
        calls.forEach((call, i) => {
          const state = decodeGigaChatStateId(call.id)
          body.push({
            role: 'assistant',
            content: i === 0 ? text : '',
            function_call: { name: call.name, arguments: parseArguments(call.arguments) },
            ...state === undefined ? {} : { functions_state_id: state },
          })
          const result = results.get(call.id)
          body.push({
            role: 'function',
            name: call.name,
            content: functionResultContent(result?.text ?? '(no result)', result?.isError ?? false),
          })
          consumed.add(call.id)
        })
        break
      }
      case 'tool': {
        const id = String(message.toolCallId)
        if (consumed.has(id)) break
        const text = textOf(message.content)
        const name = callNames.get(id) ?? 'tool'
        if (!useTools) {
          body.push({ role: 'user', content: `[tool result ${name}${message.isError === true ? ' (error)' : ''}]\n${text}` })
        } else if (dialect === 'openai') {
          body.push({ role: 'tool', tool_call_id: id, content: text.length > 0 ? text : '(no output)' })
        } else {
          // A result without a call in this history (truncated by compaction): keep it as text.
          body.push({ role: 'user', content: `[tool result ${name}]\n${text}` })
        }
        break
      }
      default:
        break
    }
  }

  const wire: WireMessage[] = []
  if (systemParts.length > 0) wire.push({ role: 'system', content: systemParts.join('\n\n') })
  wire.push(...body)
  return wire
}

/** Tool declarations as the wire expects (deferred-loading marker dropped). */
function declarations(tools: readonly ToolSchema[], dialect: Dialect) {
  return tools.map(tool => ({
    name: tool.name,
    description: tool.description,
    parameters: dialect === 'gigachat' ? sanitizeSchema(tool.parameters) : tool.parameters,
  }))
}

/**
 * Build the streaming chat-completions body.
 * @param options - the harness request.
 * @param route - the resolved route.
 * @param modelTools - whether the selected model is sent tools.
 */
export function serializeRequest(options: GenerateOptions, route: ResolvedRoute, modelTools: boolean): WireRequest {
  const tools = options.tools ?? []
  const useTools = modelTools && tools.length > 0
  const temperature = options.temperature ?? route.temperature
  const reserved = new Set(['model', 'messages', 'stream', 'tools', 'functions', 'function_call', 'stream_options'])
  const extra = Object.fromEntries(Object.entries(route.extraBody).filter(([key]) => !reserved.has(key)))
  const request: WireRequest = {
    ...extra,
    model: options.model,
    messages: serializeMessages(options.messages, route.dialect, useTools, options.system),
    stream: true,
    ...temperature === undefined ? {} : { temperature },
    ...options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens },
    ...options.stop !== undefined && options.stop.length > 0 ? { stop: [...options.stop] } : {},
  }
  if (route.dialect === 'openai') {
    request.stream_options = { include_usage: true }
    if (useTools) request.tools = declarations(tools, 'openai').map(fn => ({ type: 'function' as const, function: fn }))
  } else if (useTools) {
    request.functions = declarations(tools, 'gigachat')
    request.function_call = 'auto'
  }
  return request
}
