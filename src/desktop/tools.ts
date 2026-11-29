// The desktop tools. Each call needs a person present and an approved app; sensitive actions ask
// again; everything the program prints is another application's content and reaches the model
// marked untrusted. Refs are remembered per snapshot, so an action knows which app and element it
// is about before it runs, and the program itself refuses a ref whose snapshot is stale.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

import type { ToolResult, ToolSpec } from '../tools/types'
import { askForAction, classifyAction, redactTyped, SENSITIVE_FIELD } from '../world/actions'
import { untrusted } from '../world/untrusted'
import type { WorldContext } from '../world/world'
import { neverAllowed, parseApps, resolveApp, type DesktopApp } from './apps'
import type { DesktopBinaryResult } from './binary'
import { approveApp, readDesktopConfig, setAlwaysAllow } from './config'
import { DESKTOP_TOOLS } from './contracts'
import { runDesktop, type Envelope, type RunOptions } from './runner'
import type { PresenceKind } from '../presence/contracts'
import { PRESENCE_BLUE } from '../presence/palette'

const MAX_SNAPSHOTS = 20
const MAX_TEXT = 40_000
const MAX_IMAGE_BYTES = 6 * 1024 * 1024
const NAME_MAX = 200
const SUBMITS = /^(return|enter|cmd\+return|cmd\+enter|ctrl\+return|ctrl\+enter)$/i
const SECURE_ROLE = /secure|password/i
export const ALLOW_ONCE = 'Allow once'
export const ALWAYS_ALLOW = 'Always allow'
export const ALWAYS_ALLOW_ALL = 'Always allow all apps'
export const DENY = 'Deny'

interface Element {
  role: string
  name: string
}

interface Snapshot {
  bundleId: string
  appName: string
  elements: Map<string, Element>
}

/** What one live session remembers: the snapshots it took and the apps it was allowed for this reply. */
export class DesktopSession {
  readonly snapshots = new Map<string, Snapshot>()
  readonly allowedOnce = new Set<string>()
  /** Whether the program's cursor overlay was last switched on or off from here; null until it was. */
  overlay: boolean | null = null
  private readonly controllers = new Map<string, AbortController>()

  /** One signal per run, aborted when the run is interrupted; handlers are never removed, so register once. */
  signalFor(run: NonNullable<WorldContext['run']>): AbortSignal {
    let controller = this.controllers.get(run.runId)
    if (!controller) {
      controller = new AbortController()
      this.controllers.set(run.runId, controller)
      const own = controller
      run.onInterrupt(() => own.abort())
    }
    return controller.signal
  }

  remember(id: string, snapshot: Snapshot): void {
    this.snapshots.delete(id)
    this.snapshots.set(id, snapshot)
    while (this.snapshots.size > MAX_SNAPSHOTS) this.snapshots.delete(this.snapshots.keys().next().value!)
  }
}

export interface DesktopEnv {
  stateDir: string
  binary(): DesktopBinaryResult
  /** Replaced in tests. */
  run?: (args: readonly string[], options: RunOptions) => Promise<Envelope>
}

const oneLine = (value: unknown, max = NAME_MAX): string => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '')

interface Collected {
  ref: string
  role: string
  name: string
  value: string
  actions: string[]
  states: string[]
  depth: number
}

/** Every element with a ref in a result, in order, whatever its shape; the program's tree and its find results both qualify. */
export function collect(node: unknown, depth = 0, out: Collected[] = []): Collected[] {
  if (Array.isArray(node)) {
    for (const item of node) collect(item, depth, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  const record = node as Record<string, unknown>
  const isElement = typeof record.ref_id === 'string' || typeof record.role === 'string'
  if (isElement) {
    out.push({
      ref: typeof record.ref_id === 'string' ? record.ref_id : '',
      role: oneLine(record.role, 60) || 'element',
      name: oneLine(record.name),
      value: typeof record.value === 'string' ? oneLine(record.value) : '',
      actions: Array.isArray(record.available_actions) ? record.available_actions.filter((action): action is string => typeof action === 'string').slice(0, 6) : [],
      states: Array.isArray(record.states) ? record.states.filter((state): state is string => typeof state === 'string').slice(0, 6) : [],
      depth
    })
  }
  for (const [key, child] of Object.entries(record)) {
    if (child && typeof child === 'object' && key !== 'available_actions') collect(child, isElement ? depth + 1 : depth, out)
  }
  return out
}

const snapshotIdOf = (ref: string): string | null => /^@([A-Za-z0-9]+):e\d+$/.exec(ref)?.[1] ?? null
const secret = (element: Element): boolean => SECURE_ROLE.test(element.role) || SENSITIVE_FIELD.test(element.name)

function line(item: Collected): string {
  const value = item.value && !(SECURE_ROLE.test(item.role) || SENSITIVE_FIELD.test(item.name)) ? ` = "${item.value}"` : ''
  return `${'  '.repeat(Math.min(item.depth, 12))}${item.ref || '-'} ${item.role}${item.name ? ` "${item.name}"` : ''}${value}${item.actions.length ? ` [${item.actions.join(', ')}]` : ''}${item.states.length ? ` {${item.states.join(', ')}}` : ''}`
}

function bounded(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… cut at ${MAX_TEXT} characters. Use mode "skeleton" or a root ref to read less.` : text
}

function failureText(error: NonNullable<Envelope['error']>): string {
  const outcome = error.retry === 'safe' ? ' Nothing was done, so trying again is safe.' : error.delivery === 'not_delivered' ? ' Nothing was done.' : ' Its outcome is unknown: look again before repeating it.'
  const permission = error.code === 'PERM_DENIED' ? ' macOS has not allowed this for the app that runs the Harness. The person grants it in System Settings, Privacy & Security.' : ''
  const windows = error.code === 'AMBIGUOUS_TARGET' || error.code === 'WINDOW_NOT_FOUND' ? ' desktop_windows lists the app\'s windows; pass one as windowId.' : ''
  return `${error.code}: ${error.message}${error.suggestion ? ` ${error.suggestion}` : ''}${windows}${permission}${outcome}`
}

export function desktopTools(context: WorldContext, env: DesktopEnv, session: DesktopSession): ToolSpec[] {
  const run = env.run ?? runDesktop
  const home = join(env.stateDir, 'desktop', 'home')

  const presence = (): string | null => context.attended && !context.subagent && context.run ? null : 'Desktop control needs a person present to approve apps. It is not available in this run.'

  const exec = async (args: readonly string[], extra: { stdin?: string; timeoutMs?: number } = {}): Promise<Envelope | string> => {
    const binary = env.binary()
    if (!binary.ok) return `${binary.reason}${binary.action ? ` ${binary.action}` : ''}`
    return run(args, { binary: binary.value, home, signal: session.signalFor(context.run!), timeoutMs: extra.timeoutMs, ...(extra.stdin !== undefined ? { stdin: extra.stdin } : {}) })
  }

  const runningApps = async (): Promise<DesktopApp[] | string> => {
    const result = await exec(['list-apps'])
    if (typeof result === 'string') return result
    return result.ok ? parseApps(result.data) : failureText(result.error!)
  }

  /** Whether this app may be used now; asks the person once if it has not been approved. Null means go ahead. */
  const allow = async (bundleId: string, name: string): Promise<string | null> => {
    const never = neverAllowed(bundleId)
    if (never) return `${name} cannot be used by desktop control: ${never}. Do this another way or tell the person.`
    const config = readDesktopConfig(env.stateDir)
    if (config.alwaysAllow || session.allowedOnce.has(bundleId) || config.approvedApps.some((app) => app.bundleId === bundleId)) return null
    const answer = await context.run!.requestAnswer({
      summary: `Use ${name}`,
      question: `The agent wants to read and operate ${name} (${bundleId}) on this computer. It can see what is in its windows and click and type there. Sending, buying, deleting and account changes still ask you each time.`,
      options: [
        { label: ALLOW_ONCE, description: 'Only for this reply.', recommended: true },
        { label: ALWAYS_ALLOW, description: `Remember ${name} on this device. Remove it any time in the desktop settings.` },
        { label: ALWAYS_ALLOW_ALL, description: 'Allow this and any future apps on this device without asking.' },
        { label: DENY, description: 'Do not let the agent use this app.' }
      ],
      multiSelect: false,
      allowText: false
    })
    const choice = answer.selected[0] ?? DENY
    if (choice === ALWAYS_ALLOW) approveApp(env.stateDir, { bundleId, name })
    if (choice === ALWAYS_ALLOW_ALL) setAlwaysAllow(env.stateDir, true)
    if (choice === ALLOW_ONCE || choice === ALWAYS_ALLOW || choice === ALWAYS_ALLOW_ALL) {
      session.allowedOnce.add(bundleId)
      return null
    }
    return `The person did not allow ${name}. Do not ask again in this reply; carry on without it or say what you cannot do.`
  }

  const target = async (query: string): Promise<{ app: DesktopApp } | { refusal: string }> => {
    const apps = await runningApps()
    if (typeof apps === 'string') return { refusal: apps }
    const resolved = resolveApp(apps, query)
    if (!resolved.ok) return { refusal: resolved.reason }
    const refusal = await allow(resolved.app.bundleId, resolved.app.name)
    return refusal ? { refusal } : { app: resolved.app }
  }

  const remember = (data: unknown, app: DesktopApp): string => {
    const elements = collect(data).filter((item) => item.ref)
    const groups = new Map<string, Map<string, Element>>()
    for (const item of elements) {
      const id = snapshotIdOf(item.ref)
      if (!id) continue
      if (!groups.has(id)) groups.set(id, new Map())
      groups.get(id)!.set(item.ref, { role: item.role, name: item.name })
    }
    for (const [id, found] of groups) session.remember(id, { bundleId: app.bundleId, appName: app.name, elements: found })
    return bounded(collect(data).map(line).join('\n'))
  }

  /** The element a ref names, its app approved. Null element means the ref is not one this session took. */
  const resolveRef = async (ref: string): Promise<{ element: Element; snapshot: Snapshot } | string> => {
    const id = snapshotIdOf(ref)
    const snapshot = id ? session.snapshots.get(id) : undefined
    const element = snapshot?.elements.get(ref)
    if (!snapshot || !element) return `There is no ref ${ref} in a snapshot this session took. Take desktop_snapshot again and use a ref from it.`
    const refusal = await allow(snapshot.bundleId, snapshot.appName)
    return refusal ?? { element, snapshot }
  }

  const confirm = async (tool: string, found: { element: Element; snapshot: Snapshot }, ref: string, text: string): Promise<string | null> => {
    const verdict = classifyAction(`${found.element.name} ${text}`)
    if (!verdict) return null
    return askForAction({ run: context.run!, tool, target: `${found.element.role} “${found.element.name || ref}” in ${found.snapshot.appName}`, args: { ref }, reason: verdict.reason })
  }

  const guarded = (name: string, work: () => Promise<string | ToolResult>): Promise<string | ToolResult> => {
    const absent = presence()
    if (absent) return Promise.resolve(absent)
    return work().catch((error) => `${name} failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  const done = (result: Envelope | string, what: string): string => {
    if (typeof result === 'string') return result
    return result.ok ? untrusted(`${what}\nTake desktop_snapshot to see the app now.`) : failureText(result.error!)
  }

  /**
   * The program draws the agent's cursor itself: a click-through window with the cursor, a ripple,
   * an outline on the element and a caret after typing, in the presence blue. It never moves the
   * real pointer or takes focus. Switched to match the person's setting before an action.
   */
  const syncOverlay = async (wanted: boolean): Promise<void> => {
    if (session.overlay === wanted) return
    session.overlay = wanted
    const args = wanted ? ['cursor-overlay', 'enable', '--accent', PRESENCE_BLUE[500], '--fill', PRESENCE_BLUE[600], '--rim', PRESENCE_BLUE[900]] : ['cursor-overlay', 'disable']
    await exec(args, { timeoutMs: 5_000 }).catch(() => undefined)
  }

  /** Runs one action and says what it does, for the person watching: its kind, its element and that element's frame. */
  const acting = async (kind: PresenceKind, found: { element: Element; snapshot: Snapshot } | { app: DesktopApp }, ref: string, args: readonly string[], extra: { stdin?: string; timeoutMs?: number }, what: string): Promise<string> => {
    const sink = context.presence
    if (!sink) return done(await exec(args, extra), what)
    const label = 'element' in found ? `${found.element.role} “${found.element.name || ref}”` : ref
    const where = 'element' in found ? found.snapshot.appName : found.app.name
    await syncOverlay(sink.enabled('desktop'))
    const end = sink.begin({ sessionId: context.sessionKey, runId: context.run?.runId ?? null, surface: 'desktop', kind, label, where })
    let result: Envelope | string | null = null
    try {
      result = await exec(args, extra)
      return done(result, what)
    } finally {
      end(result !== null && typeof result !== 'string' && result.ok)
    }
  }

  const handlers: Record<string, (input: Record<string, unknown>) => Promise<string | ToolResult>> = {
    desktop_apps: async () => {
      const apps = await runningApps()
      return typeof apps === 'string' ? apps : untrusted(apps.map((app) => `${app.bundleId}  ${app.name}`).join('\n') || 'No apps are running.')
    },
    desktop_windows: async (input) => {
      const found = await target(String(input.app ?? ''))
      if ('refusal' in found) return found.refusal
      const result = await exec(['list-windows', '--app', found.app.bundleId], { timeoutMs: 15_000 })
      if (typeof result === 'string') return result
      if (!result.ok) return failureText(result.error!)
      const windows = Array.isArray(result.data) ? result.data as Record<string, unknown>[] : []
      const rows = windows.flatMap((window) => typeof window.id === 'string' ? [`${window.id}  “${oneLine(window.title)}”${window.is_focused === true ? '  focused' : ''}${window.minimized === true ? '  minimized' : ''}${window.visible === false ? '  hidden' : ''}`] : [])
      return untrusted(rows.length ? rows.join('\n') : `${found.app.name} has no windows.`)
    },
    desktop_snapshot: async (input) => {
      const found = await target(String(input.app ?? ''))
      if ('refusal' in found) return found.refusal
      const args = ['snapshot', '--app', found.app.bundleId, '--compact']
      const mode = input.mode === 'full' || input.mode === 'skeleton' ? input.mode : 'interactive'
      if (mode === 'interactive') args.push('-i')
      if (mode === 'skeleton') args.push('--skeleton')
      if (typeof input.root === 'string') args.push('--root', input.root)
      if (typeof input.windowId === 'string') args.push('--window-id', input.windowId)
      if (typeof input.maxDepth === 'number') args.push('--max-depth', String(Math.trunc(input.maxDepth)))
      const result = await exec(args, { timeoutMs: 20_000 })
      if (typeof result === 'string') return result
      if (!result.ok) return failureText(result.error!)
      const data = result.data as { snapshot_id?: unknown; complete?: unknown; ref_count?: unknown } | null
      const header = `${found.app.name} (${found.app.bundleId}) snapshot ${String(data?.snapshot_id ?? '?')}, ${String(data?.ref_count ?? '?')} refs${data?.complete === false ? ', incomplete (use a root ref to read part)' : ''}`
      return untrusted(`${header}\n${remember(result.data, found.app)}`)
    },
    desktop_find: async (input) => {
      if (!input.role && !input.name && !input.text) return 'Give at least one of role, name or text to search for.'
      const found = await target(String(input.app ?? ''))
      if ('refusal' in found) return found.refusal
      const args = ['find', '--app', found.app.bundleId]
      for (const key of ['role', 'name', 'text'] as const) if (typeof input[key] === 'string') args.push(`--${key}`, input[key] as string)
      if (input.exact === true) args.push('--exact')
      args.push('--limit', String(typeof input.limit === 'number' ? Math.min(50, Math.max(1, Math.trunc(input.limit))) : 20))
      const result = await exec(args, { timeoutMs: 20_000 })
      if (typeof result === 'string') return result
      if (!result.ok) return failureText(result.error!)
      const text = remember(result.data, found.app)
      return untrusted(text || 'Nothing matched.')
    },
    desktop_screenshot: async (input) => {
      const found = await target(String(input.app ?? ''))
      if ('refusal' in found) return found.refusal
      const dir = join(env.stateDir, 'desktop', 'shots')
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const path = join(dir, `${randomUUID()}.png`)
      const args = ['screenshot', '--app', found.app.bundleId, ...(typeof input.windowId === 'string' ? ['--window-id', input.windowId] : []), path]
      try {
        const result = await exec(args, { timeoutMs: 20_000 })
        if (typeof result === 'string') return result
        if (!result.ok) return failureText(result.error!)
        if (statSync(path).size > MAX_IMAGE_BYTES) return 'The screenshot is too large to send. Read the window with desktop_snapshot instead.'
        return { text: untrusted(`Screenshot of ${found.app.name}.`), image: { data: readFileSync(path).toString('base64'), mimeType: 'image/png' } }
      } finally {
        rmSync(path, { force: true })
      }
    },
    desktop_wait: async (input) => {
      const found = await target(String(input.app ?? ''))
      if ('refusal' in found) return found.refusal
      const modes = ['element', 'text', 'window', 'ms'].filter((key) => input[key] !== undefined)
      if (modes.length !== 1) return 'Give exactly one of element, text, window or ms.'
      const timeout = typeof input.timeoutMs === 'number' ? Math.min(30_000, Math.max(100, Math.trunc(input.timeoutMs))) : 10_000
      const args = ['wait', '--app', found.app.bundleId]
      if (typeof input.element === 'string') {
        const id = snapshotIdOf(input.element)
        if (!id || session.snapshots.get(id)?.bundleId !== found.app.bundleId) return `${input.element} is not a ref of ${found.app.name} from a snapshot this session took.`
        args.push('--element', input.element, '--predicate', 'actionable')
      } else if (typeof input.text === 'string') args.push('--text', input.text)
      else if (typeof input.window === 'string') args.push('--window', input.window)
      else args.splice(1, 2, String(Math.min(10_000, Math.max(1, Math.trunc(Number(input.ms))))))
      if (input.ms === undefined) args.push('--timeout', String(timeout))
      return done(await exec(args, { timeoutMs: timeout + 5000 }), `Waited in ${found.app.name}.`)
    },
    desktop_click: async (input) => {
      const ref = String(input.ref ?? '')
      const found = await resolveRef(ref)
      if (typeof found === 'string') return found
      const refusal = await confirm('desktop_click', found, ref, '')
      if (refusal) return refusal
      return acting('click', found, ref, ['click', ref], {}, `Clicked ${found.element.role} “${found.element.name || ref}” in ${found.snapshot.appName}.`)
    },
    desktop_type: async (input) => {
      const ref = String(input.ref ?? '')
      const text = typeof input.text === 'string' ? input.text : ''
      const found = await resolveRef(ref)
      if (typeof found === 'string') return found
      if (secret(found.element)) return `${found.element.name || 'This field'} holds something the person types themselves. Ask them to, then carry on.`
      const refusal = await confirm('desktop_type', found, ref, '')
      if (refusal) return refusal
      return acting('type', found, ref, ['type', ref, '--stdin'], { stdin: text, timeoutMs: 30_000 }, `Typed ${redactTyped(text)} into ${found.element.role} “${found.element.name || ref}” in ${found.snapshot.appName}.`)
    },
    desktop_set_value: async (input) => {
      const ref = String(input.ref ?? '')
      const value = typeof input.value === 'string' ? input.value : ''
      const found = await resolveRef(ref)
      if (typeof found === 'string') return found
      if (secret(found.element)) return `${found.element.name || 'This field'} holds something the person types themselves. Ask them to, then carry on.`
      const refusal = await confirm('desktop_set_value', found, ref, '')
      if (refusal) return refusal
      return acting('type', found, ref, ['set-value', ref, '--stdin'], { stdin: value, timeoutMs: 30_000 }, `Set ${found.element.role} “${found.element.name || ref}” in ${found.snapshot.appName} (${redactTyped(value)}).`)
    },
    desktop_select: async (input) => {
      const ref = String(input.ref ?? '')
      const option = oneLine(input.option)
      const found = await resolveRef(ref)
      if (typeof found === 'string') return found
      const refusal = await confirm('desktop_select', found, ref, option)
      if (refusal) return refusal
      return acting('select', found, ref, ['select', ref, option], {}, `Chose “${option}” in ${found.element.role} “${found.element.name || ref}” of ${found.snapshot.appName}.`)
    },
    desktop_toggle: async (input) => {
      const ref = String(input.ref ?? '')
      const found = await resolveRef(ref)
      if (typeof found === 'string') return found
      const refusal = await confirm('desktop_toggle', found, ref, '')
      if (refusal) return refusal
      return acting('toggle', found, ref, ['toggle', ref], {}, `Toggled ${found.element.role} “${found.element.name || ref}” in ${found.snapshot.appName}.`)
    },
    desktop_scroll: async (input) => {
      const ref = String(input.ref ?? '')
      const found = await resolveRef(ref)
      if (typeof found === 'string') return found
      const direction = ['up', 'down', 'left', 'right'].includes(String(input.direction)) ? String(input.direction) : 'down'
      const amount = typeof input.amount === 'number' ? Math.min(20, Math.max(1, Math.trunc(input.amount))) : 3
      return acting('scroll', found, ref, ['scroll', ref, '--direction', direction, '--amount', String(amount)], {}, `Scrolled ${direction} in ${found.snapshot.appName}.`)
    },
    desktop_press: async (input) => {
      const keys = oneLine(input.keys, 40)
      if (!/^[A-Za-z0-9]+(\+[A-Za-z0-9]+){0,3}$/.test(keys)) return 'Name keys like return, escape, tab or cmd+c.'
      const found = await target(String(input.app ?? ''))
      if ('refusal' in found) return found.refusal
      if (SUBMITS.test(keys)) {
        const refusal = await askForAction({ run: context.run!, tool: 'desktop_press', target: `the ${keys} key in ${found.app.name}`, args: { app: found.app.bundleId, keys }, reason: 'submit what is focused' })
        if (refusal) return refusal
      }
      return acting('press', found, keys, ['press', keys, '--app', found.app.bundleId], {}, `Pressed ${keys} in ${found.app.name}.`)
    }
  }

  return DESKTOP_TOOLS.map((tool) => ({
    name: tool.name,
    label: tool.label,
    description: tool.description,
    parameters: (Type) => Type.Unsafe(tool.inputSchema),
    // Never readOnly or planModeSafe: reading another app's window needs the person's approval.
    execute: (input) => guarded(tool.name, () => handlers[tool.name](input))
  }))
}

