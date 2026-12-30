import test from 'node:test'
import assert from 'node:assert/strict'
import { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech'
import { audioPayload, secMsGec, splitTurns, SynthesisFailure, toSynthesisFailure } from '../edge.js'
import { apply, resolveOptions } from '../index.js'

function frame(header, audio) {
  const headerBytes = Buffer.from(header, 'utf8')
  const length = headerBytes.length + 2
  return Buffer.concat([Buffer.from([length >> 8, length & 0xff]), headerBytes, Buffer.from('\r\n'), audio])
}

test('audio payload keeps every MP3 byte, including the frame sync', () => {
  const audio = Buffer.from([0xff, 0xf3, 0x64, 0xc4, 0x00, 0x00, 0x00, 0x03, 0x48])
  const payload = audioPayload(frame('X-RequestId:abc\r\nContent-Type:audio/mpeg\r\nPath:audio', audio))
  assert.deepEqual(payload, audio)
})

test('non-audio and truncated frames are ignored', () => {
  assert.equal(audioPayload(frame('Path:audio.metadata', Buffer.from('{}'))), undefined)
  assert.equal(audioPayload(Buffer.from([0x00, 0x01])), undefined)
  assert.equal(audioPayload(Buffer.from([0x00, 0x20, 0x41])), undefined)
  assert.equal(audioPayload(frame('Path:audio', Buffer.alloc(0))), undefined)
})

test('regional Edge voices survive config validation', () => {
  const voices = ['zh-CN-liaoning-XiaobeiNeural', 'zh-CN-shaanxi-XiaoniNeural', 'en-US-AriaNeural']
  assert.deepEqual(resolveOptions({ voices }).voices, voices)
})

test('DRM token matches edge-tts 7.4.2 for a fixed timestamp', () => {
  assert.equal(
    secMsGec(1_790_000_000),
    'D4216A7D3DE0C94F-91D741832FD084A110FDAD52BE2FFA569C6EA5F7D06A9429380A398738F4559A',
  )
})

test('existing SynthesisFailure codes are preserved, other errors are wrapped', () => {
  const timeout = new SynthesisFailure('timeout', 'no audio')
  assert.equal(toSynthesisFailure(timeout), timeout)
  const wrapped = toSynthesisFailure(new Error('boom'))
  assert.ok(wrapped instanceof SynthesisFailure)
  assert.equal(wrapped.code, 'service-unavailable')
  assert.equal(wrapped.cause.message, 'boom')
})

test('provider boundary rejects with SpeechSynthesisError and keeps the code', async () => {
  let provider
  apply({
    effect: (fn) => fn(),
    textToSpeech: { register: (registered) => { provider = registered } },
  })
  const stream = provider.synthesize({ text: '   ', voice: 'en-US-AriaNeural' }, new AbortController().signal)
  await assert.rejects(
    async () => { for await (const chunk of stream) void chunk },
    (error) => error instanceof SpeechSynthesisError
      && error.name === 'SpeechSynthesisError'
      && error.code === 'text-rejected',
  )
})

test('provider boundary keeps abort errors as abort errors', async () => {
  let provider
  apply({
    effect: (fn) => fn(),
    textToSpeech: { register: (registered) => { provider = registered } },
  })
  const controller = new AbortController()
  controller.abort()
  const stream = provider.synthesize({ text: 'hello', voice: 'en-US-AriaNeural' }, controller.signal)
  await assert.rejects(
    async () => { for await (const chunk of stream) void chunk },
    (error) => !(error instanceof SpeechSynthesisError) && error.name === 'AbortError',
  )
})

test('long text splits into turns within the byte limit', () => {
  const text = Array.from({ length: 900 }, (_, i) => `word${i}`).join(' ')
  const turns = splitTurns(text)
  assert.ok(turns.length > 1)
  for (const turn of turns) assert.ok(Buffer.byteLength(turn, 'utf8') <= 4000)
  assert.equal(turns.join(' '), text)
})

test('whitespace cut keeps escaped turn within the byte limit', () => {
  const text = 'a ' + 'x'.repeat(3997) + '&'
  const turns = splitTurns(text)
  for (const turn of turns) assert.ok(Buffer.byteLength(turn, 'utf8') <= 4000)
})

test('config falls back for invalid prosody and voice ids', () => {
  const options = resolveOptions({ rate: '+10%', pitch: 'nope', volume: '20%', voices: ['en-US-AriaNeural', 'bad id'] })
  assert.equal(options.rate, '+10%')
  assert.equal(options.pitch, '+0Hz')
  assert.equal(options.volume, '+20%')
  assert.deepEqual(options.voices, ['en-US-AriaNeural'])
})

test('prosody fields validate their units', () => {
  const options = resolveOptions({ rate: '+10Hz', pitch: '+20%', volume: '-5Hz' })
  assert.equal(options.rate, '+0%')
  assert.equal(options.pitch, '+20%')
  assert.equal(options.volume, '+0%')
  assert.equal(resolveOptions({ pitch: '-50%' }).pitch, '-50%')
  assert.equal(resolveOptions({ pitch: '+10Hz' }).pitch, '+10Hz')
})
