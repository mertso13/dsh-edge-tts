window.__ModuleLoader__.load({
  id: 'dsh-edge-tts',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'edge-tts-settings'
    const BUNDLE = 'dsh-edge-tts'
    const TTS_ROW = 'text-to-speech-edge'

    const en = {
      hint: 'Changes apply to the next spoken segment. Rate and volume use percentages such as +10% or -20%; pitch uses percentages or Hz, such as +20%, -50%, +0Hz, or -10Hz. The voice is shared with the official read-aloud settings.',
      voice: 'Voice',
      rate: 'Rate',
      pitch: 'Pitch',
      volume: 'Volume',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      failed: 'Could not save. Check the value and try again.',
      invalid: 'Use +10% / -10% for rate and volume, and +20% / -50% or +0Hz / -10Hz for pitch.',
      voiceFailed: 'The voice was not saved. Try again in a moment.',
      unavailable: 'Edge speech settings are not available right now.',
      loading: 'Loading speech settings…',
    }
    const CSS = [
      '.edge-tts-settings { display: grid; gap: 12px; font-size: 13px; max-width: 720px; }',
      '.edge-tts-settings p { margin: 0; }',
      '.edge-tts-hint { color: var(--dsw-alias-label-tertiary); font-size: 12px; }',
      '.edge-tts-row { display: grid; grid-template-columns: 100px minmax(140px, 280px) auto; align-items: center; justify-content: start; gap: 4px 12px; }',
      '.edge-tts-settings label { color: var(--dsw-alias-label-secondary); }',
      '.edge-tts-settings select, .edge-tts-settings input { min-width: 0; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 6px; padding: 6px 10px; background: transparent; color: inherit; font: inherit; }',
      '.edge-tts-settings select option { background-color: var(--dsw-alias-bg-overlay, #2b2f36); color: var(--dsw-alias-label-primary, #e6e6e6); }',
      '.edge-tts-settings select:disabled, .edge-tts-settings input:disabled { opacity: 0.5; cursor: default; }',
      '.edge-tts-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding-left: 112px; }',
      '.edge-tts-button { border: 0.5px solid var(--dsw-alias-border-l1); border-radius: 6px; padding: 5px 12px; background: transparent; color: inherit; font: inherit; cursor: pointer; }',
      '.edge-tts-button:hover:not(:disabled) { background: rgba(127, 127, 127, 0.14); }',
      '.edge-tts-button:disabled { opacity: 0.5; cursor: default; }',
      '.edge-tts-note { color: var(--dsw-alias-label-tertiary); font-size: 12px; }',
      '.edge-tts-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; overflow-wrap: anywhere; }',
      '.edge-tts-row .edge-tts-error, .edge-tts-row .edge-tts-note { grid-column: 2 / -1; }',
      '@media (max-width: 640px) { .edge-tts-row { grid-template-columns: 1fr; } .edge-tts-actions { padding-left: 0; } .edge-tts-row .edge-tts-error, .edge-tts-row .edge-tts-note { grid-column: 1; } }',
    ].join('\n')

    const RATE = /^[+-]?\d+(?:\.\d+)?%$/
    const PITCH = /^[+-]?\d+(?:\.\d+)?(?:%|Hz)$/

    function observeStatus(ctx) {
      let value = { state: 'unavailable' }
      const listeners = new Set()
      const set = (next) => {
        value = next
        for (const listener of [...listeners]) listener()
      }
      const down = () => set({ state: 'unavailable' })
      const stream = ctx.remote.$stream({
        name: 'Read-aloud status',
        open: (signal) => ctx.remote.readAloud.follow(signal),
        ended: () => Object.assign(new Error('Read-aloud status stream ended'), { code: 'gateway/carrier-lost' }),
        carrierFailed: down,
      })
      const following = (async () => {
        for await (const item of stream) {
          set(item.value)
          item.accept()
        }
      })().catch(down)
      return {
        getSnapshot: () => value,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        dispose: async () => {
          await stream.dispose()
          await following
        },
      }
    }

    function EdgeTtsSettings(props) {
      const t = props.t
      const status = React.useSyncExternalStore(props.status.subscribe, props.status.getSnapshot)
      const config = React.useSyncExternalStore(props.config.subscribe, props.config.getSnapshot)
      const value = config.value ?? {}
      const synthesis = status.state === 'ready' ? status.synthesis : undefined

      const [draft, setDraft] = React.useState(null)
      const [savingFields, setSavingFields] = React.useState(false)
      const [fieldMessage, setFieldMessage] = React.useState(null)
      const [savingVoice, setSavingVoice] = React.useState(false)
      const [voiceFailed, setVoiceFailed] = React.useState(false)

      const rate = draft?.rate ?? value.rate ?? '+0%'
      const pitch = draft?.pitch ?? value.pitch ?? '+0Hz'
      const volume = draft?.volume ?? value.volume ?? '+0%'
      const invalid = (draft !== null)
        && (!RATE.test(rate.trim()) || !PITCH.test(pitch.trim()) || !RATE.test(volume.trim()))

      const edit = (field) => (event) => {
        const next = event.target.value
        setFieldMessage(null)
        setDraft((previous) => ({
          rate: previous?.rate ?? value.rate ?? '+0%',
          pitch: previous?.pitch ?? value.pitch ?? '+0Hz',
          volume: previous?.volume ?? value.volume ?? '+0%',
          [field]: next,
        }))
      }

      const save = async () => {
        if (draft === null || invalid) return
        const ops = []
        for (const key of ['rate', 'pitch', 'volume']) {
          const next = draft[key].trim()
          if (next !== (value[key] ?? '')) ops.push({ op: 'set', path: [key], value: next })
        }
        if (ops.length === 0) { setDraft(null); return }
        setSavingFields(true)
        setFieldMessage(null)
        try {
          const ok = await props.config.mutate(ops)
          if (ok) { setDraft(null); setFieldMessage('saved') } else setFieldMessage('failed')
        } catch {
          setFieldMessage('failed')
        }
        setSavingFields(false)
      }

      const chooseVoice = async (event) => {
        const voice = event.target.value
        setSavingVoice(true)
        setVoiceFailed(false)
        let ok = false
        try { ok = await props.configureVoice(voice) } catch { ok = false }
        if (!ok) setVoiceFailed(true)
        setSavingVoice(false)
      }

      const style = h('style', null, CSS)
      if (config.status === 'unavailable') {
        return h('div', { className: 'edge-tts-settings' }, style, h('p', null, t('unavailable')))
      }

      const field = (key, current) => h('div', { className: 'edge-tts-row' },
        h('label', { htmlFor: `edge-tts-${key}` }, t(key)),
        h('input', {
          id: `edge-tts-${key}`, type: 'text', spellCheck: false, autoComplete: 'off',
          value: current, disabled: savingFields, onChange: edit(key),
        }))

      return h('div', { className: 'edge-tts-settings' },
        style,
        h('p', { className: 'edge-tts-hint' }, t('hint')),
        synthesis !== undefined && h('div', { className: 'edge-tts-row' },
          h('label', { htmlFor: 'edge-tts-voice' }, t('voice')),
          h('select', {
            id: 'edge-tts-voice', value: synthesis.voice, disabled: savingVoice, onChange: chooseVoice,
          }, synthesis.voices.map((voice) => h('option', { key: voice, value: voice }, voice))),
          savingVoice && h('span', { className: 'edge-tts-note' }, t('saving')),
          voiceFailed && h('span', { className: 'edge-tts-error', role: 'alert' }, t('voiceFailed'))),
        field('rate', rate),
        field('pitch', pitch),
        field('volume', volume),
        h('div', { className: 'edge-tts-actions' },
          h('button', {
            type: 'button', className: 'edge-tts-button',
            disabled: savingFields || draft === null || invalid,
            onClick: () => { void save() },
          }, savingFields ? t('saving') : t('save')),
          fieldMessage === 'saved' && h('span', { className: 'edge-tts-note', role: 'status' }, t('saved')),
          fieldMessage === 'failed' && h('span', { className: 'edge-tts-error', role: 'alert' }, t('failed')),
          invalid && h('span', { className: 'edge-tts-error', role: 'alert' }, t('invalid'))),
        config.status === 'loading' && h('span', { className: 'edge-tts-note' }, t('loading')))
    }

    return {
      inject: ['remote', 'remote:readAloud', 'slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en }), 'edge-tts: dictionaries')
        const status = observeStatus(ctx)
        ctx.effect(() => () => status.dispose(), 'edge-tts: status stream')
        const form = ctx.configForms.get(TTS_ROW)
        const injected = {
          status: { getSnapshot: status.getSnapshot, subscribe: status.subscribe },
          config: {
            getSnapshot: () => form.getSnapshot(),
            subscribe: (listener) => form.subscribe(listener),
            mutate: (ops) => form.mutate(ops),
          },
          configureVoice: async (voice) => {
            const result = await ctx.remote.readAloud.configure({ voice })
            return result.ok
          },
        }
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config', key: BUNDLE, locale: NS, inject: () => injected,
        }, EdgeTtsSettings))
      },
    }
  },
})
