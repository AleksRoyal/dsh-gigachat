/**
 * Translate streamed chat-completion chunks into harness `StreamChunk`s.
 *
 * Handles both dialects in one pass:
 * - OpenAI `delta.tool_calls[]` whose `function.arguments` arrive in fragments;
 * - GigaChat `delta.function_call` that arrives whole (arguments as an
 *   object), plus `functions_state_id`, and the GigaChat finish reasons
 *   `function_call`, `blacklist` and `error`.
 * Text and reasoning stream as they arrive; `block-end`, `usage` and `finish`
 * come last, so nothing follows `finish`.
 * @module dsh-gigachat/translate
 */

import { EMPTY_RESPONSE_CODE, LlmError } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, FinishReason, StreamChunk, TokenUsage, ToolCallId as ToolCallIdType } from '@deepseek-ai/dsh-llm'
import { encodeGigaChatCallId } from './serialize.js'

/** Brand a string as a tool-call id (type-only, stable across harness versions). */
const ToolCallId = (id: string): ToolCallIdType => id as unknown as ToolCallIdType

interface WireDelta {
  content?: string | null
  reasoning_content?: string | null
  reasoning?: string | null
  tool_calls?: null | Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>
  function_call?: null | { name?: string; arguments?: unknown }
  functions_state_id?: string
}

interface WireChunk {
  choices?: null | Array<{
    delta?: WireDelta | null
    message?: WireDelta | null
    finish_reason?: string | null
  }>
  usage?: null | { prompt_tokens?: number | null; completion_tokens?: number | null; total_tokens?: number | null; precached_prompt_tokens?: number | null }
  error?: { message?: string } | string | null
  message?: string
}

interface OpenBlock {
  index: number
  kind: 'text' | 'reasoning' | 'tool-call'
  text: string
  callId?: string
  name?: string
}

/** Map a wire finish reason to the harness vocabulary. */
export function mapFinishReason(reason: string): FinishReason {
  switch (reason) {
    case 'stop': return { kind: 'stop' }
    case 'tool_calls':
    case 'function_call': return { kind: 'tool-calls' }
    case 'length': return { kind: 'max-tokens' }
    case 'content_filter':
    case 'blacklist':
      return { kind: 'error', failure: { message: 'The model refused to answer (content filter).', code: 'CONTENT_REFUSED' } }
    case 'error':
      return { kind: 'error', failure: { message: 'The model produced invalid function arguments.', code: 'INVALID_TOOL_ARGUMENTS' } }
    default:
      return { kind: 'error', failure: { message: `The model stopped: ${reason}`, code: 'UNKNOWN' } }
  }
}

function closeBlock(block: OpenBlock): ContentBlock {
  switch (block.kind) {
    case 'text': return { type: 'text', text: block.text }
    case 'reasoning': return { type: 'reasoning', text: block.text }
    case 'tool-call': return { type: 'tool-call', id: ToolCallId(block.callId ?? ''), name: block.name ?? '', arguments: block.text }
  }
}

function mintOpenAICallId(index: number): string {
  return `call_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}_${index}`
}

/**
 * Consume SSE `data:` payloads and yield harness chunks.
 * @param lines - payload strings (prefix stripped, `[DONE]` included).
 */
export async function* translateStream(lines: AsyncIterable<string>): AsyncGenerator<StreamChunk> {
  let nextIndex = 0
  let textBlock: OpenBlock | undefined
  let reasoningBlock: OpenBlock | undefined
  const toolBlocks = new Map<number, OpenBlock>()
  const order: OpenBlock[] = []
  let finishReason: string | undefined
  let usage: TokenUsage | undefined
  let stateId: string | undefined
  let gigaCalls = 0

  const open = (kind: OpenBlock['kind']): OpenBlock => {
    const block: OpenBlock = { index: nextIndex++, kind, text: '' }
    order.push(block)
    return block
  }

  for await (const data of lines) {
    if (data === '[DONE]') break
    if (data.length === 0) continue
    let chunk: WireChunk
    try {
      chunk = JSON.parse(data) as WireChunk
    } catch {
      throw new LlmError(`Malformed stream payload: ${data.slice(0, 120)}`, 'MALFORMED_RESPONSE')
    }
    const errorMessage = typeof chunk.error === 'string' ? chunk.error : chunk.error?.message
    if (typeof errorMessage === 'string' && errorMessage.length > 0) throw new LlmError(errorMessage, 'SERVER')

    for (const choice of chunk.choices ?? []) {
      const delta = choice.delta ?? choice.message ?? {}

      if (typeof delta.functions_state_id === 'string' && delta.functions_state_id.length > 0) {
        stateId = delta.functions_state_id
      }

      const reasoning = delta.reasoning_content ?? delta.reasoning
      if (typeof reasoning === 'string' && reasoning.length > 0) {
        if (reasoningBlock === undefined) {
          reasoningBlock = open('reasoning')
          yield { type: 'block-start', index: reasoningBlock.index, blockType: 'reasoning' }
        }
        reasoningBlock.text += reasoning
        yield { type: 'reasoning-delta', index: reasoningBlock.index, text: reasoning }
      }

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        if (textBlock === undefined) {
          textBlock = open('text')
          yield { type: 'block-start', index: textBlock.index, blockType: 'text' }
        }
        textBlock.text += delta.content
        yield { type: 'text-delta', index: textBlock.index, text: delta.content }
      }

      for (const call of delta.tool_calls ?? []) {
        const key = call.index ?? 0
        let block = toolBlocks.get(key)
        if (block === undefined) {
          block = open('tool-call')
          block.callId = typeof call.id === 'string' && call.id.length > 0 ? call.id : mintOpenAICallId(block.index)
          toolBlocks.set(key, block)
          yield { type: 'block-start', index: block.index, blockType: 'tool-call' }
        }
        if (block.name === undefined && typeof call.function?.name === 'string' && call.function.name.length > 0) {
          block.name = call.function.name
        }
        const fragment = typeof call.function?.arguments === 'string' ? call.function.arguments : ''
        if (fragment.length > 0) {
          block.text += fragment
          yield {
            type: 'tool-call-delta',
            index: block.index,
            id: ToolCallId(block.callId ?? ''),
            ...block.name === undefined ? {} : { name: block.name },
            argumentsDelta: fragment,
          }
        }
      }

      const fn = delta.function_call
      if (fn != null && typeof fn.name === 'string' && fn.name.length > 0) {
        const block = open('tool-call')
        block.name = fn.name
        // The id is finalized at the end, once functions_state_id is known.
        block.callId = `pending_${gigaCalls++}`
        const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {})
        block.text = args
        yield { type: 'block-start', index: block.index, blockType: 'tool-call' }
        toolBlocks.set(-1 - block.index, block)
      }

      if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
        finishReason = choice.finish_reason
      }
    }

    if (chunk.usage != null) {
      const input = chunk.usage.prompt_tokens ?? 0
      const output = chunk.usage.completion_tokens ?? 0
      usage = {
        inputTokens: input,
        outputTokens: output,
        totalTokens: chunk.usage.total_tokens ?? input + output,
        ...chunk.usage.precached_prompt_tokens == null ? {} : { cacheReadTokens: chunk.usage.precached_prompt_tokens },
      }
    }
  }

  // GigaChat calls: mint ids carrying functions_state_id and emit their arguments.
  let n = 0
  for (const block of order) {
    if (block.kind !== 'tool-call' || block.callId?.startsWith('pending_') !== true) continue
    block.callId = encodeGigaChatCallId(stateId, n++)
    yield { type: 'tool-call-delta', index: block.index, id: ToolCallId(block.callId), name: block.name ?? '', argumentsDelta: block.text }
  }

  for (const block of order) yield { type: 'block-end', index: block.index, block: closeBlock(block) }
  if (usage !== undefined) yield { type: 'usage', usage }
  const hasCalls = order.some(block => block.kind === 'tool-call')
  let reason = mapFinishReason(finishReason ?? (hasCalls ? 'tool_calls' : 'stop'))
  if (reason.kind === 'stop' && hasCalls) reason = { kind: 'tool-calls' }
  const empty = order.every(block => block.kind !== 'tool-call' && block.text.length === 0)
  if (reason.kind === 'stop' && empty) {
    reason = { kind: 'error', failure: { message: 'The model returned an empty response.', code: EMPTY_RESPONSE_CODE } }
  }
  yield { type: 'finish', reason }
}
