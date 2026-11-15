import { join } from 'node:path'

import { invalid } from '../core/errors'
import { readJsonOr, writeJson } from '../core/fs'
import { DEFAULT_MAX_COMPACTIONS } from './workSlice'

export interface WorkSliceSettings {
  maxCompactions: number
}

export const WORK_SLICE_SETTINGS_FILE = 'work-slice-settings.json'

function validMaxCompactions(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** The shared, device-level default for new replies; run policy overrides are resolved separately. */
export class WorkSliceSettingsStore {
  private readonly path: string

  constructor(stateDir: string) {
    this.path = join(stateDir, WORK_SLICE_SETTINGS_FILE)
  }

  read(): WorkSliceSettings {
    const saved = readJsonOr<unknown>(this.path, {})
    const value = saved && typeof saved === 'object' && !Array.isArray(saved)
      ? (saved as { maxCompactions?: unknown }).maxCompactions
      : undefined
    return { maxCompactions: validMaxCompactions(value) ? value : DEFAULT_MAX_COMPACTIONS }
  }

  update(maxCompactions: unknown): WorkSliceSettings {
    if (!validMaxCompactions(maxCompactions)) throw invalid('maxCompactions must be a non-negative whole number.')
    writeJson(this.path, { maxCompactions })
    return this.read()
  }
}
