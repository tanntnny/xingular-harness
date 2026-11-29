import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { Bus, type Notice } from '../core/bus'
import { readPresenceConfig, writePresenceConfig } from './config'
import { presenceLabel, PRESENCE_LABEL_MAX } from './contracts'
import { PRESENCE_KEY, PRESENCE_QUIET_SCRIPT, PRESENCE_SCRIPT, PRESENCE_VERSION, presenceCall } from './overlayScript'
import { PRESENCE_BLUE, presenceRgba } from './palette'
import { Presence, presenceTargetLabel, presenceWhere } from './presence'

const stateDir = () => mkdtempSync(join(tmpdir(), 'presence-'))

describe('presence config', () => {
  it('is all on by default and keeps only booleans a person set', () => {
    const dir = stateDir()
    expect(readPresenceConfig(dir)).toEqual({ browser: true, desktop: true, terminal: true })
    expect(writePresenceConfig(dir, { desktop: false, terminal: 'no', other: true } as Record<string, unknown>)).toEqual({ browser: true, desktop: false, terminal: true })
    expect(readPresenceConfig(dir)).toEqual({ browser: true, desktop: false, terminal: true })
  })
})

describe('presence cues', () => {
  const setup = () => {
    const bus = new Bus()
    const notices: Notice[] = []
    bus.on((notice) => notices.push(notice))
    const presence = new Presence({ stateDir: stateDir(), bus })
    return { presence, notices }
  }
  const action = { sessionId: 's1', runId: 'r1', surface: 'browser' as const, kind: 'click' as const, label: 'button “Sign in”', where: 'example.com' }

  it('says when an action starts and ends, once', () => {
    const { presence, notices } = setup()
    const end = presence.begin(action)
    end(true)
    end(false)
    expect(notices).toEqual([
      { type: 'presence.cue', sessionId: 's1', runId: 'r1', surface: 'browser', phase: 'start', kind: 'click', label: 'button “Sign in”', where: 'example.com' },
      { type: 'presence.cue', sessionId: 's1', runId: 'r1', surface: 'browser', phase: 'end', kind: 'click', label: 'button “Sign in”', where: 'example.com', ok: true }
    ])
  })

  it('stays quiet when neither the surface nor the terminal wants it, and says when settings change', () => {
    const { presence, notices } = setup()
    presence.configure({ browser: false, terminal: false })
    expect(presence.enabled('browser')).toBe(false)
    presence.begin(action)(true)
    expect(notices.map((notice) => notice.type)).toEqual(['presence.changed'])
    presence.configure({ terminal: true })
    presence.begin(action)(true)
    expect(notices.filter((notice) => notice.type === 'presence.cue')).toHaveLength(2)
  })

  it('cleans page text before it reaches a frontend', () => {
    expect(presenceLabel('Sign\u001b[31m in\n‮now')).toBe('Sign [31m in now')
    expect(presenceLabel('x'.repeat(200))).toHaveLength(PRESENCE_LABEL_MAX)
    expect(presenceLabel(42)).toBe('')
    expect(presenceTargetLabel('button "Sign \\"in\\"" [ref=e4]')).toBe('button “Sign "in"”')
    expect(presenceTargetLabel('link "Docs" [ref=e9] [cursor=pointer]')).toBe('link “Docs”')
    expect(presenceTargetLabel('textbox [ref=e2]')).toBe('textbox')
    expect(presenceWhere('https://shop.example.com:8443/cart?x=1')).toBe('shop.example.com:8443')
    expect(presenceWhere('about:blank')).toBe('about')
  })
})

describe('presence overlay script', () => {
  it('is plain script text that never asks for animation frames', () => {
    for (const script of [PRESENCE_SCRIPT, PRESENCE_QUIET_SCRIPT]) {
      expect(() => new Function(script)).not.toThrow()
      expect(script).not.toMatch(/requestAnimationFrame/)
      expect(script).toContain(`Symbol.for(${JSON.stringify(PRESENCE_KEY)})`)
      expect(script).toContain(`const VERSION = ${JSON.stringify(PRESENCE_VERSION)}`)
      expect(script).toContain('pointer-events:none')
      expect(script).toContain("setAttribute('aria-hidden', 'true')")
      expect(script).toContain(PRESENCE_BLUE[600])
    }
    expect(PRESENCE_SCRIPT).toContain('const PULSE = true')
    expect(PRESENCE_QUIET_SCRIPT).toContain('const PULSE = false')
    expect(() => new Function(`return ${presenceCall('hide')}`)).not.toThrow()
    expect(presenceRgba('#2563eb', 0.5)).toBe('rgba(37, 99, 235, 0.5)')
  })

  it('ships unchanged in the Brave extension (UPDATE_PRESENCE=1 rewrites it)', () => {
    const file = join(__dirname, '..', '..', 'browser-extension', 'presence.js')
    const expected = `// Generated from src/presence/overlayScript.ts by its test (UPDATE_PRESENCE=1 npx vitest run src/presence). Do not edit.\n${PRESENCE_QUIET_SCRIPT}`
    if (process.env.UPDATE_PRESENCE === '1') writeFileSync(file, expected)
    expect(readFileSync(file, 'utf8')).toBe(expected)
  })
})
