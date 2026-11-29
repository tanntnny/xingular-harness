import { describe, expect, it } from 'vitest'

import { DEFAULT_CODEX_VERBOSITY, OPENAI_CODEX_API, requestBalancedCodexVerbosity } from './codexPayload'

describe('OpenAI Codex payload verbosity default', () => {
  it('raises pi-ai\'s implicit low verbosity to medium on openai-codex-responses', () => {
    const payload = { model: 'gpt-6-luna', text: { verbosity: 'low', format: { type: 'text' } }, stream: true }
    const result = requestBalancedCodexVerbosity(payload, OPENAI_CODEX_API)

    expect(result).toEqual({
      changed: true,
      payload: { model: 'gpt-6-luna', text: { verbosity: DEFAULT_CODEX_VERBOSITY, format: { type: 'text' } }, stream: true }
    })
    expect(payload.text.verbosity).toBe('low')
  })

  it('sets medium verbosity when the text block omits verbosity', () => {
    const payload = { model: 'gpt-6.2-sol', stream: true }
    const result = requestBalancedCodexVerbosity(payload, OPENAI_CODEX_API)

    expect(result).toEqual({
      changed: true,
      payload: { model: 'gpt-6.2-sol', text: { verbosity: 'medium' }, stream: true }
    })
  })

  it('keeps an explicit medium or high verbosity unchanged', () => {
    const high = { model: 'gpt-6-luna', text: { verbosity: 'high' } }
    const medium = { model: 'gpt-6-luna', text: { verbosity: 'medium' } }

    expect(requestBalancedCodexVerbosity(high, OPENAI_CODEX_API)).toEqual({ payload: high, changed: false })
    expect(requestBalancedCodexVerbosity(medium, OPENAI_CODEX_API)).toEqual({ payload: medium, changed: false })
  })

  it('ignores non-codex APIs', () => {
    const payload = { model: 'deepseek-v4.1-flash', text: { verbosity: 'low' } }
    expect(requestBalancedCodexVerbosity(payload, 'openai-responses')).toEqual({ payload, changed: false })
    expect(requestBalancedCodexVerbosity(payload, 'openai-completions')).toEqual({ payload, changed: false })
  })
})
