# Changelog

## 0.3.0 — 2026-12-28

- Support DeepSeek Harness 0.4: peer range widened to `>=0.2.0-0 <0.5.0-0` (DSH 0.4.0-rc.1 refused 0.2.x as incompatible). No code changes were needed: the LLM adapter and credentials seams are unchanged.
- Tested on DSH 0.4.0-rc.1 (both protocols in a real agent loop, key page on Plugins → dsh-gigachat → Settings) and still on 0.3.0-rc.4.
- Development dependencies moved to DSH 0.4.0-rc.1, cordis 4.3.0, schemastery 3.21.0.
- Docs: a hand-edited `~/.dsh/.credentials.yaml` must be readable only by its owner on Linux and macOS (`chmod 600`), otherwise DSH 0.4 refuses to start.

## 0.2.0 — 2026-12-19

- Keys on the plugin page: **Plugins → dsh-gigachat** now has a field for the Cloud.ru API key and the GigaChat Authorization key, with status, Replace and Remove. Keys go to the DSH credential store; a saved key works on the next request without a restart. English, Russian and Chinese interface.
- README rewritten: short English overview, a step-by-step Russian guide (key → install → key on the plugin page → model → check) with screenshots.

## 0.1.2 — 2026-12-19

- Fix Cloud.ru streaming: accept `usage: null` chunks instead of failing with `TRANSPORT` (found and fixed by Alexandr Polyakov on a real Cloud.ru key).
- Also accept `null` in `function_call`, `tool_calls`, `choices`, `delta` and usage counters.

## 0.1.1 — 2026-12-18

- Cloud.ru `GigaChat/GigaChat-4-708B-A41`: context 1M tokens, as the Cloud.ru model page states.
- New `extraBody` option: extra fields for every chat request (e.g. `provider: { sort: price }`).

## 0.1.0 — 2026-12-18

First release.

- `cloudru` route: Cloud.ru Foundation Models over the OpenAI-compatible API, API key from `CLOUDRU_API_KEY`.
- `gigachat` route: Sber GigaChat API with OAuth (Authorization key from `GIGACHAT_AUTH_KEY`, scopes PERS/B2B/CORP), native `functions` / `function_call` and `functions_state_id`.
- Streaming text, reasoning and tool calls; model discovery via `GET /models`; per-route concurrency queue; idle timeout; per-route `caFile`.
- Tested on DeepSeek Harness 0.3.0-rc.4.
