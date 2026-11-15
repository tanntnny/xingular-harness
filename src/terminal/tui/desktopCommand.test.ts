import { describe, expect, it } from 'vitest'

import type { DesktopStatus } from '../../desktop/part'
import { manageDesktop } from './desktopCommand'

const status = (approved: string[], accessibility: 'granted' | 'denied' = 'granted', alwaysAllow = false): DesktopStatus => ({
  available: true, version: '1.2.0', reason: null,
  permissions: { at: 't', accessibility, screenRecording: 'denied' },
  approvedApps: approved.map((bundleId) => ({ bundleId, name: bundleId.split('.').at(-1)!, approvedAt: '' })),
  alwaysAllow
})

function host(picks: (string | undefined)[], typed: (string | undefined)[], initial: DesktopStatus) {
  const calls: { method: string; params?: Record<string, unknown> }[] = []
  const notes: string[] = []
  const menus: string[][] = []
  const picked = [...picks]
  const input = [...typed]
  let approved = initial.approvedApps
  let always = initial.alwaysAllow
  return {
    calls, notes, menus,
    host: {
      withStatus: async <T,>(_label: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> => work(new AbortController().signal),
      control: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        calls.push({ method, params })
        if (method === 'terminal.desktop.status') return { ...initial, approvedApps: approved, alwaysAllow: always } as T
        if (method === 'terminal.desktop.approve') approved = [...approved, { bundleId: String(params!.bundleId), name: String(params!.bundleId), approvedAt: '' }]
        if (method === 'terminal.desktop.revoke') approved = approved.filter((app) => app.bundleId !== params!.bundleId)
        if (method === 'terminal.desktop.setAlwaysAllow') always = Boolean(params!.enabled)
        return { approvedApps: approved, alwaysAllow: always } as T
      },
      ui: {
        notify: (message: string) => void notes.push(message),
        select: async (_title: string, options: string[]) => { menus.push(options); return picked.shift() },
        input: async () => input.shift()
      }
    } as never
  }
}

describe('/desktop:', () => {
  it('shows readiness, and how to fix a denied permission', async () => {
    const h = host([undefined], [], status([], 'denied'))
    await manageDesktop(h.host)
    expect(h.notes[0]).toContain('agent-desktop 1.2.0 runs.')
    expect(h.notes[0]).toContain('Accessibility: denied')
    expect(h.notes[0]).toContain('System Settings')
    expect(h.notes[0]).toContain('No apps are approved yet')
  })

  it('revokes an approved app the person picks', async () => {
    const h = host(['Revoke TextEdit (com.apple.TextEdit)', 'Done'], [], status(['com.apple.TextEdit']))
    await manageDesktop(h.host)
    expect(h.calls.map((call) => call.method)).toEqual(['terminal.desktop.status', 'terminal.desktop.revoke'])
    expect(h.calls[1].params).toEqual({ bundleId: 'com.apple.TextEdit' })
    expect(h.menus[1]).not.toContain('Revoke TextEdit (com.apple.TextEdit)')
  })

  it('toggles always allow across all apps', async () => {
    const h = host(['Turn on always allow (currently Off)', 'Turn off always allow (currently On)', 'Done'], [], status([]))
    await manageDesktop(h.host)
    expect(h.calls.map((call) => call.method)).toEqual(['terminal.desktop.status', 'terminal.desktop.setAlwaysAllow', 'terminal.desktop.setAlwaysAllow'])
    expect(h.calls[1].params).toEqual({ enabled: true })
    expect(h.calls[2].params).toEqual({ enabled: false })
    expect(h.notes).toContain('Always allow is now enabled.')
    expect(h.notes).toContain('Always allow is now disabled.')
  })

  it('approves an app by bundle id, and reports a refusal instead of failing', async () => {
    const h = host(['Approve an app…', 'Approve an app…', 'Done'], ['com.apple.TextEdit', 'com.apple.Terminal'], status([]))
    const real = h.host as { control: (method: string, params?: Record<string, unknown>) => Promise<unknown> }
    const control = real.control
    real.control = async (method, params) => {
      if (method === 'terminal.desktop.approve' && params?.bundleId === 'com.apple.Terminal') throw new Error('That app cannot be approved: a terminal runs commands.')
      return control(method, params)
    }
    await manageDesktop(h.host)
    expect(h.notes).toContain('Approved com.apple.TextEdit.')
    expect(h.notes.at(-1)).toContain('cannot be approved')
  })

  it('ignores an empty bundle id', async () => {
    const h = host(['Approve an app…', 'Done'], ['   '], status([]))
    await manageDesktop(h.host)
    expect(h.calls.map((call) => call.method)).toEqual(['terminal.desktop.status'])
  })
})
