import { describe, expect, it } from 'vitest'

import { redactReasoningText, StreamingReasoningRedactor } from './reasoningRedaction'

describe('StreamingReasoningRedactor', () => {
  it('streams normal prose immediately without holding back', () => {
    const redactor = new StreamingReasoningRedactor()
    expect(redactor.push('first ', 24_000).delta).toBe('first ')
    expect(redactor.push('thought', 24_000).delta).toBe('thought')
    expect(redactor.finish()).toEqual({ delta: '', text: 'first thought', truncated: false })
  })

  it('redacts known secrets split across chunk boundaries without leaking partials', () => {
    const secret = 'super-secret-connection-key-99'
    const redactor = new StreamingReasoningRedactor(() => [secret])
    const deltas: string[] = []
    for (const chunk of ['Checking ', 'super-sec', 'ret-connec', 'tion-key-99', ' done']) {
      const { delta } = redactor.push(chunk, 24_000)
      if (delta) deltas.push(delta)
    }
    const final = redactor.finish()
    expect(deltas.join('')).not.toContain('super-sec')
    expect(deltas.join('')).not.toContain('99')
    expect(deltas.join('')).toBe('Checking [redacted] done')
    expect(final.text).toBe('Checking [redacted] done')
  })

  it('redacts API keys, Bearer tokens, and credential assignments split across chunks', () => {
    const cases = [
      { chunks: ['Key is sk-123456', '7890abcdef123456', ' ok'], forbidden: ['sk-123456', '7890abcdef'] },
      { chunks: ['Header: Bear', 'er topsecretvalue123', ' next'], forbidden: ['topsecretvalue123'] },
      { chunks: ['Using api_key=', 'mysecret123', ' now'], forbidden: ['mysecret123'] },
      { chunks: ['{"apiKey": "json', 'Secret999"}'], forbidden: ['jsonSecret999'] },
      { chunks: ['Visit https://user:pass', '@example.com/path?token=xyz', ' later'], forbidden: ['pass', 'token=xyz'] }
    ]
    for (const entry of cases) {
      const redactor = new StreamingReasoningRedactor()
      const emitted: string[] = []
      for (const chunk of entry.chunks) {
        const { delta } = redactor.push(chunk, 24_000)
        if (delta) emitted.push(delta)
      }
      const final = redactor.finish()
      if (final.delta) emitted.push(final.delta)
      const joined = emitted.join('')
      for (const forbidden of entry.forbidden) {
        expect(joined).not.toContain(forbidden)
        expect(final.text).not.toContain(forbidden)
      }
      expect(final.text).toBe(redactReasoningText(entry.chunks.join('')))
    }
  })

  it('does not leak an unfinished secret if the stream stops before completion', () => {
    const redactor = new StreamingReasoningRedactor(() => ['my-vault-secret'])
    expect(redactor.push('Inspecting my-vault-', 24_000).delta).toBe('Inspecting ')
    expect(redactor.push('token=partialsecret', 24_000).delta).toBe('')
  })
})
