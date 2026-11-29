import { describe, expect, it } from 'vitest'

import { isPresenceTool, presenceGlow, presenceLineText, presenceToolSummary, PRESENCE_GLOW_PERIOD_MS, PRESENCE_LINGER_MS } from './presenceLine'
import { opentuiTheme, presenceColor } from './theme'

describe('agent presence in the terminal', () => {
  it('knows browser and desktop tools', () => {
    expect(['browser_click', 'desktop_type'].every(isPresenceTool)).toBe(true)
    expect(['bash', 'web_fetch', 'browserish'].some(isPresenceTool)).toBe(false)
  })

  it('summarises their arguments in words instead of JSON, never the text typed', () => {
    expect(presenceToolSummary('browser_navigate', { url: 'https://example.com/a' })).toBe('https://example.com/a')
    expect(presenceToolSummary('browser_navigate', { action: 'back' })).toBe('back')
    expect(presenceToolSummary('browser_click', { ref: 'e12', double: true })).toBe('e12 (double)')
    expect(presenceToolSummary('browser_type', { ref: 'e4', text: 'secret words', submit: true })).toBe('12 characters into e4, then submit')
    expect(presenceToolSummary('browser_select', { ref: 'e3', values: ['a', 'b'] })).toBe('a, b in e3')
    expect(presenceToolSummary('browser_scroll', { direction: 'up' })).toBe('up')
    expect(presenceToolSummary('desktop_press', { keys: 'cmd+s', app: 'TextEdit' })).toBe('cmd+s in TextEdit')
    expect(presenceToolSummary('browser_wait', { text: 'Done' })).toBe('for “Done”')
    expect(presenceToolSummary('desktop_apps', {})).toBe('')
    expect(presenceToolSummary('bash', { command: 'ls' })).toBeUndefined()
  })

  it('breathes from dim to bright and back over one period', () => {
    expect(presenceGlow(0)).toBeCloseTo(0)
    expect(presenceGlow(PRESENCE_GLOW_PERIOD_MS / 2)).toBeCloseTo(1)
    expect(presenceGlow(PRESENCE_GLOW_PERIOD_MS)).toBeCloseTo(0)
    expect(presenceColor(opentuiTheme, 0)).toBe(opentuiTheme.presenceDim)
    expect(presenceColor(opentuiTheme, 1)).toBe(opentuiTheme.presenceBright)
  })

  it('says what is happening from the cue, lingers briefly after, and falls back to the running tool', () => {
    const cue = { phase: 'start' as const, kind: 'click' as const, label: 'button “Go”', where: 'example.com' }
    expect(presenceLineText({ cue, cueAt: 0, running: ['browser_click'], now: 99_999 })).toBe('Clicking button “Go” · example.com')
    const ended = { ...cue, phase: 'end' as const, ok: true }
    expect(presenceLineText({ cue: ended, cueAt: 1000, running: [], now: 1000 + PRESENCE_LINGER_MS })).toBe('Done clicking button “Go” · example.com')
    expect(presenceLineText({ cue: { ...ended, ok: false }, cueAt: 1000, running: [], now: 1500 })).toBe('Could not finish button “Go” · example.com')
    expect(presenceLineText({ cue: ended, cueAt: 1000, running: [], now: 1001 + PRESENCE_LINGER_MS })).toBeNull()
    expect(presenceLineText({ cue: null, cueAt: 0, running: ['bash', 'desktop_type'], now: 0 })).toBe('Typing on the desktop')
    expect(presenceLineText({ cue: null, cueAt: 0, running: ['browser_snapshot'], now: 0 })).toBeNull()
  })
})
