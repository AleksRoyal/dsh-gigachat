import { describe, expect, it } from 'vitest'
import { sanitizeSchema } from '../src/schema.js'

describe('sanitizeSchema', () => {
  it('adds properties to bare objects, drops meta keys, keeps the input intact', () => {
    const input = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: { args: { type: 'object' }, list: { type: 'array', items: { type: 'object' } } },
      required: ['args'],
    }
    const out = sanitizeSchema(input)
    expect(out).toEqual({
      type: 'object',
      properties: { args: { type: 'object', properties: {} }, list: { type: 'array', items: { type: 'object', properties: {} } } },
      required: ['args'],
    })
    expect(input.$schema).toBeDefined()
    expect((input.properties.args as Record<string, unknown>).properties).toBeUndefined()
  })
  it('fills an empty root', () => {
    expect(sanitizeSchema({})).toEqual({ type: 'object', properties: {} })
  })
  it('does not treat a property named $schema as a meta key', () => {
    expect(sanitizeSchema({ type: 'object', properties: { $schema: { type: 'string' } } }).properties).toEqual({ $schema: { type: 'string' } })
  })
})
