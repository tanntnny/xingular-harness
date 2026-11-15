import { visibleWidth } from '@earendil-works/pi-tui'
import { describe, expect, it } from 'vitest'

import { GLYPH, statusMark, type MarkState } from './glyphs'

describe('glyphs', () => {
  it('keeps every glyph one terminal cell wide', () => {
    for (const glyph of Object.values(GLYPH)) expect(visibleWidth(glyph)).toBe(1)
  })

  it('maps each named state to one glyph and tone', () => {
    const states: MarkState[] = ['done', 'on', 'off', 'failed', 'attention', 'live', 'waiting', 'paused', 'stopped']
    expect(states.map(state => [state, statusMark(state).char, statusMark(state).tone])).toEqual([
      ['done', '✓', 'success'],
      ['on', '✓', 'success'],
      ['off', '○', 'dim'],
      ['failed', '✗', 'error'],
      ['attention', '⚠', 'warning'],
      ['live', '●', 'accent'],
      ['waiting', '○', 'muted'],
      ['paused', '‖', 'muted'],
      ['stopped', '!', 'muted']
    ])
  })
})
