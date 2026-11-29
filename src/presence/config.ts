// Which presence effects are on, kept on this device: `<state dir>/presence.json`. Only a person
// writes it, through a command or an application's settings.
import { join } from 'node:path'

import { readJsonOr, writeJson } from '../core/fs'
import { DEFAULT_PRESENCE_CONFIG, type PresenceConfig } from './contracts'

export const presenceConfigPath = (stateDir: string): string => join(stateDir, 'presence.json')

export function readPresenceConfig(stateDir: string): PresenceConfig {
  const saved = readJsonOr<Partial<Record<keyof PresenceConfig, unknown>>>(presenceConfigPath(stateDir), {})
  const flag = (key: keyof PresenceConfig): boolean => typeof saved[key] === 'boolean' ? saved[key] as boolean : DEFAULT_PRESENCE_CONFIG[key]
  return { browser: flag('browser'), desktop: flag('desktop'), terminal: flag('terminal') }
}

export function writePresenceConfig(stateDir: string, change: Partial<Record<keyof PresenceConfig, unknown>>): PresenceConfig {
  const next = readPresenceConfig(stateDir)
  for (const key of Object.keys(DEFAULT_PRESENCE_CONFIG) as (keyof PresenceConfig)[]) {
    if (typeof change[key] === 'boolean') next[key] = change[key] as boolean
  }
  writeJson(presenceConfigPath(stateDir), next)
  return readPresenceConfig(stateDir)
}
