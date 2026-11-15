import { describe, expect, it, vi } from 'vitest'
import { createTerminalCommands, type TerminalCommandHost } from './commands'

function setup(state: 'on' | 'off' | 'untrusted' | 'missing' | 'error') {
  const notify = vi.fn()
  const control = vi.fn(async (method: string) => {
    if (method !== 'plugins.list') throw new Error(`Unexpected call: ${method}`)
    if (state === 'error') throw new Error('plugin state unavailable')
    return state === 'missing' ? [] : [{ id: 'variant-management', contributions: [
      { kind: 'command', name: 'manage', state }, { kind: 'command', name: 'refine', state }
    ] }]
  })
  const session = { extensionRunner: { getRegisteredCommands: () => [] }, resourceLoader: { getPrompts: () => ({ prompts: [] }) } }
  const host = { session: () => session, control, ui: { notify, custom: vi.fn(async () => {}) }, changed: vi.fn(), refresh: vi.fn() } as unknown as TerminalCommandHost
  return { commands: createTerminalCommands(host), control, notify }
}

describe('Variant command availability', () => {
  it.each(['off', 'untrusted', 'missing', 'error'] as const)('does not dispatch when state is %s', async state => {
    const { commands, control } = setup(state)
    expect(commands.completions().map(item => item.name)).not.toContain('variant:')
    await commands.execute('/variant:refine')
    expect(control.mock.calls.every(([method]) => method === 'plugins.list')).toBe(true)
  })

  it('offers commands only after an enabled state is loaded', async () => {
    const { commands } = setup('on')
    expect(commands.completions().map(item => item.name)).not.toContain('variant:')
    await vi.waitFor(() => expect(commands.completions().map(item => item.name)).toContain('variant:refine'))
  })
})
