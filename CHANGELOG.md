# Changelog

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
