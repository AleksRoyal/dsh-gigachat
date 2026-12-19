/**
 * Configuration for `dsh-gigachat`.
 *
 * Two independent provider routes, each with its own block:
 *
 * - `cloudru` — Cloud.ru Foundation Models, OpenAI-compatible wire, API key.
 * - `gigachat` — Sber GigaChat API, native wire (`functions` / `function_call`),
 *   Authorization key exchanged for a 30-minute OAuth token.
 *
 * Secrets never live in configuration: each block names an environment
 * variable / credential reference (`apiKeyEnv`, `authKeyEnv`) that is resolved
 * on every request, so a rotated key applies without a restart.
 * @module dsh-gigachat/config
 */

import z from '@deepseek-ai/schemastery'

/** Wire dialect spoken by a route. */
export type Dialect = 'openai' | 'gigachat'

/** One model entry of a route's catalog. */
export interface ModelEntry {
  /** Model id sent on the wire (`model` field) and selected in DSH. */
  id: string
  /** Display name in the model picker; defaults to the id. */
  name?: string
  /** Combined request + response context in tokens. */
  contextWindow?: number
  /** Default per-request output cap in tokens. */
  maxTokens?: number
  /** Whether tools (function calling) are sent to this model. */
  tools?: boolean
}

/** Fields shared by both route blocks. */
export interface RouteConfig {
  enabled?: boolean
  /** Provider route id used in DSH (`provider:` in a profile). */
  provider?: string
  displayName?: string
  baseURL?: string
  /** Extra PEM bundle trusted for this route (e.g. the Russian Trusted Root CA). */
  caFile?: string
  /** Read the model list from `GET {baseURL}/models`. */
  discover?: boolean
  /** Only models whose id matches this regular expression are listed (empty = all chat models). */
  modelFilter?: string
  /** Fallback catalog and per-model capacities. */
  models?: ModelEntry[]
  defaultContextWindow?: number
  maxTokens?: number
  temperature?: number
  /** Idle timeout for a streaming response, ms. */
  requestTimeoutMs?: number
  /** Concurrent requests per route; the rest wait in a queue. */
  maxConcurrentRequests?: number
  /** Max time a request waits in the queue, ms. */
  queueTimeoutMs?: number
  /** Extra top-level fields merged into every chat request (e.g. Cloud.ru `provider: { sort: price }`). */
  extraBody?: Record<string, unknown>
}

export interface CloudRuConfig extends RouteConfig {
  /** Credential reference holding the Cloud.ru API key. */
  apiKeyEnv?: string
}

export interface GigaChatConfig extends RouteConfig {
  /** OAuth endpoint that exchanges the Authorization key for an access token. */
  authURL?: string
  /** OAuth scope: GIGACHAT_API_PERS, GIGACHAT_API_B2B or GIGACHAT_API_CORP. */
  scope?: 'GIGACHAT_API_PERS' | 'GIGACHAT_API_B2B' | 'GIGACHAT_API_CORP'
  /** Credential reference holding the GigaChat Authorization key (base64 client_id:client_secret). */
  authKeyEnv?: string
}

export interface Config {
  cloudru?: CloudRuConfig
  gigachat?: GigaChatConfig
}

/** Default Cloud.ru catalog, used until the endpoint lists its own models. */
export const CLOUDRU_DEFAULT_MODELS: ModelEntry[] = [
  { id: 'GigaChat/GigaChat-4-708B-A41', name: 'GigaChat 4 Ultra (708B-A41)', contextWindow: 1_000_000, maxTokens: 8192 },
]

/** Default GigaChat API catalog, used until the endpoint lists its own models. */
export const GIGACHAT_DEFAULT_MODELS: ModelEntry[] = [
  { id: 'GigaChat-3-Ultra', name: 'GigaChat 3 Ultra', contextWindow: 131072, maxTokens: 8192 },
  { id: 'GigaChat-2-Max', name: 'GigaChat 2 Max', contextWindow: 131072, maxTokens: 8192 },
  { id: 'GigaChat-2-Pro', name: 'GigaChat 2 Pro', contextWindow: 131072, maxTokens: 8192 },
  { id: 'GigaChat-2', name: 'GigaChat 2 Lite', contextWindow: 131072, maxTokens: 8192, tools: false },
]

const modelEntry = z.object({
  id: z.string().required().description('Model id as the API expects it.'),
  name: z.string().description('Display name in the model picker.'),
  contextWindow: z.natural().description('Context window, tokens.'),
  maxTokens: z.natural().description('Default output cap, tokens.'),
  tools: z.boolean().default(true).description('Send tools (function calling) to this model.'),
})

function routeFields(defaults: {
  provider: string
  displayName: string
  baseURL: string
  models: ModelEntry[]
  maxConcurrentRequests: number
}) {
  return {
    enabled: z.boolean().default(true).description('Register this provider route.'),
    provider: z.string().default(defaults.provider).description('Provider route id used in DSH.'),
    displayName: z.string().default(defaults.displayName),
    baseURL: z.string().default(defaults.baseURL),
    caFile: z.string().default('').description('Extra PEM CA bundle for TLS (e.g. Russian Trusted Root CA).'),
    discover: z.boolean().default(true).description('Read the model list from GET {baseURL}/models.'),
    modelFilter: z.string().default('').description('Regular expression; only matching model ids are listed.'),
    models: z.array(modelEntry).default(defaults.models),
    defaultContextWindow: z.natural().default(32768),
    maxTokens: z.natural().default(4096),
    temperature: z.number().min(0).max(2),
    requestTimeoutMs: z.natural().default(120_000),
    maxConcurrentRequests: z.natural().min(1).default(defaults.maxConcurrentRequests),
    queueTimeoutMs: z.natural().default(120_000),
    extraBody: z.dict(z.any()).default({}).description('Extra fields merged into every chat request body.'),
  }
}

export const Config: z<Config> = z.object({
  cloudru: z.object({
    ...routeFields({
      provider: 'cloudru',
      displayName: 'Cloud.ru Foundation Models',
      baseURL: 'https://foundation-models.api.cloud.ru/v1',
      models: CLOUDRU_DEFAULT_MODELS,
      maxConcurrentRequests: 4,
    }),
    apiKeyEnv: z.string().default('CLOUDRU_API_KEY').description('Credential reference with the Cloud.ru API key.'),
  }).default({}),
  gigachat: z.object({
    ...routeFields({
      provider: 'gigachat',
      displayName: 'GigaChat API',
      baseURL: 'https://api.giga.chat/v1',
      models: GIGACHAT_DEFAULT_MODELS,
      // The personal (PERS) plan allows one concurrent request; more returns 429.
      maxConcurrentRequests: 1,
    }),
    authURL: z.string().default('https://ngw.devices.sberbank.ru:9443/api/v2/oauth'),
    scope: z.union(['GIGACHAT_API_PERS', 'GIGACHAT_API_B2B', 'GIGACHAT_API_CORP'] as const).default('GIGACHAT_API_PERS'),
    authKeyEnv: z.string().default('GIGACHAT_AUTH_KEY').description('Credential reference with the GigaChat Authorization key.'),
  }).default({}),
})

/** A route block after defaults and validation. */
export interface ResolvedRoute {
  dialect: Dialect
  enabled: boolean
  provider: string
  displayName: string
  baseURL: string
  caFile: string
  discover: boolean
  modelFilter: RegExp | undefined
  models: Array<ModelEntry & { tools: boolean }>
  defaultContextWindow: number
  maxTokens: number
  temperature: number | undefined
  requestTimeoutMs: number
  maxConcurrentRequests: number
  queueTimeoutMs: number
  extraBody: Record<string, unknown>
  /** Credential reference with the secret (API key or Authorization key). */
  secretEnv: string
  /** GigaChat only. */
  authURL: string
  scope: string
}

export interface ResolvedConfig {
  cloudru: ResolvedRoute
  gigachat: ResolvedRoute
}

function cleanURL(value: string, field: string): string {
  const trimmed = value.trim().replace(/\/+$/u, '')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error(`dsh-gigachat: ${field} is not a valid URL: ${JSON.stringify(value)}`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`dsh-gigachat: ${field} must be http(s): ${JSON.stringify(value)}`)
  }
  return trimmed
}

function resolveRoute(dialect: Dialect, raw: Required<RouteConfig> & Record<string, unknown>, name: string): ResolvedRoute {
  let filter: RegExp | undefined
  if (raw.modelFilter.trim().length > 0) {
    try {
      filter = new RegExp(raw.modelFilter, 'iu')
    } catch {
      throw new Error(`dsh-gigachat: ${name}.modelFilter is not a valid regular expression`)
    }
  }
  const seen = new Set<string>()
  const models = raw.models.map(entry => {
    const id = entry.id.trim()
    if (id.length === 0) throw new Error(`dsh-gigachat: ${name}.models has an entry with an empty id`)
    if (seen.has(id)) throw new Error(`dsh-gigachat: ${name}.models lists ${id} twice`)
    seen.add(id)
    return { ...entry, id, tools: entry.tools ?? true }
  })
  const provider = raw.provider.trim()
  if (!/^[a-z0-9][a-z0-9._:-]*$/iu.test(provider)) {
    throw new Error(`dsh-gigachat: ${name}.provider must be a simple id, got ${JSON.stringify(raw.provider)}`)
  }
  const secretEnv = String(dialect === 'gigachat' ? raw.authKeyEnv : raw.apiKeyEnv).trim()
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(secretEnv)) {
    throw new Error(`dsh-gigachat: ${name} credential reference must be an environment-variable name, got ${JSON.stringify(secretEnv)}`)
  }
  return {
    dialect,
    enabled: raw.enabled,
    provider,
    displayName: raw.displayName.trim() || provider,
    baseURL: cleanURL(raw.baseURL, `${name}.baseURL`),
    caFile: raw.caFile.trim(),
    discover: raw.discover,
    modelFilter: filter,
    models,
    defaultContextWindow: raw.defaultContextWindow,
    maxTokens: raw.maxTokens,
    temperature: raw.temperature as number | undefined,
    requestTimeoutMs: raw.requestTimeoutMs,
    maxConcurrentRequests: Math.max(1, raw.maxConcurrentRequests),
    queueTimeoutMs: raw.queueTimeoutMs,
    extraBody: { ...(raw.extraBody as Record<string, unknown> | undefined ?? {}) },
    secretEnv,
    authURL: dialect === 'gigachat' ? cleanURL(String(raw.authURL), `${name}.authURL`) : '',
    scope: dialect === 'gigachat' ? String(raw.scope) : '',
  }
}

/**
 * Validate the raw plugin config and apply defaults. Throws on any invalid
 * field so a broken profile fails loudly at mount.
 * @param config - raw config from the profile.
 * @returns both resolved route blocks.
 */
export function resolveConfig(config: Config = {}): ResolvedConfig {
  const parsed = Config(config) as unknown as {
    cloudru: Required<CloudRuConfig> & Record<string, unknown>
    gigachat: Required<GigaChatConfig> & Record<string, unknown>
  }
  const resolved = {
    cloudru: resolveRoute('openai', parsed.cloudru, 'cloudru'),
    gigachat: resolveRoute('gigachat', parsed.gigachat, 'gigachat'),
  }
  if (resolved.cloudru.enabled && resolved.gigachat.enabled && resolved.cloudru.provider === resolved.gigachat.provider) {
    throw new Error(`dsh-gigachat: cloudru.provider and gigachat.provider must differ (both are ${JSON.stringify(resolved.cloudru.provider)})`)
  }
  return resolved
}
