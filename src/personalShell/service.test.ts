import { describe, expect, it, vi } from 'vitest'
import { PersonalShells } from './service'
import type { PersonalShellBackend } from './contracts'

describe('personal shells', () => {
  it('reports and refuses an absent host backend', () => {
    const shells = new PersonalShells()
    expect(shells.status()).toEqual({ available: false, reason: 'No host personal shell backend is connected.' })
    expect(() => shells.create({ cwd: '/tmp', cols: 80, rows: 24 })).toThrow('no host backend')
  })

  it('forwards person operations and rejects invalid dimensions before effects', async () => {
    const backend: PersonalShellBackend = {
      create: vi.fn(async () => ({ id: 'one' })),
      attach: vi.fn(async () => ({ id: 'one', data: 'eA==', cursor: '1', truncated: false, exited: false, exitCode: null })),
      write: vi.fn(async () => {}), resize: vi.fn(async () => {}), close: vi.fn(async () => {})
    }
    const shells = new PersonalShells(backend)
    expect(() => shells.create({ cwd: '/tmp', cols: 0, rows: 24 })).toThrow('cols and rows')
    expect(backend.create).not.toHaveBeenCalled()
    expect(await shells.create({ cwd: '/tmp', cols: 80, rows: 24 })).toEqual({ id: 'one' })
    expect((await shells.attach('one', '0')).data).toBe('eA==')
    await shells.write('one', 'hello')
    await shells.resize('one', { cols: 100, rows: 30 })
    await shells.close('one')
    expect(backend.attach).toHaveBeenCalledWith('one', '0')
    expect(backend.write).toHaveBeenCalledWith('one', 'hello')
    expect(backend.resize).toHaveBeenCalledWith('one', { cols: 100, rows: 30 })
    expect(backend.close).toHaveBeenCalledWith('one')
  })

  it('passes an owner through, tells listeners of changes, and lists what the host reports', async () => {
    const changed = vi.fn()
    const backend: PersonalShellBackend = {
      create: vi.fn(async () => ({ id: 'one' })),
      attach: vi.fn(), write: vi.fn(), resize: vi.fn(), close: vi.fn(async () => {}),
      list: vi.fn(async () => [
        { id: 'two', owner: null, cwd: '/b', startedAt: '2026-11-24T10:00:01.000Z', exited: true, exitCode: 1, foreground: null, shell: 'zsh' },
        { id: 'one', owner: 'thread:a', cwd: '/a', startedAt: '2026-11-24T10:00:00.000Z', exited: false, exitCode: null, foreground: 'node', shell: 'zsh' },
        { id: '', cwd: '/c' } as never,
        'junk' as never
      ])
    }
    const shells = new PersonalShells(backend, changed)
    expect(() => shells.create({ cwd: '/tmp', cols: 80, rows: 24, owner: '' })).toThrow('owner')
    await shells.create({ cwd: '/tmp', cols: 80, rows: 24, owner: 'thread:a' })
    expect(backend.create).toHaveBeenCalledWith({ cwd: '/tmp', cols: 80, rows: 24, owner: 'thread:a' })
    await shells.close('one')
    shells.reportChanged()
    expect(changed).toHaveBeenCalledTimes(3)
    expect((await shells.list()).map(shell => [shell.id, shell.owner, shell.foreground])).toEqual([['one', 'thread:a', 'node'], ['two', null, null]])
  })

  it('lists none without a backend that can list', async () => {
    expect(await new PersonalShells().list()).toEqual([])
    const backend = { create: vi.fn(), attach: vi.fn(), write: vi.fn(), resize: vi.fn(), close: vi.fn() } as unknown as PersonalShellBackend
    expect(await new PersonalShells(backend).list()).toEqual([])
  })
})
