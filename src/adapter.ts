/**
 * `GigaChatAdapter` — the harness `LlmAdapter` for one route (Cloud.ru or the
 * GigaChat API). Configuration is read through a thunk on every operation,
 * credentials are resolved per request, and admission is limited per route
 * (the GigaChat personal plan answers 429 to a second concurrent request).
 * @module dsh-gigachat/adapter
 */

import { attributionHeaders, LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ModelEntry, ResolvedRoute } from './config.js'
import { normalizeAuthKey, TokenCache } from './auth.js'
import { createFetch, httpError, readSseData, safeEndpoint } from './http.js'
import type { FetchLike } from './http.js'
import { serializeRequest } from './serialize.js'
import { translateStream } from './translate.js'
import { Gate } from './gate.js'

/** Ids that a model listing returns but that are not chat models. */
const NON_CHAT = /embed|rerank|whisper|tts|stt|speech|audio|vision-encoder|bge-|e5-|clip|ocr|kandinsky|image|moderation/iu

/** How long a model listing is trusted, ms. */
const LISTING_TTL_MS = 10 * 60_000

export interface AdapterOptions {
  route: () => ResolvedRoute
  /** Resolve a credential reference to its current value. */
  secret: (name: string) => Promise<string | undefined>
  /** Base fetch (tests inject a fake). */
  fetch?: FetchLike
  logger?: { debug(message: string): void; warn(message: string): void }
  now?: () => number
}

interface Listing { at: number; key: string; ids: string[] }

export class GigaChatAdapter extends LlmAdapter {
  private readonly tokens: TokenCache
  private gate: Gate | undefined
  private listing: Listing | undefined
  private listingInflight: Promise<string[] | undefined> | undefined
  private fetchCache: { caFile: string; fetch: FetchLike } | undefined

  constructor(private readonly options: AdapterOptions) {
    super()
    this.tokens = new TokenCache(options.now)
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private label(route: ResolvedRoute): string {
    return route.displayName
  }

  private fetchFor(route: ResolvedRoute): FetchLike {
    if (this.fetchCache?.caFile !== route.caFile) {
      this.fetchCache = { caFile: route.caFile, fetch: createFetch(route.caFile, this.options.fetch) }
    }
    return this.fetchCache.fetch
  }

  /** Bearer token for one request: the API key, or a fresh OAuth token. */
  private async bearer(route: ResolvedRoute, signal?: AbortSignal): Promise<string> {
    const raw = await this.options.secret(route.secretEnv)
    if (raw === undefined || raw.trim().length === 0) {
      throw new LlmError(
        `${this.label(route)}: credential ${route.secretEnv} is not set. Store it in $DSH_HOME/.credentials.yaml under refs: or export it before starting DSH.`,
        'MISSING_CREDENTIAL',
      )
    }
    if (route.dialect === 'openai') {
      const key = raw.trim()
      if (!/^[\x21-\x7E]+$/u.test(key)) {
        throw new LlmError(`${this.label(route)}: credential ${route.secretEnv} contains characters an HTTP header cannot carry`, 'INVALID_CREDENTIAL')
      }
      return key
    }
    return this.tokens.get({
      authURL: route.authURL,
      scope: route.scope,
      authKey: normalizeAuthKey(raw),
      fetch: this.fetchFor(route),
      ...signal === undefined ? {} : { signal },
    })
  }

  private async invalidateToken(route: ResolvedRoute): Promise<void> {
    if (route.dialect !== 'gigachat') return
    const raw = await this.options.secret(route.secretEnv)
    if (raw === undefined) return
    try {
      this.tokens.invalidate({ authURL: route.authURL, scope: route.scope, authKey: normalizeAuthKey(raw), fetch: this.fetchFor(route) })
    } catch {
      // An unusable key has no cached token.
    }
  }

  private headers(token: string, accept: string): Record<string, string> {
    return {
      'content-type': 'application/json',
      accept,
      authorization: `Bearer ${token}`,
      ...attributionHeaders(),
    }
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.options.route().displayName }
  }

  /** Read `GET /models`; undefined when the listing is unavailable. */
  private async fetchListing(route: ResolvedRoute, signal?: AbortSignal): Promise<string[] | undefined> {
    try {
      const token = await this.bearer(route, signal)
      const response = await this.fetchFor(route)(`${route.baseURL}/models`, {
        method: 'GET',
        headers: this.headers(token, 'application/json'),
        ...signal === undefined ? {} : { signal },
      })
      if (!response.ok) {
        this.options.logger?.debug(`${this.label(route)}: model listing failed with HTTP ${response.status}`)
        await response.body?.cancel()
        return undefined
      }
      const body = await response.json() as { data?: Array<{ id?: unknown; type?: unknown }> }
      const ids = (body.data ?? [])
        .filter(entry => typeof entry.id === 'string' && entry.id.length > 0)
        // GigaChat marks embedders with type "embedder"; keep chat models only.
        .filter(entry => entry.type === undefined || entry.type === 'chat')
        .map(entry => entry.id as string)
        .filter(id => !NON_CHAT.test(id))
      return ids.length > 0 ? ids : undefined
    } catch (error: unknown) {
      this.options.logger?.debug(`${this.label(route)}: model listing failed: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  private async listedIds(route: ResolvedRoute): Promise<string[] | undefined> {
    if (!route.discover) return undefined
    const key = `${route.baseURL}\n${route.secretEnv}`
    if (this.listing !== undefined && this.listing.key !== key) this.listing = undefined
    const fresh = this.listing !== undefined && this.now() - this.listing.at < LISTING_TTL_MS
    if (fresh) return this.listing?.ids
    this.listingInflight ??= this.fetchListing(route, AbortSignal.timeout(10_000)).then(ids => {
      if (ids !== undefined) this.listing = { at: this.now(), key, ids }
      return ids ?? this.listing?.ids
    }).finally(() => { this.listingInflight = undefined })
    return this.listingInflight
  }

  private entryFor(route: ResolvedRoute, model: string): (ModelEntry & { tools: boolean }) | undefined {
    return route.models.find(entry => entry.id === model)
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const route = this.options.route()
    const listed = await this.listedIds(route)
    const ids = listed ?? route.models.map(entry => entry.id)
    const visible = ids.filter(id => route.modelFilter === undefined || route.modelFilter.test(id))
    return visible.map(id => ({
      provider,
      id,
      name: this.entryFor(route, id)?.name ?? id,
      inputModalities: ['text'] as const,
    }))
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const route = this.options.route()
    const entry = this.entryFor(route, model)
    return {
      provider,
      id: model,
      name: entry?.name ?? model,
      inputModalities: ['text'],
      context: { contextWindow: entry?.contextWindow ?? route.defaultContextWindow },
      defaultMaxTokens: entry?.maxTokens ?? route.maxTokens,
    }
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const route = this.options.route()
    if (this.gate === undefined || this.gate.limit !== route.maxConcurrentRequests) {
      this.gate = new Gate(route.maxConcurrentRequests)
    }
    const release = await this.gate.acquire(route.queueTimeoutMs, options.signal, this.label(route))
    try {
      yield* this.streamOnce(options, route)
    } finally {
      release()
    }
  }

  private async * streamOnce(options: GenerateOptions, route: ResolvedRoute): AsyncIterable<StreamChunk> {
    const local = new AbortController()
    const signal = options.signal === undefined ? local.signal : AbortSignal.any([options.signal, local.signal])
    let idleTimer: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    const arm = (): void => {
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        timedOut = true
        local.abort(new Error('idle timeout'))
      }, route.requestTimeoutMs)
    }
    arm()
    try {
      const entry = this.entryFor(route, options.model)
      const body = JSON.stringify(serializeRequest(options, route, entry?.tools ?? true))
      const response = await this.post(route, body, signal)
      if (response.body === null) throw new LlmError(`${this.label(route)} returned no response body`, 'EMPTY_RESPONSE')
      for await (const chunk of translateStream(readSseData(response.body))) {
        arm()
        yield chunk
      }
    } catch (error: unknown) {
      if (timedOut) {
        throw new LlmError(`${this.label(route)}: no data for ${route.requestTimeoutMs} ms`, 'TIMEOUT', { cause: error })
      }
      if (options.signal?.aborted === true) throw new LlmError(`${this.label(route)}: request aborted`, 'ABORTED', { cause: error })
      if (error instanceof LlmError) throw error
      throw new LlmError(`${this.label(route)}: stream from ${safeEndpoint(route.baseURL)} failed`, 'TRANSPORT', { cause: error })
    } finally {
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      local.abort(new Error('stream finished'))
    }
  }

  /** POST the chat request; on a 401 from GigaChat refresh the token once. */
  private async post(route: ResolvedRoute, body: string, signal: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.bearer(route, signal)
      let response: Response
      try {
        response = await this.fetchFor(route)(`${route.baseURL}/chat/completions`, {
          method: 'POST',
          headers: this.headers(token, 'text/event-stream'),
          body,
          signal,
        })
      } catch (error: unknown) {
        if (signal.aborted) throw error
        throw new LlmError(
          `${this.label(route)}: request to ${safeEndpoint(route.baseURL)} failed${route.dialect === 'gigachat' ? ' (certificate error? see caFile / NODE_EXTRA_CA_CERTS)' : ''}`,
          'TRANSPORT',
          { cause: error },
        )
      }
      if (response.ok) return response
      if (response.status === 401 && route.dialect === 'gigachat' && attempt === 0) {
        await response.body?.cancel()
        await this.invalidateToken(route)
        continue
      }
      throw await httpError(response, this.label(route))
    }
  }
}
