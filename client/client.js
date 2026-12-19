/**
 * dsh-gigachat — browser half: the plugin's settings page on Plugins → dsh-gigachat.
 *
 * Registers into the Plugins page's `plugins.bundle.config` slot (keyed by the
 * package name) and lets the user store, replace or clear the two keys this
 * plugin reads:
 *
 * - `CLOUDRU_API_KEY`   — Cloud.ru Foundation Models API key;
 * - `GIGACHAT_AUTH_KEY` — GigaChat API Authorization key.
 *
 * Keys go to the DSH credential store through `ctx.remote.credentials` and are
 * write-only: the page shows only whether a key is stored (and the masked
 * preview the store offers), never the value. The host half resolves the keys
 * on every request, so a stored key works without a restart.
 *
 * Hand-written lazy CommonJS in the DSH browser module-loader format; React is
 * taken from the platform module table, so there is no build step.
 * @module dsh-gigachat/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-gigachat',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PACKAGE = 'dsh-gigachat'
    const COPY_NS = 'dshGigachat'

    /** The two credentials this plugin reads, in display order. */
    const KEYS = [
      { id: 'cloudru', ref: 'CLOUDRU_API_KEY', strict: true },
      { id: 'gigachat', ref: 'GIGACHAT_AUTH_KEY', strict: false },
    ]

    /** What an HTTP header value can carry. */
    const PRINTABLE = /^[\x21-\x7E]+$/
    /** A pasted `NAME=value` line is a mistake, not a key. */
    const ENV_LINE = /^[A-Z][A-Z0-9_]*=/

    const en = {
      summary: 'GigaChat via Cloud.ru Foundation Models or the Sber GigaChat API.',
      intro: 'Keys are stored in the DSH credential store and never shown again. A stored key works on the next request, without a restart.',
      cloudruTitle: 'Cloud.ru Foundation Models',
      cloudruHint: 'Cloud.ru console → Foundation Models → API keys → Personal keys → Create key. Then pick "Cloud.ru Foundation Models" in the model picker.',
      gigachatTitle: 'GigaChat API (Sber)',
      gigachatHint: 'developers.sber.ru → your GigaChat API project → Get new key → Authorization key (not the Client ID). Then pick "GigaChat API" in the model picker.',
      stored: 'Key stored',
      storedFrom: 'Key stored ({source})',
      missing: 'No key',
      unknown: 'Checking…',
      placeholder: 'Paste the key',
      save: 'Save key',
      saving: 'Saving…',
      replace: 'Replace',
      clear: 'Remove key',
      cancel: 'Cancel',
      saved: 'Saved.',
      cleared: 'Removed.',
      readOnly: 'This key comes from a read-only source (for example an environment variable) and cannot be changed here.',
      failed: 'The credential store did not accept the key.',
      empty: 'Paste a key first.',
      badChars: 'The key contains spaces or characters an HTTP header cannot carry.',
      envLine: 'Paste only the key value, not NAME=value.',
      clientId: 'This is a Client ID. Paste the Authorization key instead.',
      unavailable: 'The credential store is not available in this deployment.',
    }

    const ru = {
      summary: 'GigaChat через Cloud.ru Foundation Models или GigaChat API Сбера.',
      intro: 'Ключи сохраняются в хранилище ключей DSH и больше не показываются. Сохранённый ключ работает со следующего запроса, без перезапуска.',
      cloudruTitle: 'Cloud.ru Foundation Models',
      cloudruHint: 'Консоль Cloud.ru → Foundation Models → API-ключи → Пользовательские ключи → Создать ключ. Затем в выборе модели — «Cloud.ru Foundation Models».',
      gigachatTitle: 'GigaChat API (Сбер)',
      gigachatHint: 'developers.sber.ru → проект GigaChat API → Получить новый ключ → Authorization key (не Client ID). Затем в выборе модели — «GigaChat API».',
      stored: 'Ключ сохранён',
      storedFrom: 'Ключ сохранён ({source})',
      missing: 'Ключа нет',
      unknown: 'Проверяю…',
      placeholder: 'Вставьте ключ',
      save: 'Сохранить ключ',
      saving: 'Сохраняю…',
      replace: 'Заменить',
      clear: 'Удалить ключ',
      cancel: 'Отмена',
      saved: 'Сохранено.',
      cleared: 'Удалено.',
      readOnly: 'Ключ взят из источника только для чтения (например, переменной окружения), здесь его не изменить.',
      failed: 'Хранилище ключей не приняло ключ.',
      empty: 'Сначала вставьте ключ.',
      badChars: 'В ключе пробелы или символы, которые нельзя передать в HTTP-заголовке.',
      envLine: 'Вставьте только значение ключа, без ИМЯ=.',
      clientId: 'Это Client ID. Нужен Authorization key.',
      unavailable: 'В этой установке нет хранилища ключей.',
    }

    const zh = {
      ...en,
      summary: '通过 Cloud.ru Foundation Models 或 Sber GigaChat API 使用 GigaChat。',
    }

    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

    /**
     * Check a typed key; returns a copy key for the error, or undefined.
     * @param {string} raw - the typed value.
     * @param {boolean} strict - printable-ASCII only (API keys).
     */
    function validate(raw, strict) {
      const value = raw.trim()
      if (value.length === 0) return 'empty'
      if (ENV_LINE.test(value)) return 'envLine'
      if (!strict && UUID.test(value)) return 'clientId'
      if (strict && !PRINTABLE.test(value)) return 'badChars'
      return undefined
    }

    function format(text, values) {
      return String(text).replace(/\{(\w+)\}/g, (_, name) => (values[name] ?? ''))
    }

    /** Unwrap a Remote reply: `{ ok, value }` or a plain value. */
    function unwrap(reply) {
      if (reply !== null && typeof reply === 'object' && 'ok' in reply) {
        if (reply.ok !== true) throw new Error(String(reply.error?.message ?? reply.error ?? 'refused'))
        return reply.value
      }
      return reply
    }

    /**
     * State of both key fields, shared by every mounted copy of the page.
     * Plain observable store so React reads it with useSyncExternalStore.
     */
    class KeyStore {
      /** @param credentials the credentials API, or a getter resolving it lazily. */
      constructor(credentials) {
        this.source = credentials
        this.listeners = new Set()
        this.state = {}
        for (const key of KEYS) this.state[key.id] = { info: undefined, draft: '', editing: false, busy: false, notice: undefined, error: undefined }
        this.snapshot = { ...this.state }
        this.disposed = false
      }

      get credentials() {
        const api = typeof this.source === 'function' ? this.source() : this.source
        if (!api) throw new Error('credentials service is not available')
        return api
      }

      subscribe(listener) {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      }

      getSnapshot() {
        return this.snapshot
      }

      patch(id, change) {
        this.state[id] = { ...this.state[id], ...change }
        this.snapshot = { ...this.state }
        for (const listener of this.listeners) listener()
      }

      /** Re-read whether each key is stored. */
      async refresh() {
        try {
          const value = unwrap(await this.credentials.describe(KEYS.map(key => key.ref)))
          if (this.disposed) return
          for (const key of KEYS) {
            const info = value?.[key.ref]
            this.patch(key.id, { info: info && typeof info === 'object' ? info : { configured: false } })
          }
        } catch {
          if (this.disposed) return
          for (const key of KEYS) this.patch(key.id, { info: { unavailable: true } })
        }
      }

      edit(id, draft) {
        this.patch(id, { draft, error: undefined, notice: undefined })
      }

      startEdit(id) {
        this.patch(id, { editing: true, draft: '', error: undefined, notice: undefined })
      }

      cancel(id) {
        this.patch(id, { editing: false, draft: '', error: undefined })
      }

      async save(id) {
        const key = KEYS.find(entry => entry.id === id)
        const current = this.state[id]
        const problem = validate(current.draft, key.strict)
        if (problem !== undefined) {
          this.patch(id, { error: problem })
          return false
        }
        this.patch(id, { busy: true, error: undefined, notice: undefined })
        try {
          unwrap(await this.credentials.set(key.ref, current.draft.trim()))
          this.patch(id, { busy: false, editing: false, draft: '', notice: 'saved' })
          await this.refresh()
          return true
        } catch {
          this.patch(id, { busy: false, error: 'failed' })
          return false
        }
      }

      async clear(id) {
        const key = KEYS.find(entry => entry.id === id)
        this.patch(id, { busy: true, error: undefined, notice: undefined })
        try {
          unwrap(await this.credentials.unset(key.ref))
          this.patch(id, { busy: false, editing: false, draft: '', notice: 'cleared' })
          await this.refresh()
          return true
        } catch {
          this.patch(id, { busy: false, error: 'failed' })
          return false
        }
      }

      dispose() {
        this.disposed = true
        this.listeners.clear()
      }
    }

    const STYLE = {
      page: { display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '640px' },
      intro: { margin: 0, opacity: 0.8, fontSize: '13px' },
      section: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '12px 14px', border: '1px solid var(--border-color, rgba(127,127,127,.3))', borderRadius: '8px' },
      head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
      title: { margin: 0, fontSize: '14px', fontWeight: 600 },
      hint: { margin: 0, fontSize: '12px', opacity: 0.75 },
      row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
      input: { flex: '1 1 260px', minWidth: 0, padding: '6px 8px', fontFamily: 'monospace', fontSize: '13px' },
      ok: { color: 'var(--color-success, #2f9e44)', fontSize: '12px' },
      bad: { color: 'var(--color-danger, #e03131)', fontSize: '12px' },
      muted: { fontSize: '12px', opacity: 0.7 },
      masked: { fontFamily: 'monospace', fontSize: '12px', opacity: 0.8 },
    }

    function Status({ info, t }) {
      if (info === undefined) return h('span', { style: STYLE.muted }, t('unknown'))
      if (info.unavailable) return h('span', { style: STYLE.bad }, t('unavailable'))
      if (info.configured) {
        const text = typeof info.source === 'string' && info.source.length > 0 ? format(t('storedFrom'), { source: info.source }) : t('stored')
        return h('span', { style: STYLE.ok }, '● ' + text)
      }
      return h('span', { style: STYLE.bad }, '● ' + t('missing'))
    }

    function KeySection({ store, keyDef, state, t }) {
      const info = state.info
      const configured = info?.configured === true
      const writable = info?.writable !== false
      const showInput = !configured || state.editing
      const id = `dsh-gigachat-${keyDef.id}-key`
      const buttons = []
      if (showInput) {
        buttons.push(h('button', { key: 'save', type: 'button', disabled: state.busy || !writable, onClick: () => { void store.save(keyDef.id) } }, state.busy ? t('saving') : t('save')))
        if (configured) buttons.push(h('button', { key: 'cancel', type: 'button', disabled: state.busy, onClick: () => store.cancel(keyDef.id) }, t('cancel')))
      } else {
        buttons.push(h('button', { key: 'replace', type: 'button', disabled: state.busy || !writable, onClick: () => store.startEdit(keyDef.id) }, t('replace')))
        buttons.push(h('button', { key: 'clear', type: 'button', disabled: state.busy || !writable, onClick: () => { void store.clear(keyDef.id) } }, t('clear')))
      }
      return h('section', { style: STYLE.section, 'data-key': keyDef.ref }, [
        h('div', { key: 'head', style: STYLE.head }, [
          h('h3', { key: 'title', style: STYLE.title }, t(`${keyDef.id}Title`)),
          h(Status, { key: 'status', info, t }),
        ]),
        h('p', { key: 'hint', style: STYLE.hint }, [t(`${keyDef.id}Hint`), ' ', h('code', { key: 'ref' }, keyDef.ref)]),
        configured && !state.editing && typeof info.masked === 'string'
          ? h('div', { key: 'masked', style: STYLE.masked }, info.masked)
          : null,
        !writable && info !== undefined && !info.unavailable ? h('p', { key: 'ro', style: STYLE.muted }, t('readOnly')) : null,
        h('div', { key: 'row', style: STYLE.row }, [
          showInput ? h('input', {
            key: 'input',
            id,
            type: 'password',
            autoComplete: 'new-password',
            spellCheck: false,
            placeholder: t('placeholder'),
            'aria-label': t(`${keyDef.id}Title`),
            value: state.draft,
            disabled: state.busy || !writable,
            style: STYLE.input,
            onChange: event => store.edit(keyDef.id, event.target.value),
            onKeyDown: event => { if (event.key === 'Enter') void store.save(keyDef.id) },
          }) : null,
          ...buttons,
        ]),
        state.error ? h('p', { key: 'error', role: 'alert', style: STYLE.bad }, t(state.error)) : null,
        state.notice ? h('p', { key: 'notice', role: 'status', style: STYLE.ok }, t(state.notice)) : null,
      ])
    }

    function makePage(store) {
      return function GigaChatKeysPage(props) {
        const t = typeof props.t === 'function' ? props.t : (name => ru[name] ?? en[name] ?? name)
        const snapshot = React.useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot(), () => store.getSnapshot())
        React.useEffect(() => { void store.refresh() }, [])
        if (props.view === 'summary') return t('summary')
        return h('div', { style: STYLE.page }, [
          h('p', { key: 'intro', style: STYLE.intro }, t('intro')),
          ...KEYS.map(keyDef => h(KeySection, { key: keyDef.id, store, keyDef, state: snapshot[keyDef.id], t })),
        ])
      }
    }

    const inject = ['slots', 'locale', 'remote', 'remote.credentials']

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(COPY_NS, { en, ru, zh }), 'dsh-gigachat: copy')
      // Resolve the remote lazily: it is wired after apply() runs.
      const store = new KeyStore(() => {
        try { return ctx.remote && ctx.remote.credentials } catch { return undefined }
      })
      ctx.effect(() => () => store.dispose(), 'dsh-gigachat: key store')
      const Page = makePage(store)
      ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: PACKAGE,
        locale: COPY_NS,
      }, Page)), 'dsh-gigachat: settings page')
    }

    return { inject, apply, KeyStore, validate, makePage, KEYS }
  },
})
