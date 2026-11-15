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
})
