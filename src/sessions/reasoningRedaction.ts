import { redactLogText } from '../core/bus'
import { scrubWith } from '../mcp/connections'
import { MAX_REASONING_BLOCK_CHARS } from './contracts'

const TRAILING_BEARER = /(?:^|[\s"'({[,;:])(bearer(?:\s+\S*)?)$/i
const TRAILING_API_TOKEN = /(?:^|[\s"'({[,;:])((?:sk|sess)-[A-Za-z0-9_-]*)$/i
const TRAILING_URL = /(?:^|[\s"'({[,;:])(https?:\/\/[^\s"'<>]*)$/i
const TRAILING_ASSIGNMENT = /(?:^|[\s({[,;])(["']?(?:authorization|proxy-authorization|cookie|set-cookie|x-[\w-]{0,64}|[\w-]{0,64}(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|approval[_-]?token|token|secret|password|passwd|key))["']?\s*(?:[:=]\s*["']?[^"'\s,;]*)?)$/i
const TRAILING_WORD = /(?:^|[\s({[,;:])(["']?[A-Za-z0-9_-]+)$/

const TRIGGER_PREFIXES = [
  'bearer',
  'sk-',
  'sess-',
  'http://',
  'https://',
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-',
  'api_key',
  'apikey',
  'api-key',
  'access_token',
  'accesstoken',
  'access-token',
  'refresh_token',
  'refreshtoken',
  'refresh-token',
  'id_token',
  'idtoken',
  'id-token',
  'client_secret',
  'clientsecret',
  'client-secret',
  'approvaltoken',
  'approval_token',
  'token',
  'secret',
  'password',
  'passwd'
]

/** Redacts known secrets, credential patterns, and sensitive JSON fields from reasoning text. */
export function redactReasoningText(text: string, secrets: readonly string[] = []): string {
  if (!text) return ''
  const scrubbed = String(scrubWith(text, secrets))
  return redactLogText(scrubbed)
}

/**
 * Longest prefix of `raw` whose redaction cannot be changed by characters arriving in later chunks.
 * Trailing partial secrets, credential assignments, Bearer tokens, API keys, and URLs are held back
 * until a delimiter or block completion settles them.
 */
export function safeStreamingPrefixLength(raw: string, secrets: readonly string[] = []): number {
  let safeLen = raw.length
  if (safeLen === 0) return 0

  for (const secret of secrets) {
    if (!secret) continue
    const maxOverlap = Math.min(raw.length, secret.length - 1)
    for (let overlap = maxOverlap; overlap >= 1; overlap--) {
      if (raw.endsWith(secret.slice(0, overlap))) {
        safeLen = Math.min(safeLen, raw.length - overlap)
        break
      }
    }
  }

  for (const pattern of [TRAILING_BEARER, TRAILING_API_TOKEN, TRAILING_URL, TRAILING_ASSIGNMENT]) {
    const match = pattern.exec(raw)
    if (match && match[1]) {
      safeLen = Math.min(safeLen, raw.length - match[1].length)
    }
  }

  const wordMatch = TRAILING_WORD.exec(raw)
  if (wordMatch && wordMatch[1]) {
    const token = wordMatch[1]
    const bare = token.replace(/^["']/, '').toLowerCase()
    if (bare && TRIGGER_PREFIXES.some((trigger) => trigger.startsWith(bare))) {
      safeLen = Math.min(safeLen, raw.length - token.length)
    }
  }

  return safeLen
}

export class StreamingReasoningRedactor {
  private raw = ''
  private emitted = ''
  private _truncated = false
  private _completed = false

  constructor(private readonly getSecrets: () => readonly string[] = () => []) {}

  get rawText(): string {
    return this.raw
  }

  get truncated(): boolean {
    return this._truncated
  }

  get completed(): boolean {
    return this._completed
  }

  get hasContent(): boolean {
    return this.raw.length > 0 || this._truncated
  }

  /** Appends up to `budget` raw characters and returns the newly safe-to-emit redacted delta. */
  push(delta: string, budget: number): { delta: string; consumed: number; truncated: boolean } {
    if (this._completed || !delta) return { delta: '', consumed: 0, truncated: this._truncated }
    const allowed = Math.max(0, Math.min(budget, MAX_REASONING_BLOCK_CHARS - this.raw.length))
    const accepted = delta.slice(0, allowed)
    if (accepted.length < delta.length) this._truncated = true
    if (!accepted) return { delta: '', consumed: 0, truncated: this._truncated }

    this.raw += accepted
    const secrets = this.getSecrets()
    const safeLen = safeStreamingPrefixLength(this.raw, secrets)
    const safeRedacted = this.clamp(redactReasoningText(this.raw.slice(0, safeLen), secrets))
    if (safeRedacted.length > this.emitted.length && safeRedacted.startsWith(this.emitted)) {
      const next = safeRedacted.slice(this.emitted.length)
      this.emitted = safeRedacted
      return { delta: next, consumed: accepted.length, truncated: this._truncated }
    }
    return { delta: '', consumed: accepted.length, truncated: this._truncated }
  }

  /** Flushes any held-back tail and returns the final redacted block text. */
  finish(): { delta: string; text: string; truncated: boolean } {
    this._completed = true
    const secrets = this.getSecrets()
    const text = this.clamp(redactReasoningText(this.raw, secrets))
    let delta = ''
    if (text.length > this.emitted.length && text.startsWith(this.emitted)) {
      delta = text.slice(this.emitted.length)
    }
    this.emitted = text
    return { delta, text, truncated: this._truncated }
  }

  private clamp(text: string): string {
    if (text.length <= MAX_REASONING_BLOCK_CHARS) return text
    this._truncated = true
    return text.slice(0, MAX_REASONING_BLOCK_CHARS)
  }
}
