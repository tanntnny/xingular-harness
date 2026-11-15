import { describe, expect, it } from 'vitest'

import { HOME_MASCOT, abbreviateHome, homeHeaderLayout, shortenPath, type HomeHeaderInput } from './homeHeader'

const base: HomeHeaderInput = {
  columns: 120,
  productName: 'Xingular Agent',
  version: '2.3.6',
  cwd: '/Users/person/Documents/projects/agent-harness',
  home: '/Users/person',
  model: { name: 'GPT-6 Luna' },
  thinking: 'high',
  account: 'Imic',
  branch: 'release/1.0.0',
  planMode: false
}

describe('welcome header', () => {
  it('draws the mascot as five rows of equal width', () => {
    expect(HOME_MASCOT).toHaveLength(5)
    expect(new Set(HOME_MASCOT.map(row => Array.from(row).length))).toEqual(new Set([6]))
  })

  it('shows the product, version, model status and place', () => {
    expect(homeHeaderLayout(base)).toEqual({
      showIcon: true,
      textWidth: 108,
      title: 'Xingular Agent',
      version: '2.3.6',
      updateNote: '',
      modelLine: 'GPT-6 Luna · thinking high · Imic',
      modeTag: null,
      placeLine: '~/Documents/projects/agent-harness · release/1.0.0',
      hint: { before: 'Ask anything, or ', command: '/help', after: ' for commands.' }
    })
  })

  it('keeps a host product name as given', () => {
    expect(homeHeaderLayout({ ...base, productName: 'Example Workspace' }).title).toBe('Example Workspace')
  })

  it('says when no model is chosen and leaves out what is unknown', () => {
    const layout = homeHeaderLayout({ ...base, model: undefined, account: undefined, branch: null })
    expect(layout.modelLine).toBe('no model')
    expect(layout.placeLine).toBe('~/Documents/projects/agent-harness')
  })

  it('tags plan mode before remote control', () => {
    expect(homeHeaderLayout({ ...base, planMode: true, remoteControl: 'connected' }).modeTag).toBe('plan mode')
    expect(homeHeaderLayout({ ...base, remoteControl: 'connected' }).modeTag).toBe('rc ●')
    expect(homeHeaderLayout({ ...base, remoteControl: 'waiting' }).modeTag).toBe('rc')
  })

  it('drops the icon in a narrow terminal and fits every line', () => {
    const layout = homeHeaderLayout({ ...base, columns: 36 })
    expect(layout.showIcon).toBe(false)
    for (const line of [layout.modelLine, layout.placeLine]) expect(Array.from(line).length).toBeLessThanOrEqual(layout.textWidth)
    expect(layout.placeLine).toContain('agent-harness')
  })
})

describe('welcome fitting', () => {
  it('shortens the version, then drops it, before cutting the product name', () => {
    const at = (columns: number) => homeHeaderLayout({ ...base, columns, version: '2.3.6-unstable' })
    expect(at(120)).toMatchObject({ title: 'Xingular Agent', version: '2.3.6-unstable' })
    expect(at(40)).toMatchObject({ title: 'Xingular Agent', version: '2.3.6' })
    expect(at(20)).toMatchObject({ title: 'Xingular Agent', version: '' })
  })

  it('picks a shorter /help hint in a narrow terminal', () => {
    expect(homeHeaderLayout({ ...base, columns: 40 }).hint).toEqual({ before: 'Ask anything, or ', command: '/help', after: '.' })
    expect(homeHeaderLayout({ ...base, columns: 22 }).hint).toEqual({ before: '', command: '/help', after: ' for commands' })
  })
})

describe('welcome update notice', () => {
  it('names the newer version after the current one and points to /update', () => {
    const layout = homeHeaderLayout({ ...base, version: '2.3.6-unstable', update: '2.3.7-unstable' })
    expect(layout.updateNote).toBe(' → 2.3.7-unstable available')
    expect(layout.hint).toEqual({ before: 'A new version is ready. Run ', command: '/update', after: ' to install it.' })
  })

  it('shortens the notice in a narrow terminal', () => {
    const layout = homeHeaderLayout({ ...base, columns: 44, version: '2.3.6', update: '2.3.7' })
    expect(layout.updateNote).toBe(' → 2.3.7')
    expect(layout.hint).toEqual({ before: 'Run ', command: '/update', after: ' to install it.' })
  })
})

describe('welcome paths', () => {
  it('writes the home folder as ~', () => {
    expect(abbreviateHome('/Users/person', '/Users/person/')).toBe('~')
    expect(abbreviateHome('/Users/person/code', '/Users/person')).toBe('~/code')
    expect(abbreviateHome('/Users/personal/code', '/Users/person')).toBe('/Users/personal/code')
    expect(abbreviateHome('/srv/app', '')).toBe('/srv/app')
  })

  it('elides the middle of a long path and keeps its last folder', () => {
    expect(shortenPath('~/Documents/projects/xingular/agent-harness', 30)).toBe('~/…/agent-harness')
    expect(shortenPath('/srv/very/deep/app', 12)).toBe('/srv/…/app')
    expect(shortenPath('~/a/b/agent-harness', 15)).toBe('…/agent-harness')
    expect(shortenPath('~/a/b/agent-harness', 6)).toBe('agent…')
  })
})
