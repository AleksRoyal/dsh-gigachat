/**
 * `dsh-gigachat` — GigaChat models for DeepSeek Harness.
 *
 * Registers up to two provider routes on the LLM seam:
 * - `cloudru`  — Cloud.ru Foundation Models (OpenAI-compatible, API key);
 * - `gigachat` — Sber GigaChat API (OAuth Authorization key, native
 *   function calling).
 * Both stream text, reasoning and tool calls, read their model list from the
 * endpoint, and resolve credentials per request, so a rotated key applies
 * without a restart.
 *
 * Function plugin: no default export (the loader unwraps
 * `exports.default ?? exports`).
 * @module dsh-gigachat
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import { Config, resolveConfig } from './config.js'
import type { ResolvedRoute } from './config.js'
import { GigaChatAdapter } from './adapter.js'

export const name = 'gigachat'
export const inject = ['llm']

export { Config, resolveConfig, CLOUDRU_DEFAULT_MODELS, GIGACHAT_DEFAULT_MODELS } from './config.js'
export type { Config as GigaChatPluginConfig, ResolvedConfig, ResolvedRoute, ModelEntry } from './config.js'
export { GigaChatAdapter } from './adapter.js'
export { normalizeAuthKey } from './auth.js'
export { sanitizeSchema } from './schema.js'

/**
 * Mount the plugin.
 * @param ctx - plugin context.
 * @param config - raw plugin config from the profile.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const resolved = resolveConfig(config)
  const logger = ctx.logger('gigachat')
  const secret = async (env: string): Promise<string | undefined> => resolveCredentialRef(ctx, credentialRef(env))

  const routes: ResolvedRoute[] = [resolved.cloudru, resolved.gigachat].filter(route => route.enabled)
  for (const route of routes) {
    const adapter = new GigaChatAdapter({
      route: () => route,
      secret,
      logger: { debug: message => logger.debug(message), warn: message => logger.warn(message) },
    })
    ctx.llm.registerAdapter([route.provider], adapter)
    logger.info(`${route.displayName}: provider "${route.provider}" at ${route.baseURL} (credential ${route.secretEnv})`)
  }
  if (routes.length === 0) logger.warn('both routes are disabled; nothing registered')
}
