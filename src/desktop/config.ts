// Which applications a person allowed desktop control to touch, kept on this device:
// `<state dir>/desktop.json`. Only a person writes it (a command, the application, or a card they
// answer); no tool argument can add an app. Apps are named by bundle id, never by display name.
import { join } from 'node:path'

import { readJsonOr, writeJson } from '../core/fs'

export interface ApprovedApp {
  bundleId: string
  name: string
  approvedAt: string
}

/** What the last readiness check saw, so a passive check can say it without starting anything. */
export interface SeenPermissions {
  at: string
  accessibility: 'granted' | 'denied' | 'unknown'
  screenRecording: 'granted' | 'denied' | 'unknown'
}

export interface DesktopConfig {
  approvedApps: ApprovedApp[]
  seen: SeenPermissions | null
  alwaysAllow: boolean
}

export const configPath = (stateDir: string): string => join(stateDir, 'desktop.json')

const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/
export const isBundleId = (value: unknown): value is string => typeof value === 'string' && BUNDLE_ID.test(value)

const state = (value: unknown): 'granted' | 'denied' | 'unknown' => (value === 'granted' || value === 'denied' ? value : 'unknown')

export function readDesktopConfig(stateDir: string): DesktopConfig {
  const saved = readJsonOr<Partial<Record<keyof DesktopConfig, unknown>>>(configPath(stateDir), {})
  const apps = Array.isArray(saved.approvedApps) ? saved.approvedApps : []
  const seen = saved.seen && typeof saved.seen === 'object' ? saved.seen as Record<string, unknown> : null
  return {
    approvedApps: apps.flatMap((item) => {
      const app = item as Partial<ApprovedApp> | null
      return app && isBundleId(app.bundleId) ? [{ bundleId: app.bundleId, name: typeof app.name === 'string' ? app.name.slice(0, 200) : app.bundleId, approvedAt: typeof app.approvedAt === 'string' ? app.approvedAt : '' }] : []
    }),
    seen: seen && typeof seen.at === 'string' ? { at: seen.at, accessibility: state(seen.accessibility), screenRecording: state(seen.screenRecording) } : null,
    alwaysAllow: saved.alwaysAllow === true
  }
}

function write(stateDir: string, next: DesktopConfig): DesktopConfig {
  writeJson(configPath(stateDir), next)
  return readDesktopConfig(stateDir)
}

export function approveApp(stateDir: string, app: { bundleId: string; name: string }): DesktopConfig {
  const config = readDesktopConfig(stateDir)
  if (!isBundleId(app.bundleId)) throw new Error('An app is named by its bundle id.')
  if (config.approvedApps.some((item) => item.bundleId === app.bundleId)) return config
  return write(stateDir, { ...config, approvedApps: [...config.approvedApps, { bundleId: app.bundleId, name: app.name, approvedAt: new Date().toISOString() }] })
}

export function revokeApp(stateDir: string, bundleId: string): DesktopConfig {
  const config = readDesktopConfig(stateDir)
  return write(stateDir, { ...config, approvedApps: config.approvedApps.filter((item) => item.bundleId !== bundleId) })
}

export function recordPermissions(stateDir: string, seen: SeenPermissions): DesktopConfig {
  return write(stateDir, { ...readDesktopConfig(stateDir), seen })
}

export function setAlwaysAllow(stateDir: string, alwaysAllow: boolean): DesktopConfig {
  return write(stateDir, { ...readDesktopConfig(stateDir), alwaysAllow })
}
