/**
 * Microsoft Edge online speech synthesis (the voices behind Edge's Read Aloud) over the
 * read-aloud websocket protocol, with streamed MP3 decoded to 16-bit mono PCM.
 * Protocol and DRM token derivation follow the edge-tts project (LGPL-3.0).
 */
import { randomBytes } from 'node:crypto'
import WebSocket from 'ws'
import { MPEGDecoder } from 'mpg123-decoder'

export class SynthesisFailure extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.name = 'SynthesisFailure'
    this.code = code
  }
}

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
const CHROMIUM_FULL_VERSION = '143.0.3650.75'
const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split('.')[0]
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`
const WSS_URL = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}`
const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3'
export const SAMPLE_RATE = 24000
const MAX_TURN_BYTES = 4000
const USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`

let clockSkewSeconds = 0

const MASK = 0xffffffff
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]
const BLOCK_K = [...K.slice(0, 14), 0xc9dc06a7, ...K.slice(15)]
const SHA_INITIAL = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
const SHA_STATE = [0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2]
const SHA_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0,
  0xf9e70ab6, 0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
]
const CS64_COEFFICIENTS = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038], [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c], [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da], [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167],
]

const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0
const rol16 = (v) => (((v << 16) | (v >>> 16)) >>> 0)
const sigma0 = (v) => ((v >>> 7) ^ (v << 25) ^ (v >>> 18) ^ (v << 14) ^ (v >>> 3)) >>> 0
const sigma1 = (v) => ((v >>> 17) ^ (v << 15) ^ (v >>> 19) ^ (v << 13) ^ (v >>> 10)) >>> 0

function compress(state, words, constants, start) {
  let a = state[0], b = state[1], c = state[2], d = state[3], e = state[4], f = state[5], g = state[6], h = state[7]
  for (let i = start; i < 64; i++) {
    const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0
    const ch = (e & f) ^ (~e & g)
    const t1 = (h + s1 + ch + constants[i] + words[i]) >>> 0
    const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0
    const maj = (a & b) ^ (a & c) ^ (b & c)
    const t2 = (s0 + maj) >>> 0
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0
  }
  return [a, b, c, d, e, f, g, h]
}

function expand(words, first) {
  for (let i = first; i < 64; i++) {
    const x = words[i - 2], y = words[i - 15]
    words.push((sigma1(x) + words[i - 7] + sigma0(y) + words[i - 16]) >>> 0)
  }
}

function sha256Init(data) {
  const words = new Array(14).fill(0)
  words.push(((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0)
  words.push(((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0)
  for (let i = 16; i < 30; i++) {
    let value = SHA_SCHEDULE[i - 16]
    if (i - 2 >= 14) value += i === 16 ? (sigma1(words[i - 2]) ^ 0x000b92c0) : sigma1(words[i - 2])
    if (i - 7 >= 14) value += words[i - 7]
    if (i - 15 >= 14) value += i === 29 ? (sigma0(words[i - 15]) ^ 0x059c0b80) : sigma0(words[i - 15])
    words.push(value >>> 0)
  }
  words.push((sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + 0xc9dc06a7 - K[14]) >>> 0)
  expand(words, 31)
  return compress(SHA_STATE, words, BLOCK_K, 14).map((x, i) => (x + SHA_INITIAL[i]) >>> 0)
}

function sha256Digest(data) {
  let state = sha256Init(data.subarray(0, 7))
  const length = 57 + data.length
  const padLen = ((55 - length) % 64 + 64) % 64
  const tail = data.subarray(7)
  const padded = Buffer.alloc(tail.length + 1 + padLen + 8)
  tail.copy(padded, 0)
  padded[tail.length] = 0x80
  padded.writeBigUInt64BE(BigInt(length) * 8n, tail.length + 1 + padLen)
  const words = new Array(64)
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) words[i] = padded.readUInt32BE(off + i * 4)
    words.length = 16
    expand(words, 16)
    state = compress(state, words, K, 0).map((v, i) => (v + state[i]) >>> 0)
  }
  return Buffer.from(state.flatMap((v) => [v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255]))
}

function cs64Digest(data, digest) {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0
  const factors = [Math.imul(keyA, 0x82893933) >>> 0, Math.imul(keyB, 0x82893933) >>> 0]
  const terms = CS64_COEFFICIENTS.map(([c], i) => Math.imul(c, factors[i % 2]) >>> 0)
  const offsets = CS64_COEFFICIENTS.map(([, o]) => o >>> 0)
  const raw = Buffer.concat([Buffer.from([0]), data])
  const padded = Buffer.alloc(Math.ceil(raw.length / 4) * 4)
  raw.copy(padded)
  const words = []
  for (let off = 0; off < padded.length; off += 4) words.push(padded.readUInt32LE(off))
  if (words.length % 2) words.push(0)
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    let term = Math.imul(word, i % 2 === 0 ? keyA : keyB) >>> 0
    let offset = Math.imul(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0
    if (i === 0) {
      term = (term + Math.imul(0xf2f90b1a, factors[0])) >>> 0
      offset = (offset + 0x0b1a0000) >>> 0
    }
    terms.push(term)
    offsets.push(offset)
  }
  let swapAcc = 0, swapLast = 0, state = 0, acc = 0
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1]
    let t = rol16((offsets[i] + x) >>> 0)
    let q = Math.imul(t, 0x76f50f34) >>> 0
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0
    t = rol16((offsets[i + 1] + y) >>> 0)
    q = Math.imul(t, 0x1881ce3c) >>> 0
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0
    swapAcc = (swapAcc + swapLast) >>> 0
    state = (Math.imul(state, keyA) + x) >>> 0
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0
    acc = (acc + state) >>> 0
    t = (Math.imul(state, keyB) + y) >>> 0
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0
    acc = (acc + state) >>> 0
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0]
}

export function secMsGec(nowSeconds = Date.now() / 1000 + clockSkewSeconds) {
  let ticks = nowSeconds + 11644473600
  ticks -= ticks % 300
  ticks *= 1e9 / 100
  const data = Buffer.from(`${ticks.toFixed(0)}${TRUSTED_CLIENT_TOKEN}`, 'ascii')
  const digest = sha256Digest(data)
  const [w0, w1] = cs64Digest(data, digest)
  const cs = Buffer.alloc(8)
  cs.writeUInt32LE(w0, 0)
  cs.writeUInt32LE(w1, 4)
  return `${cs.toString('hex').toUpperCase()}-${digest.toString('hex').toUpperCase()}`
}

function rfc1123Now() {
  const d = new Date()
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const p = (n) => String(n).padStart(2, '0')
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${p(d.getUTCDate())} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`
}

function cleanText(text) {
  let out = ''
  for (const ch of text) {
    const code = ch.codePointAt(0)
    out += (code <= 8 || (code >= 11 && code <= 12) || (code >= 14 && code <= 31)) ? ' ' : ch
  }
  return out
}

function escapeXml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Split into escaped-text pieces whose UTF-8 encoding stays within one websocket turn. */
export function splitTurns(text, maxBytes = MAX_TURN_BYTES) {
  const pieces = []
  let chunk = ''
  let chunkBytes = 0
  const flush = (value) => {
    const trimmed = value.trim()
    if (trimmed) pieces.push(trimmed)
  }
  for (const ch of text) {
    const escaped = escapeXml(ch)
    const size = Buffer.byteLength(escaped, 'utf8')
    if (chunkBytes + size > maxBytes && chunk.length > 0) {
      const cut = Math.max(chunk.lastIndexOf('\n'), chunk.lastIndexOf(' '))
      if (cut > 0) {
        flush(chunk.slice(0, cut))
        chunk = chunk.slice(cut + 1)
        chunkBytes = Buffer.byteLength(chunk, 'utf8')
      }
      if (chunkBytes + size > maxBytes) {
        flush(chunk)
        chunk = ''
        chunkBytes = 0
      }
    }
    chunk += escaped
    chunkBytes += size
  }
  flush(chunk)
  return pieces
}

/**
 * Extract the MP3 bytes from one binary Edge frame.
 * Layout: two-byte big-endian header length (including these two bytes), header
 * text, CRLF, then audio. Returns undefined for frames without audio.
 * @param buf - raw websocket binary message.
 */
export function audioPayload(buf) {
  if (buf.length < 4) return undefined
  const headerLength = buf.readUInt16BE(0)
  if (buf.length < headerLength + 2) return undefined
  const header = buf.subarray(2, headerLength).toString('utf8')
  if (!/(^|\r\n)Path:audio(\r\n|$)/.test(header)) return undefined
  const payload = buf.subarray(headerLength + 2)
  return payload.length > 0 ? payload : undefined
}

class PcmChannel {
  constructor() {
    this.items = []
    this.waiters = []
    this.ended = false
    this.failure = null
  }

  push(value) {
    if (this.ended || this.failure) return
    const waiter = this.waiters.shift()
    if (waiter) waiter.resolve({ value, done: false })
    else this.items.push(value)
  }

  end() {
    if (this.ended) return
    this.ended = true
    while (this.waiters.length) this.waiters.shift().resolve({ done: true, value: undefined })
  }

  fail(error) {
    if (this.ended || this.failure) return
    this.failure = error
    while (this.waiters.length) this.waiters.shift().reject(error)
  }

  next() {
    if (this.items.length) return Promise.resolve({ value: this.items.shift(), done: false })
    if (this.failure) return Promise.reject(this.failure)
    if (this.ended) return Promise.resolve({ done: true, value: undefined })
    return new Promise((resolve, reject) => { this.waiters.push({ resolve, reject }) })
  }
}

function toPcm16(samples) {
  const out = Buffer.allocUnsafe(samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    let s = samples[i]
    if (s > 1) s = 1
    else if (s < -1) s = -1
    out.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), i * 2)
  }
  return out
}

export function toSynthesisFailure(error) {
  if (error instanceof SynthesisFailure) return error
  return new SynthesisFailure('service-unavailable', `Edge speech synthesis failed: ${error?.message ?? error}`, { cause: error })
}

function abortReason(signal) {
  return signal.reason ?? new DOMException('The operation was aborted', 'AbortError')
}

function classifyUpgradeFailure(failure, error) {
  if (!failure) {
    return new SynthesisFailure('service-unavailable', `Edge speech service connection failed: ${error?.message ?? error}`)
  }
  const { status, body } = failure
  const detail = body ? `: ${body.slice(0, 160)}` : ''
  if (status === 429) return new SynthesisFailure('rate-limited', 'Edge speech service is rate limiting requests (HTTP 429)')
  if (status === 400 || status === 413) return new SynthesisFailure('text-rejected', `Edge speech service rejected the text (HTTP ${status})${detail}`)
  if (status >= 500) return new SynthesisFailure('service-error', `Edge speech service failed (HTTP ${status})`)
  if (status === 403) return new SynthesisFailure('service-unavailable', 'Edge speech service rejected the request (HTTP 403). The DRM token may be out of date')
  return new SynthesisFailure('service-unavailable', `Edge speech service refused the request (HTTP ${status})${detail}`)
}

function wsUrl() {
  const id = randomBytes(16).toString('hex')
  return `${WSS_URL}&ConnectionId=${id}&Sec-MS-GEC=${encodeURIComponent(secMsGec())}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`
}

function wsHeaders() {
  return {
    Pragma: 'no-cache',
    'Cache-Control': 'no-cache',
    Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
    'User-Agent': USER_AGENT,
    'Accept-Encoding': 'gzip, deflate, br, zstd',
    'Accept-Language': 'en-US,en;q=0.9',
    Cookie: `muid=${randomBytes(16).toString('hex').toUpperCase()};`,
  }
}

async function* speakTurn(escapedText, voice, options, signal, retryOnForbidden = true) {
  const decoder = new MPEGDecoder()
  await decoder.ready
  const channel = new PcmChannel()
  let ws
  let upgradeFailure = null
  let turnEnded = false
  let opened = false

  const closeSocket = () => {
    if (!ws) return
    try { ws.terminate() } catch { /* socket already closed */ }
  }
  const onAbort = () => {
    channel.fail(abortReason(signal))
    closeSocket()
  }
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()

  const pushDecoded = (result) => {
    if (result && result.samplesDecoded > 0 && result.channelData[0]?.length) {
      channel.push(toPcm16(result.channelData[0]))
    }
  }

  try {
    try {
      await new Promise((resolve, reject) => {
        ws = new WebSocket(wsUrl(), {
          headers: wsHeaders(),
          perMessageDeflate: false,
          handshakeTimeout: options.idleTimeoutMs,
        })
        ws.once('open', resolve)
        ws.once('error', reject)
        ws.once('unexpected-response', (req, res) => {
          const chunks = []
          res.on('data', (chunk) => { chunks.push(chunk) })
          res.on('end', () => {
            upgradeFailure = {
              status: res.statusCode,
              date: res.headers.date,
              body: Buffer.concat(chunks).toString('utf8').replace(/\s+/g, ' ').trim(),
            }
            reject(new Error(`HTTP ${res.statusCode}`))
          })
        })
        ws.on('message', (data, isBinary) => {
          if (turnEnded) return
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
          try {
            if (!isBinary) {
              const path = /Path:([^\r\n]+)/.exec(buf.toString('utf8'))?.[1]
              if (path === 'turn.end') {
                turnEnded = true
                pushDecoded(decoder.decode(new Uint8Array(0)))
                channel.end()
              }
              return
            }
            const payload = audioPayload(buf)
            if (payload === undefined) return
            pushDecoded(decoder.decode(new Uint8Array(payload)))
          } catch (error) {
            channel.fail(new SynthesisFailure('service-error', `Edge speech audio could not be decoded: ${error?.message ?? error}`))
            closeSocket()
          }
        })
        ws.on('close', (code) => {
          if (!turnEnded && !signal.aborted) {
            channel.fail(new SynthesisFailure('service-unavailable', `Edge speech service closed the connection (${code}) before the audio was complete`))
          }
        })
        ws.on('error', (error) => {
          if (!turnEnded && !signal.aborted) {
            channel.fail(new SynthesisFailure('service-unavailable', `Edge speech service connection failed: ${error?.message ?? error}`))
          }
        })
      })
      opened = true
    } catch (error) {
      if (upgradeFailure?.status === 403 && retryOnForbidden && !signal.aborted) {
        const serverSeconds = Date.parse(upgradeFailure.date ?? '') / 1000
        if (Number.isFinite(serverSeconds)) {
          clockSkewSeconds = serverSeconds - Date.now() / 1000
          yield* speakTurn(escapedText, voice, options, signal, false)
          return
        }
      }
      signal.throwIfAborted()
      throw classifyUpgradeFailure(upgradeFailure, error)
    }

    if (!opened || signal.aborted) {
      signal.throwIfAborted()
      return
    }

    const timestamp = rfc1123Now()
    ws.send(
      `X-Timestamp:${timestamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
      JSON.stringify({
        context: {
          synthesis: {
            audio: {
              metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'true' },
              outputFormat: OUTPUT_FORMAT,
            },
          },
        },
      }) + '\r\n',
    )
    const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
      `<voice name='${voice}'><prosody pitch='${options.pitch}' rate='${options.rate}' volume='${options.volume}'>` +
      `${escapedText}</prosody></voice></speak>`
    ws.send(
      `X-RequestId:${randomBytes(16).toString('hex')}\r\nContent-Type:application/ssml+xml\r\n` +
      `X-Timestamp:${timestamp}Z\r\nPath:ssml\r\n\r\n${ssml}`,
    )

    for (;;) {
      const next = await pullWithTimeout(channel, options.idleTimeoutMs, closeSocket)
      if (next.done) break
      yield next.value
    }
  } catch (error) {
    if (signal.aborted) throw abortReason(signal)
    throw toSynthesisFailure(error)
  } finally {
    signal.removeEventListener('abort', onAbort)
    closeSocket()
    try { decoder.free() } catch { /* decoder not ready or already freed */ }
  }
}

async function pullWithTimeout(channel, ms, onTimeout) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      onTimeout()
      reject(new SynthesisFailure('timeout', `Edge speech service sent no audio within ${ms} ms`))
    }, ms)
    timer.unref?.()
  })
  try {
    return await Promise.race([channel.next(), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Speak one text in one Edge voice as streamed 16-bit mono PCM chunks.
 * @param input - caller text and one of the registered voices.
 * @param options - prosody and idle timeout settings.
 * @param signal - caller cancellation; ends the socket.
 */
export async function* synthesizeEdge(input, options, signal) {
  signal.throwIfAborted()
  const text = cleanText(input.text)
  if (text.trim().length === 0) throw new SynthesisFailure('text-rejected', 'There is no text to speak')
  const turns = splitTurns(text)
  if (turns.length === 0) throw new SynthesisFailure('text-rejected', 'There is no text to speak')
  for (const turn of turns) {
    signal.throwIfAborted()
    yield* speakTurn(turn, input.voice, options, signal)
  }
}
