import { describe, expect, it, vi } from 'vitest'

import { Waiting, describeCall } from './busy'

describe('what a page waits for', () => {
  it('names the slow calls in words and leaves the rest generic', () => {
    expect(describeCall('plugins.install')).toBe('Installing the package…')
    expect(describeCall('terminal.worktrees.create')).toBe('Creating the worktree…')
    expect(describeCall('hub.marketplaces.refresh')).toBe('Refreshing the marketplace…')
    expect(describeCall('terminal.something.new')).toBe('Working…')
  })

  it('labels a call while it is pending and clears the label after it settles or fails', async () => {
    const changed = vi.fn()
    const waiting = new Waiting(changed)
    let finish!: (value: string) => void
    const call = waiting.wrap(((_method: string) => new Promise<string>(resolve => { finish = resolve })) as (method: string) => Promise<string>)
    const pending = call('plugins.update')
    expect(waiting.label).toBe('Updating the package…')
    finish('done')
    await expect(pending).resolves.toBe('done')
    expect(waiting.label).toBeUndefined()
    await expect(waiting.wrap((async () => { throw new Error('offline') }) as (method: string) => Promise<never>)('hub.install')).rejects.toThrow('offline')
    expect(waiting.label).toBeUndefined()
    expect(changed).toHaveBeenCalled()
  })
})
