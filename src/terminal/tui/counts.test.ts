import { describe, expect, it } from 'vitest'

import { compactCount } from './counts'

describe('compact counts', () => {
  it('reads as a person would say it', () => {
    expect(compactCount(0)).toBe('0')
    expect(compactCount(999)).toBe('999')
    expect(compactCount(1000)).toBe('1K')
    expect(compactCount(3747)).toBe('3.7K')
    expect(compactCount(358_100)).toBe('358.1K')
    expect(compactCount(429_000)).toBe('429K')
    expect(compactCount(1_100_000)).toBe('1.1M')
    expect(compactCount(2_000_000_000)).toBe('2B')
  })

  it('never writes a fractional or negative figure', () => {
    expect(compactCount(-5)).toBe('0')
    expect(compactCount(Number.NaN)).toBe('0')
  })
})
