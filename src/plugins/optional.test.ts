import { describe, expect, it } from 'vitest'

import { availabilityOf, optionalManifest, validateOptional } from './optional'
import { describePlugin, optionalBadge } from './surfaces'
import type { Availability, PluginDescriptor } from './types'

const base = (id: string, extra: Partial<PluginDescriptor> = {}): PluginDescriptor => ({ id, title: id, description: id, ...extra })
const optional = (useWhen: string, extra: Partial<NonNullable<PluginDescriptor['optional']>> = {}): PluginDescriptor['optional'] => ({ useWhen, risk: 'low', enable: { kind: 'attach' }, ...extra })

describe('optional plugin metadata', () => {
  it('accepts a switchable plugin and lists it in a fixed order', () => {
    const descriptors = [
      base('slides', { switchable: { on: false }, optional: optional('Build a slide deck.', { requires: ['browser'] }) }),
      base('browser', { switchable: { on: true } }),
      base('desktop', { switchable: { on: false }, optional: optional('Operate a desktop app.', { risk: 'sensitive' }) })
    ]
    expect(() => validateOptional(descriptors)).not.toThrow()
    expect(optionalManifest(descriptors)).toBe('- desktop: Operate a desktop app.\n- slides: Build a slide deck.')
    expect(optionalManifest([...descriptors].reverse())).toBe(optionalManifest(descriptors))
  })

  it('does not depend on what is switched on', () => {
    const on = base('x', { switchable: { on: true }, optional: optional('Use x.') })
    const off = base('x', { switchable: { on: false }, optional: optional('Use x.') })
    expect(optionalManifest([on])).toBe(optionalManifest([off]))
  })

  it('refuses a required plugin, which is never off', () => {
    expect(() => validateOptional([base('x', { required: 'Always on.', switchable: { on: false }, optional: optional('Use x.') })])).toThrow(/required/)
  })

  it('refuses attachment of something that cannot be switched', () => {
    expect(() => validateOptional([base('x', { optional: optional('Use x.') })])).toThrow(/not switchable/)
  })

  it('accepts a setup step without a switch, and refuses one with no page', () => {
    const setup = (page: string) => base('x', { optional: optional('Use x.', { enable: { kind: 'setup', page } }) })
    expect(() => validateOptional([setup('/settings')])).not.toThrow()
    expect(() => validateOptional([setup(' ')])).toThrow(/setup page/)
  })

  it('refuses a useWhen that is empty, long or spans lines', () => {
    const one = (useWhen: string) => [base('x', { switchable: { on: false }, optional: optional(useWhen) })]
    expect(() => validateOptional(one(' '))).toThrow(/useWhen/)
    expect(() => validateOptional(one('a\nb'))).toThrow(/useWhen/)
    expect(() => validateOptional(one('a'.repeat(161)))).toThrow(/useWhen/)
  })

  it('refuses unknown, self and cyclic requirements', () => {
    const on = { switchable: { on: false } }
    expect(() => validateOptional([base('a', { ...on, optional: optional('A.', { requires: ['nope'] }) })])).toThrow(/unknown plugin nope/)
    expect(() => validateOptional([base('a', { ...on, optional: optional('A.', { requires: ['a'] }) })])).toThrow(/itself/)
    expect(() => validateOptional([
      base('a', { ...on, optional: optional('A.', { requires: ['b'] }) }),
      base('b', { ...on, optional: optional('B.', { requires: ['a'] }) })
    ])).toThrow(/cycle/)
  })
})

describe('readiness', () => {
  const ready = { descriptor: base('a') }
  it('treats a plugin that reports nothing as ready', () => {
    expect(availabilityOf([ready], 'a', { root: '/r', stateDir: '/s' })).toEqual({ state: 'ready' })
    expect(availabilityOf([ready], 'missing', { root: '/r', stateDir: '/s' })).toEqual({ state: 'ready' })
  })
  it('passes the data and state folders to the check', () => {
    const seen: unknown[] = []
    const module = { descriptor: base('a'), availability: (context: { root: string; stateDir: string }) => { seen.push(context); return { state: 'needs-setup' as const, reason: 'No binary.' } } }
    expect(availabilityOf([module], 'a', { root: '/r', stateDir: '/s' })).toEqual({ state: 'needs-setup', reason: 'No binary.' })
    expect(seen).toEqual([{ root: '/r', stateDir: '/s' }])
  })
  it('does not let a failing check break the list', () => {
    const module = { descriptor: base('a'), availability: () => { throw new Error('disk gone') } }
    expect(availabilityOf([module], 'a', { root: '/r', stateDir: '/s' })).toEqual({ state: 'unavailable', reason: 'disk gone' })
  })
})

describe('how readiness reads in a list', () => {
  const plugin = (availability: Availability, risk: 'low' | 'sensitive' = 'low') => ({ description: 'It does a thing.', optional: { useWhen: 'x', risk, enable: { kind: 'attach' as const }, availability } })
  it('names what blocks a plugin, in a badge and in words', () => {
    expect(optionalBadge(plugin({ state: 'unavailable', reason: 'No such machine.' }).optional)).toBe('unavailable')
    expect(optionalBadge(plugin({ state: 'needs-setup' }).optional)).toBe('needs setup')
    expect(optionalBadge(plugin({ state: 'ready' }, 'sensitive').optional)).toBe('sensitive')
    expect(optionalBadge(plugin({ state: 'ready' }).optional)).toBe('')
    expect(optionalBadge(undefined)).toBe('')
    expect(describePlugin(plugin({ state: 'unavailable', reason: 'No such machine.' }))).toBe('It does a thing. Unavailable here: No such machine.')
    expect(describePlugin(plugin({ state: 'needs-setup', reason: 'Grant access.', action: 'Open Settings.' }))).toBe('It does a thing. Needs setup: Grant access. Open Settings.')
    expect(describePlugin(plugin({ state: 'ready' }))).toBe('It does a thing.')
  })
})
