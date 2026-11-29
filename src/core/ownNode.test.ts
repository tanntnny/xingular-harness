import { afterEach, describe, expect, it, vi } from 'vitest'

import { ownNodeEnv } from './ownNode'
import { atomicWriteLaunch } from './workspaceWriteOperations'

describe('ownNodeEnv', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('runs the Electron binary as Node', () => {
    expect(ownNodeEnv({ ...process.versions, electron: '39.0.0' }, {})).toEqual({ ELECTRON_RUN_AS_NODE: '1' })
    expect(ownNodeEnv({ ...process.versions, electron: undefined } as NodeJS.ProcessVersions, { ELECTRON_RUN_AS_NODE: '1' })).toEqual({ ELECTRON_RUN_AS_NODE: '1' })
  })

  it('adds nothing under plain Node', () => {
    expect(ownNodeEnv({ ...process.versions, electron: undefined } as NodeJS.ProcessVersions, {})).toEqual({})
  })

  // The packaged App's Harness runs on Electron with ELECTRON_RUN_AS_NODE; the write helper's narrowed
  // environment kept only PATH and HOME, so the helper booted a second App and crashed under the sandbox.
  it('keeps the atomic write helper running as Node inside the App', () => {
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')
    if (process.platform !== 'win32') expect(atomicWriteLaunch(process.platform, process.cwd(), []).env.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(atomicWriteLaunch('win32', process.cwd(), []).env.ELECTRON_RUN_AS_NODE).toBe('1')
  })
})
