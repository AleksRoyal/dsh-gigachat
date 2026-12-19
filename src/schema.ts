/**
 * Make tool JSON Schemas acceptable to the GigaChat API.
 *
 * GigaChat validates `functions[].parameters` more strictly than OpenAI
 * servers: an `object` without `properties` is rejected with
 * `422 Field 'properties…' is missing`, and meta keys such as `$schema` are
 * not expected. The schema is copied, never mutated.
 * @module dsh-gigachat/schema
 */

const DROP = new Set(['$schema', '$id', '$comment', 'examples', 'deprecated', 'readOnly', 'writeOnly'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clean(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(clean)
  if (!isRecord(node)) return node
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node)) {
    if (DROP.has(key)) continue
    if ((key === 'properties' || key === '$defs' || key === 'definitions' || key === 'patternProperties') && isRecord(value)) {
      out[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, clean(child)]))
    } else {
      out[key] = clean(value)
    }
  }
  const type = out.type
  const isObject = type === 'object' || (Array.isArray(type) && type.includes('object'))
  if (isObject && !isRecord(out.properties)) out.properties = {}
  return out
}

/**
 * Return a GigaChat-safe copy of a tool parameter schema.
 * @param schema - JSON Schema of the tool arguments.
 */
export function sanitizeSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const copy = clean(schema)
  const root = isRecord(copy) ? copy : {}
  if (root.type === undefined) root.type = 'object'
  if (root.type === 'object' && !isRecord(root.properties)) root.properties = {}
  return root
}
