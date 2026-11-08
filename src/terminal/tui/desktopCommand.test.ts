import { describe, expect, it } from 'vitest'

import type { DesktopStatus } from '../../desktop/part'
import { manageDesktop } from './desktopCommand'

const status = (approved: string[], accessibility: 'granted' | 'denied' = 'granted'): DesktopStatus => ({
  available: true, version: '1.2.0', reason: null,
  permissions: { at: 't', accessibility, screenRecording: 'denied' },
  approvedApps: approved.map((bundleId) => ({ bundleId, name: bundleId.split('.').at(-1)!, approvedAt: '' }))
})

function host(picks: (string | undefined)[], typed: (string | undefined)[], initial: DesktopStatus) {
  const calls: { method: string; params?: Record<string, unknown> }[] = []
  const notes: string[] = []
  const menus: string[][] = []
  const picked = [...picks]
  const input = [...typed]
  let approved = initial.approvedApps
  return {
    calls, notes, menus,
    host: {
      control: async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
        calls.push({ method, params })
        if (method === 'terminal.desktop.status') return { ...initial, approvedApps: approved } as T
        if (method === 'terminal.desktop.approve') approved = [...approved, { bundleId: String(params!.bundleId), name: String(params!.bundleId), approvedAt: '' }]
        if (method === 'terminal.desktop.revoke') approved = approved.filter((app) => app.bundleId !== params!.bundleId)
        return { approvedApps: approved } as T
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
