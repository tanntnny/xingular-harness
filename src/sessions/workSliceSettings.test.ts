import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { HarnessError } from '../core/errors'
import { DEFAULT_MAX_COMPACTIONS } from './workSlice'
import { WorkSliceSettingsStore, WORK_SLICE_SETTINGS_FILE } from './workSliceSettings'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function settings() {
  const stateDir = mkdtempSync(join(tmpdir(), 'work-slice-settings-'))
  directories.push(stateDir)
  return { stateDir, store: new WorkSliceSettingsStore(stateDir) }
}

describe('shared work-slice settings', () => {
  it('defaults to four without creating a settings file', () => {
    const { stateDir, store } = settings()

    expect(store.read()).toEqual({ maxCompactions: DEFAULT_MAX_COMPACTIONS })
    expect(() => readFileSync(join(stateDir, WORK_SLICE_SETTINGS_FILE), 'utf8')).toThrow()
  })

  it('persists updates for a new store instance, including zero for unlimited', () => {
    const { stateDir, store } = settings()

    expect(store.update(7)).toEqual({ maxCompactions: 7 })
    expect(new WorkSliceSettingsStore(stateDir).read()).toEqual({ maxCompactions: 7 })
    expect(store.update(0)).toEqual({ maxCompactions: 0 })
    expect(JSON.parse(readFileSync(join(stateDir, WORK_SLICE_SETTINGS_FILE), 'utf8'))).toEqual({ maxCompactions: 0 })
  })

  it('rejects invalid values without changing the saved value', () => {
    const { store } = settings()
    store.update(5)

    for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '4', null]) {
      expect(() => store.update(value)).toThrow(HarnessError)
    }
    expect(store.read()).toEqual({ maxCompactions: 5 })
  })

  it('falls back to the default when stored data is malformed', () => {
    const { stateDir, store } = settings()
    writeFileSync(join(stateDir, WORK_SLICE_SETTINGS_FILE), '{broken')

    expect(store.read()).toEqual({ maxCompactions: DEFAULT_MAX_COMPACTIONS })
  })
})
