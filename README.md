# dsh-gigachat

English | [Русский](README.ru.md)

[![npm](https://img.shields.io/npm/v/dsh-gigachat)](https://www.npmjs.com/package/dsh-gigachat) [![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Sber **GigaChat** models for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH), as a native LLM adapter. The plugin registers two provider routes through `ctx.llm.registerAdapter`:

| Route | Service | Wire | Credential |
|---|---|---|---|
| `cloudru` | [Cloud.ru Foundation Models](https://cloud.ru/) | OpenAI-compatible chat completions, `tools` / `tool_calls` | API key → `CLOUDRU_API_KEY` |
| `gigachat` | [GigaChat API](https://developers.sber.ru/docs/ru/gigachat/api/overview) | native GigaChat: `functions` / `function_call`, `functions_state_id` | Authorization key → `GIGACHAT_AUTH_KEY` (exchanged for a 30-minute OAuth token) |

Both routes stream text, reasoning and tool calls into the harness, so GigaChat can drive the full agent loop (read files, run commands, edit code). No local proxy, no extra process, no runtime dependencies beyond the harness itself.

```yaml
provider: gigachat        # or cloudru
model: GigaChat-2-Max     # or GigaChat/GigaChat-4-708B-A41 on Cloud.ru
```

> **Status:** early release for a developer-preview harness. DSH changes its internal interfaces between release candidates; see [Compatibility](#compatibility).

## Features

- **Two ways to reach GigaChat** — pay-as-you-go through Cloud.ru with a plain API key, or the Sber GigaChat API with personal (`GIGACHAT_API_PERS`), business (`B2B`) or corporate (`CORP`) scope.
- **Native function calling for GigaChat API.** Harness tools are sent as `functions`; GigaChat's single `function_call` per turn, object arguments and `role: "function"` results are translated both ways. `functions_state_id` is kept inside the tool-call id, so it survives session save, resume and fork.
- **Tool schemas GigaChat accepts.** Object schemas without `properties` (which GigaChat rejects with `422`) are fixed on the fly; the original schema is not touched.
- **Model discovery.** The model picker shows what the endpoint serves (`GET /models`); embedding and reranker models are filtered out. A shipped catalog covers offline use and provides context sizes.
- **Weak models without tools.** Models marked `tools: false` (by default GigaChat 2 Lite) are sent no tool declarations, and earlier tool history is rendered as text, so they answer instead of hallucinating calls.
- **Per-route concurrency.** The GigaChat personal plan allows one request at a time (more returns `429`); requests are queued instead of failing. Cloud.ru defaults to 4.
- **Keys on the plugin page.** Paste keys on **Plugins → dsh-gigachat**; they go to the DSH credential store, never into configuration. Credentials are references resolved per request through DSH credentials (or the launch environment), so a rotated key works without a restart.
- **Russian Trusted Root CA, per route.** Set `caFile` to trust the Sber certificate chain for this route only, or use `NODE_EXTRA_CA_CERTS` for the whole process.
- **Harness-friendly errors.** HTTP failures map to DSH failure codes (`AUTH`, `QUOTA`, `RATE_LIMIT` with `Retry-After`, `CONTEXT_WINDOW_EXCEEDED`, `SERVER`, `TIMEOUT`), so `dsh-llm-retry` and other recovery plugins work as with built-in providers.

## Requirements

- DeepSeek Harness with the `@deepseek-ai/dsh-base` bundle. Tested with **DSH 0.4.0-rc.1** and **0.3.0-rc.4**; the declared peer range is `>=0.2.0-0 <0.5.0-0`.
- Node.js `^22.19.0 || >=24.9.0` (what DSH itself requires).
- A Cloud.ru Foundation Models API key, a GigaChat API Authorization key, or both.

## Quick start

1. **Get a key.** Cloud.ru: console → **Foundation Models** → **API keys** → **Personal keys** → **Create key**. GigaChat API: [developers.sber.ru](https://developers.sber.ru/studio/) → your GigaChat API project → **Get new key** → copy the **Authorization key**.
2. **Install the plugin.** In the DSH app open **Plugins** → **Add plugin**, type `dsh-gigachat`, press **Install**. From a terminal: `dsh plugin add dsh-gigachat`, or a downloaded file: `dsh plugin add ./dsh-gigachat-0.2.0.tgz` (add `--profile <name>` for a non-default profile).
3. **Paste the key.** **Plugins** → **dsh-gigachat** (the **Settings** tab in DSH 0.4): the page has a field for each key. Press **Save key**; the status turns green. No restart needed.
4. **Pick a model.** In the chat box open **Select model** → **Cloud.ru Foundation Models** → **GigaChat 4 Ultra (708B-A41)** (or **GigaChat API** → GigaChat 2 Max).
5. **Check it.** Ask *"List the files in this folder"*. The agent should run a tool and answer.

A step-by-step guide in Russian, from creating the Cloud.ru key to the first answer, with Windows paths, is in [README.ru.md](README.ru.md).

![Keys on the plugin page](docs/keys-saved.png)

## Keys

The plugin settings page (**Plugins → dsh-gigachat**) stores keys in the DSH credential store (`~/.dsh/.credentials.yaml`, on Windows `C:\Users\<you>\.dsh\.credentials.yaml`) and never shows them again: only the first and last characters, with **Replace** and **Remove** buttons.

You can also write the file yourself, under `refs:`:

```yaml
refs:
  CLOUDRU_API_KEY: <Cloud.ru API key>
  GIGACHAT_AUTH_KEY: <GigaChat Authorization key>
```

or set the same names as environment variables before starting DSH. A value in the file wins over the environment.

On Linux and macOS the file must be readable only by its owner: if you create it by hand, run `chmod 600 ~/.dsh/.credentials.yaml`, or DSH 0.4 refuses to start. Keys saved on the plugin page get the right mode automatically.

For the GigaChat API, the Authorization key may also be given as `client_id:client_secret` or with a `Basic ` prefix. A Client ID alone is rejected with a clear message. Business and corporate projects need `scope` (see below).

## Configuration

All fields are optional. Put overrides in the profile's `cordis.patch.yml`. A patch replaces the entry's whole `config`, so repeat every field you want to keep:

```yaml
- id: llm-gigachat
  config:
    cloudru:
      enabled: true
    gigachat:
      scope: GIGACHAT_API_B2B
      caFile: /etc/ssl/certs/russian_trusted_root_ca.pem
```

Fields of both blocks (`cloudru`, `gigachat`):

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Register the route. |
| `provider` | `cloudru` / `gigachat` | Route id in DSH. Change it if another plugin already owns that id. |
| `displayName` | `Cloud.ru Foundation Models` / `GigaChat API` | Name in the picker. |
| `baseURL` | `https://foundation-models.api.cloud.ru/v1` / `https://api.giga.chat/v1` | API endpoint (with `/v1`). |
| `caFile` | — | PEM bundle trusted in addition to Node's roots, for this route only. |
| `discover` | `true` | Read the model list from `GET {baseURL}/models` (cached for 10 minutes). |
| `modelFilter` | — | Regular expression (case-insensitive); only matching model ids are listed. |
| `models` | see below | Fallback catalog and per-model settings: `id`, `name`, `contextWindow`, `maxTokens`, `tools`. |
| `defaultContextWindow` | `32768` | Context for models not in `models`. |
| `maxTokens` | `4096` | Output cap for models not in `models`. |
| `temperature` | — | Default temperature; empty keeps the provider default. |
| `requestTimeoutMs` | `120000` | Abort a stream that sends nothing for this long. |
| `maxConcurrentRequests` | `4` / `1` | Requests in flight per route; others wait in a queue. |
| `queueTimeoutMs` | `120000` | Longest wait in the queue. |
| `extraBody` | — | Extra fields merged into every chat request, e.g. Cloud.ru provider routing `provider: { sort: price }`. |

Only in `cloudru`: `apiKeyEnv` (default `CLOUDRU_API_KEY`).

Only in `gigachat`: `authKeyEnv` (default `GIGACHAT_AUTH_KEY`), `scope` (`GIGACHAT_API_PERS` | `GIGACHAT_API_B2B` | `GIGACHAT_API_CORP`), `authURL` (default `https://ngw.devices.sberbank.ru:9443/api/v2/oauth`).

Shipped catalogs:

| Route | Model | Context | Tools |
|---|---|---|---|
| `cloudru` | `GigaChat/GigaChat-4-708B-A41` | 1000000 | yes |
| `gigachat` | `GigaChat-3-Ultra`, `GigaChat-2-Max`, `GigaChat-2-Pro` | 131072 | yes |
| `gigachat` | `GigaChat-2` (Lite) | 131072 | no |

Context sizes are deliberately conservative: DSH uses them to decide when to compact history. If your model serves more, set `contextWindow` for it.

## Certificates

Sber signs its hosts (the OAuth endpoint in particular) with the **Russian Trusted Root CA**, which Node.js does not include. Without it the first GigaChat request fails with a TLS error such as `unable to get local issuer certificate`.

1. Download the root certificate from the official Gosuslugi page ([gosuslugi.ru/crt](https://www.gosuslugi.ru/crt)) — `russian_trusted_root_ca.pem` (convert from `.cer` with `openssl x509 -inform der -in file.cer -out file.pem` if needed).
2. Either set `gigachat.caFile` to that file (only this route trusts it), or start DSH with `NODE_EXTRA_CA_CERTS=/path/russian_trusted_root_ca.pem` (the whole process trusts it).

Never disable TLS verification.

## How it works

- **Adapter.** One `LlmAdapter` instance per route, registered with `ctx.llm.registerAdapter([provider], adapter)`. Requests go straight to the provider with `fetch` and the harness attribution headers; streams are parsed from SSE and emitted as `block-start` / `text-delta` / `reasoning-delta` / `tool-call-delta` / `block-end` / `usage` / `finish`.
- **GigaChat function calling.** GigaChat returns at most one call per turn, whole, with object arguments and no call id. The adapter mints the id as `gc_<functions_state_id>_<n>`; when the history is sent back, it reads the state id from the call id, emits `assistant` + `function_call` and `function` result pairs, and wraps non-JSON tool output as `{"result": "…"}` because GigaChat requires a JSON object. History produced by another provider with several parallel calls is split into consecutive pairs.
- **System prompts.** GigaChat reads one leading system message, so all system text is merged into it. Cloud.ru keeps them in place.
- **Images and files** are not sent (both routes are declared text-only); history that contains them gets a short placeholder instead of failing.
- **Tokens.** The GigaChat OAuth token is cached in memory per key and scope, refreshed a minute before expiry, and refreshed once more on a `401`.

## Compatibility

| Plugin | DeepSeek Harness |
|---|---|
| `0.3.0` | tested on `0.4.0-rc.1` and `0.3.0-rc.4`; peer range `>=0.2.0-0 <0.5.0-0` |
| `0.2.0` | tested on `0.3.0-rc.4`; peer range `>=0.2.0-0 <0.4.0-0` |

DSH is in developer preview: a release candidate can change the LLM seam. If a new DSH version reports the plugin as incompatible or a request fails after an update, open an issue with the DSH version.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `credential GIGACHAT_AUTH_KEY is not set` / `CLOUDRU_API_KEY is not set` | Paste the key on **Plugins → dsh-gigachat**, or store it under `refs:` in `~/.dsh/.credentials.yaml`. |
| `the stored value is a Client ID` | You pasted the Client ID; store the Authorization key. |
| `GigaChat OAuth: HTTP 401` | Wrong or revoked Authorization key, or the scope does not match the project (personal vs. business). |
| `unable to get local issuer certificate`, `self-signed certificate in certificate chain` | Install the Russian Trusted Root CA — see [Certificates](#certificates). |
| `HTTP 429` on GigaChat | The plan allows fewer parallel requests; keep `maxConcurrentRequests: 1`. |
| `HTTP 402` / `QUOTA` | The token package or balance is exhausted. |
| `422` mentioning a field of a tool schema | Please open an issue with the tool name: the schema needs another fix. |
| A small model invents tool calls | Set `tools: false` for it in `models`. |
| `configurable provider … is already declared` / duplicate adapter | Another plugin owns the route id; set `provider` to a different id. |

## Development

```bash
npm install
npm run check     # typecheck, tests, build
```

The tests cover both wire dialects, OAuth, schema fixes, the custom-CA fetch, and a run through the real `@deepseek-ai/dsh-llm` runtime.

## License

[MIT](LICENSE) © 2026 Alexandr Polyakov

GigaChat is a trademark of Sber. Cloud.ru is a trademark of its owner. This is an independent plugin, not affiliated with Sber, Cloud.ru or DeepSeek.
