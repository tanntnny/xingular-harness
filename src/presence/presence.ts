// The one place presence cues are made. World tools say what they are about to do and what they
// did; this turns that into a notice when the person wants that surface shown.
import type { Bus } from '../core/bus'
import { readPresenceConfig, writePresenceConfig } from './config'
import { presenceLabel, type PresenceConfig, type PresenceCue, type PresenceKind, type PresenceSurface, type PresenceTarget } from './contracts'

export interface PresenceAction {
  sessionId: string
  runId: string | null
  surface: PresenceSurface
  kind: PresenceKind
  label: string
  where: string
  target?: PresenceTarget
}

/** What a world tool is given: say an action started, and get back what says it ended. */
export interface PresenceSink {
  /** Whether a surface's effects are on now; the browser overlay reads it before it draws. */
  enabled(surface: PresenceSurface): boolean
  begin(action: PresenceAction): (ok: boolean) => void
}

export class Presence implements PresenceSink {
  constructor(private readonly options: { stateDir: string; bus: Bus }) {}

  config(): PresenceConfig {
    return readPresenceConfig(this.options.stateDir)
  }

  configure(change: Record<string, unknown>): PresenceConfig {
    const next = writePresenceConfig(this.options.stateDir, change)
    this.options.bus.emit({ type: 'presence.changed', config: next })
    return next
  }

  enabled(surface: PresenceSurface): boolean {
    return this.config()[surface]
  }

  begin(action: PresenceAction): (ok: boolean) => void {
    // A cue for a surface that is off still goes out when the terminal wants its line: the terminal
    // and the overlays are switched separately.
    const config = this.config()
    if (!config[action.surface] && !config.terminal) return () => undefined
    const cue: PresenceCue = {
      type: 'presence.cue',
      sessionId: action.sessionId,
      runId: action.runId,
      surface: action.surface,
      phase: 'start',
      kind: action.kind,
      label: presenceLabel(action.label),
      where: presenceLabel(action.where),
      ...(action.target ? { target: action.target } : {})
    }
    this.options.bus.emit({ ...cue })
    let ended = false
    return (ok) => {
      if (ended) return
      ended = true
      this.options.bus.emit({ ...cue, phase: 'end', ok })
    }
  }
}

/** For tests and hosts without a bus: nothing is shown. */
export const NO_PRESENCE: PresenceSink = { enabled: () => false, begin: () => () => undefined }

/** A page address as the place a cue names: its host, else the address cut short. */
export function presenceWhere(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.host || parsed.protocol.replace(/:$/u, '')
  } catch {
    return url.slice(0, 60)
  }
}

/** A snapshot line (`button "Sign in" [ref=e4]`) as the words a person reads: `button “Sign in”`. */
export function presenceTargetLabel(line: string): string {
  const cleaned = line.replace(/\s*\[(?:ref|level|cursor|active|checked|expanded|selected|disabled)[^\]]*\]/giu, '').trim()
  const match = /^([a-z]+)\s+"((?:[^"\\]|\\.)*)"/iu.exec(cleaned)
  if (!match) return cleaned
  let name = match[2]
  try {
    name = JSON.parse(`"${match[2]}"`) as string
  } catch {
    // keep the raw text
  }
  return `${match[1]} “${name}”`
}
