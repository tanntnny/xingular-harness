import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

import type { UpdateStatus } from './check'
import { installArguments, installUpdate } from './install'

const available: UpdateStatus = { state: 'available', current: '2.3.6-unstable', latest: '2.3.7-unstable', channel: 'unstable', installCommand: 'npm install -g @xingular/harness@unstable' }

function fakeSpawn(code: number, text: string) {
  return vi.fn(() => {
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter }
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    setTimeout(() => { child.stdout.emit('data', Buffer.from(text)); child.emit('close', code) })
    return child
  })
}

describe('installUpdate', () => {
  it('installs the exact newer version with npm', async () => {
    const spawn = fakeSpawn(0, 'added 1 package')
    const result = await installUpdate(available, { spawn: spawn as never })
    expect(result).toEqual({ ok: true, version: '2.3.7-unstable', output: 'added 1 package' })
    expect(installArguments(available)).toEqual(['install', '-g', '@xingular/harness@2.3.7-unstable'])
    expect((spawn.mock.calls as unknown as unknown[][])[0]![1]).toEqual(['install', '-g', '@xingular/harness@2.3.7-unstable'])
  })

  it('reports npm failing', async () => {
    const result = await installUpdate(available, { spawn: fakeSpawn(1, 'EACCES') as never })
    expect(result).toMatchObject({ ok: false, output: 'EACCES' })
  })

  it('stops npm when cancelled, and when it runs too long', async () => {
    const hang = () => {
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: ReturnType<typeof vi.fn> }
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = vi.fn()
      return child
    }
    const first = hang()
    const controller = new AbortController()
    const cancelled = installUpdate(available, { spawn: (() => first) as never, signal: controller.signal })
    controller.abort()
    expect(await cancelled).toMatchObject({ ok: false, output: expect.stringMatching(/^Cancelled/) })
    expect(first.kill).toHaveBeenCalled()

    const second = hang()
    const slow = await installUpdate(available, { spawn: (() => second) as never, timeoutMs: 5 })
    expect(slow).toMatchObject({ ok: false, output: expect.stringContaining('did not finish') })
    expect(second.kill).toHaveBeenCalled()
  })

  it('refuses when nothing newer was found', async () => {
    const spawn = fakeSpawn(0, '')
    expect(await installUpdate({ ...available, state: 'current' }, { spawn: spawn as never })).toMatchObject({ ok: false })
    expect(spawn).not.toHaveBeenCalled()
  })
})
