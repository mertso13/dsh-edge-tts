/**
 * Microsoft Edge neural voices as a `textToSpeech` provider for DSH read aloud.
 * The provider needs no API key; it sends the spoken text to Microsoft's Edge read-aloud
 * service and decodes the returned MP3 to 24 kHz 16-bit mono PCM.
 */
import z from '@deepseek-ai/schemastery'
import { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech'
import { synthesizeEdge, SAMPLE_RATE, SynthesisFailure } from './edge.js'

export const name = 'text-to-speech-edge'
export const inject = ['textToSpeech']

/** Provider registration id; the bundle patch selects it as `textToSpeech.defaultProvider`. */
export const PROVIDER_ID = 'edge-tts'
const VOICE_ID = /^[A-Za-z]{2,3}-[A-Za-z]{2,4}(?:-[A-Za-z0-9]+)*-[A-Za-z0-9]+Neural$/

const DEFAULT_VOICES = [
  'en-US-AriaNeural',
  'en-US-GuyNeural',
  'en-GB-HollieNeural',
  'en-GB-OliverNeural',
  'zh-CN-XiaoxiaoNeural',
  'zh-CN-YunxiNeural',
  'tr-TR-EmelNeural',
  'tr-TR-AhmetNeural',
  'ar-SA-ZariyahNeural',
  'ar-SA-HamedNeural',
  'de-DE-TanjaNeural',
  'de-DE-ChristophNeural',
  'es-ES-ElviraNeural',
  'es-ES-AlvaroNeural',
  'fr-FR-YvetteNeural',
  'fr-FR-YvesNeural',
  'hi-IN-SwaraNeural',
  'hi-IN-MadhurNeural',
  'id-ID-GadisNeural',
  'id-ID-ArdiNeural',
  'it-IT-IsabellaNeural',
  'it-IT-DiegoNeural',
  'ja-JP-NanamiNeural',
  'ja-JP-KeitaNeural',
  'ko-KR-SunHiNeural',
  'ko-KR-InJoonNeural',
  'pt-BR-FranciscaNeural',
  'pt-BR-AntonioNeural',
  'ru-RU-SvetlanaNeural',
  'ru-RU-DmitryNeural',
]
const MAX_CHARACTERS = 5000
const DEFAULT_IDLE_TIMEOUT_MS = 30_000
const PROSODY_RATE = /^[+-]?\d+(?:\.\d+)?%$/
const PROSODY_PITCH = /^[+-]?\d+(?:\.\d+)?(?:%|Hz)$/

/** Live settings edited from the bundle's Settings page; every field is volatile. */
export const Config = z.object({
  voices: z.array(z.string()).default([...DEFAULT_VOICES]).volatile(),
  rate: z.string().default('+0%').volatile(),
  pitch: z.string().default('+0Hz').volatile(),
  volume: z.string().default('+0%').volatile(),
  idleTimeoutMs: z.number().default(DEFAULT_IDLE_TIMEOUT_MS).volatile(),
})

function live(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

function prosody(value, fallback, unit) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.replace(/\s+/g, '')
  if (!unit.test(trimmed)) return fallback
  return /^[+-]/.test(trimmed) ? trimmed : `+${trimmed}`
}

/** Validated provider options from the row's config; invalid entries fall back to defaults. */
export function resolveOptions(config = {}) {
  const rawVoices = live(config.voices)
  const voices = Array.isArray(rawVoices)
    ? [...new Set(rawVoices.filter((v) => typeof v === 'string').map((v) => v.trim()).filter((v) => VOICE_ID.test(v)))]
    : []
  const rawIdle = live(config.idleTimeoutMs)
  const idleTimeoutMs = typeof rawIdle === 'number' && Number.isFinite(rawIdle) && rawIdle >= 1000
    ? Math.round(rawIdle)
    : DEFAULT_IDLE_TIMEOUT_MS
  return {
    voices: voices.length > 0 ? voices : [...DEFAULT_VOICES],
    rate: prosody(live(config.rate), '+0%', PROSODY_RATE),
    pitch: prosody(live(config.pitch), '+0Hz', PROSODY_PITCH),
    volume: prosody(live(config.volume), '+0%', PROSODY_RATE),
    idleTimeoutMs,
  }
}

/**
 * Register the Edge synthesizer with the shared speech synthesis registry.
 * Volatile fields are read on every call, so edits apply to the next spoken segment.
 * @param ctx - Host context with the `textToSpeech` registry.
 * @param config - validated row configuration.
 */
export function apply(ctx, config = {}) {
  ctx.effect(() => ctx.textToSpeech.register({
    info: {
      id: PROVIDER_ID,
      name: 'Microsoft Edge',
      location: 'cloud',
      audio: { encoding: 'pcm-s16le', sampleRate: SAMPLE_RATE },
      maxCharacters: MAX_CHARACTERS,
      get voices() { return resolveOptions(config).voices },
    },
    synthesize: async function* (input, signal) {
      try {
        yield* synthesizeEdge(input, resolveOptions(config), signal)
      } catch (error) {
        if (!(error instanceof SynthesisFailure)) throw error
        throw new SpeechSynthesisError(
          error.code,
          error.message,
          error.cause === undefined ? undefined : { cause: error.cause },
        )
      }
    },
  }), 'text-to-speech-edge: provider')
}
