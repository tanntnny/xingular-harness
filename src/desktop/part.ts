// Desktop control as a built-in plugin that ships off. The world part checks its own switch, so a
// host that applies no contribution filter still offers nothing until a person turns it on.
import { join } from 'node:path'

import * as attachments from '../plugins/attachments'
import { defaultSkillPath } from '../tools/defaultSkills'
import type { Availability, PluginDescriptor } from '../plugins/types'
import type { DoctorCheck } from '../doctor/types'
import type { WorldContext, WorldPart } from '../world/world'
import { binaryAvailability, resolveDesktopBinary, type DesktopBinaryResult } from './binary'
import { readDesktopConfig, recordPermissions, type SeenPermissions } from './config'
import { DESKTOP_TOOL_NAMES } from './contracts'
import { runDesktop, type Envelope, type RunOptions } from './runner'
import { DesktopSession, desktopTools } from './tools'

export const DESKTOP_PLUGIN: PluginDescriptor = {
  id: 'desktop',
  title: 'Desktop control',
  description: 'Lets the agent read and operate other apps on this computer through the operating system\'s accessibility tree, using the bundled agent-desktop. You approve each app. Sending, buying, deleting and account changes still ask you, and terminals, System Settings and the keychain are never allowed.',
  switchable: { on: false },
  optional: {
    useWhen: 'The task needs a desktop app on this computer that has no tool of its own: read its window, click, type.',
    risk: 'sensitive',
    enable: { kind: 'attach' }
  },
  skills: [{ name: 'desktop', description: 'Operate a desktop app through its accessibility tree: observe, act on a ref, verify.', path: defaultSkillPath('desktop') }],
  tools: DESKTOP_TOOL_NAMES.map((name) => ({ name }))
}

/** Readiness from files and the last permission check; it starts nothing. */
export function desktopAvailability(stateDir: string): Availability {
  const binary = binaryAvailability()
  if (binary.state !== 'ready') return binary
  const seen = readDesktopConfig(stateDir).seen
  if (seen?.accessibility === 'denied') {
    return {
      state: 'needs-setup',
      reason: 'macOS has not allowed Accessibility for the app that runs the Harness.',
      action: 'Open System Settings > Privacy & Security > Accessibility, add that app (your terminal, or the desktop app), then run the desktop check in /doctor.'
    }
  }
  return { state: 'ready' }
}

export interface DesktopPartOptions {
  root: () => string
  stateDir: string
  /** Replaced in tests. */
  binary?: () => DesktopBinaryResult
  run?: (args: readonly string[], options: RunOptions) => Promise<Envelope>
}

export interface DesktopStatus {
  available: boolean
  version: string | null
  reason: string | null
  permissions: SeenPermissions | null
  approvedApps: ReturnType<typeof readDesktopConfig>['approvedApps']
  alwaysAllow: boolean
}

const permission = (value: unknown): 'granted' | 'denied' | 'unknown' => {
  const state = (value as { state?: unknown } | null)?.state
  return state === 'granted' || state === 'denied' ? state : 'unknown'
}

/** Asks the program for its permission state (it never prompts) and remembers the answer. */
export async function desktopStatus(options: Pick<DesktopPartOptions, 'stateDir' | 'binary' | 'run'>, signal?: AbortSignal): Promise<DesktopStatus> {
  const binary = (options.binary ?? resolveDesktopBinary)()
  const config = readDesktopConfig(options.stateDir)
  if (!binary.ok) return { available: false, version: null, reason: `${binary.reason}${binary.action ? ` ${binary.action}` : ''}`, permissions: config.seen, approvedApps: config.approvedApps, alwaysAllow: config.alwaysAllow }
  const result = await (options.run ?? runDesktop)(['status'], { binary: binary.value, home: join(options.stateDir, 'desktop', 'home'), signal, timeoutMs: 10_000 })
  if (!result.ok) return { available: true, version: binary.value.version, reason: `${result.error!.code}: ${result.error!.message}`, permissions: config.seen, approvedApps: config.approvedApps, alwaysAllow: config.alwaysAllow }
  const permissions = (result.data as { permissions?: Record<string, unknown> } | null)?.permissions ?? {}
  const seen: SeenPermissions = { at: new Date().toISOString(), accessibility: permission(permissions.accessibility), screenRecording: permission(permissions.screen_recording) }
  const saved = recordPermissions(options.stateDir, seen)
  return { available: true, version: binary.value.version, reason: null, permissions: saved.seen, approvedApps: saved.approvedApps, alwaysAllow: saved.alwaysAllow }
}

/** A passive check: it asks the program only for `status`, which never prompts and acts on nothing. */
export function desktopDiagnostic(options: DesktopPartOptions): DoctorCheck {
  return {
    id: 'desktop', category: 'desktop', title: 'Desktop control', tools: DESKTOP_TOOL_NAMES,
    local: async (signal) => {
      const status = await desktopStatus(options, signal)
      if (!status.available) return { status: 'blocked', evidence: status.reason ?? 'agent-desktop is unavailable.', remedy: 'Reinstall the Harness with its optional dependencies.' }
      if (status.reason) return { status: 'fail', evidence: status.reason }
      if (status.permissions?.accessibility !== 'granted') {
        return { status: 'blocked', evidence: 'macOS has not allowed Accessibility for the app that runs the Harness.', remedy: 'In System Settings > Privacy & Security > Accessibility, add the app that launches the Harness (your terminal, or the desktop app), then check again.' }
      }
      const screen = status.permissions.screenRecording === 'granted' ? 'Screen Recording is allowed too.' : 'Screen Recording is not allowed, so desktop_screenshot will fail; reading windows and acting do not need it.'
      return { status: 'pass', evidence: `agent-desktop ${status.version} runs and Accessibility is allowed. ${screen} ${status.approvedApps.length} app${status.approvedApps.length === 1 ? ' is' : 's are'} approved. Reading or acting on an app is unverified until you use it.` }
    }
  }
}

export function desktopPart(options: DesktopPartOptions): WorldPart {
  const sessions = new Map<string, DesktopSession>()
  const binary = options.binary ?? resolveDesktopBinary
  return {
    plugin: DESKTOP_PLUGIN,
    diagnostics: () => [desktopDiagnostic(options)],
    tools(context: WorldContext) {
      // Off unless switched on for this caller, whatever the host filters.
      if (!attachments.attached(attachments.load(options.root()), [DESKTOP_PLUGIN.id], context.caller, DESKTOP_PLUGIN.switchable!.on)) return []
      if (!binary().ok) return []
      let session = sessions.get(context.sessionKey)
      if (!session) sessions.set(context.sessionKey, session = new DesktopSession())
      return desktopTools(context, { stateDir: options.stateDir, binary, run: options.run }, session)
    },
    release: async (sessionKey) => { sessions.delete(sessionKey) },
    close: async () => { sessions.clear() }
  }
}
