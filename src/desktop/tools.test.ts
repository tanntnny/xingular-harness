import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import * as attachments from '../plugins/attachments'
import type { ActiveRun, ApprovalInput, QuestionInput } from '../sessions/registry'
import { UNTRUSTED_NOTICE } from '../world/untrusted'
import type { WorldContext } from '../world/world'
import type { DesktopBinaryResult } from './binary'
import { readDesktopConfig, approveApp, setAlwaysAllow } from './config'
import { DESKTOP_TOOLS } from './contracts'
import { DESKTOP_PLUGIN, desktopPart } from './part'
import type { Envelope } from './runner'
import { ALLOW_ONCE, ALWAYS_ALLOW, ALWAYS_ALLOW_ALL, DENY, DesktopSession, desktopTools } from './tools'

const BINARY: DesktopBinaryResult = { ok: true, value: { binary: '/fake/agent-desktop', helper: '/fake/helper', version: '1.2.0' } }
const APPS = { apps: [
  { bundle_id: 'com.apple.TextEdit', name: 'TextEdit', pid: 11 },
  { bundle_id: 'com.apple.Terminal', name: 'Terminal', pid: 12 },
  { bundle_id: 'com.example.Mail', name: 'Mail', pid: 13 }
] }
const tree = (id: string) => ({ app: 'TextEdit', complete: true, ref_count: 4, snapshot_id: id, tree: { role: 'window', name: 'Untitled', children: [
  { ref_id: `@${id}:e1`, role: 'textfield', name: 'Body', value: 'hello', available_actions: ['SetValue'] },
  { ref_id: `@${id}:e2`, role: 'button', name: 'Save', available_actions: ['Click'] },
  { ref_id: `@${id}:e3`, role: 'button', name: 'Send', available_actions: ['Click'] },
  { ref_id: `@${id}:e4`, role: 'securetextfield', name: 'Password', value: 'hunter2', available_actions: ['SetValue'] }
] } })
const ok = (data: unknown): Envelope => ({ ok: true, command: 'x', data, error: null })

function setup(options: { stateDir?: string; answers?: string[]; approve?: boolean; context?: Partial<WorldContext>; respond?: (args: readonly string[]) => Envelope } = {}) {
  const stateDir = options.stateDir ?? mkdtempSync(join(tmpdir(), 'desktop-tools-'))
  const calls: { args: string[]; stdin?: string }[] = []
  const questions: QuestionInput[] = []
  const approvals: ApprovalInput[] = []
  const answers = [...(options.answers ?? [])]
  const runHandle = {
    runId: 'r1', sessionId: 's1', onInterrupt: () => undefined,
    requestAnswer: async (question: QuestionInput) => { questions.push(question); return { selected: [answers.shift() ?? DENY] } },
    requestApproval: async (approval: ApprovalInput) => { approvals.push(approval); return options.approve === false ? 'denied' as const : 'approved' as const }
  } as unknown as ActiveRun
  const context: WorldContext = { run: runHandle, caller: {}, attended: true, subagent: false, sessionKey: 's1', cwd: stateDir, ...options.context }
  const session = new DesktopSession()
  const respond = options.respond ?? ((args: readonly string[]) => args[0] === 'list-apps' ? ok(APPS) : args[0] === 'snapshot' ? ok(tree('s1a')) : ok({ done: true }))
  const tools = desktopTools(context, { stateDir, binary: () => BINARY, run: async (args, runOptions) => { calls.push({ args: [...args], stdin: runOptions.stdin }); return respond(args) } }, session)
  const call = (name: string, input: Record<string, unknown>) => tools.find((tool) => tool.name === name)!.execute(input)
  const text = async (name: string, input: Record<string, unknown>): Promise<string> => { const result = await call(name, input); return typeof result === 'string' ? result : result.text }
  const acted = () => calls.filter((entry) => !['list-apps', 'snapshot', 'find'].includes(entry.args[0]))
  return { stateDir, calls, questions, approvals, text, call, tools, session, acted }
}

describe('the desktop plugin', () => {
  it('is off, optional and sensitive, and names every tool', () => {
    expect(DESKTOP_PLUGIN.switchable).toEqual({ on: false })
    expect(DESKTOP_PLUGIN.optional).toMatchObject({ risk: 'sensitive', enable: { kind: 'attach' } })
    expect(DESKTOP_PLUGIN.tools!.map((tool) => tool.name)).toEqual(DESKTOP_TOOLS.map((tool) => tool.name))
  })

  it('offers nothing until a person switches it on, even where no switch is applied', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'desktop-part-'))
    const context: WorldContext = { run: null, caller: {}, attended: true, subagent: false, sessionKey: 'k', cwd: '/' }
    const part = desktopPart({ root: () => stateDir, stateDir, binary: () => BINARY })
    expect(part.tools(context)).toEqual([])
    const choices = attachments.load(stateDir)
    attachments.set(choices, ['desktop'], {}, true, false)
    attachments.save(stateDir, choices)
    expect(part.tools(context).map((tool) => tool.name)).toEqual(DESKTOP_TOOLS.map((tool) => tool.name))
  })

  it('offers nothing when the program is unavailable', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'desktop-part-'))
    const choices = attachments.load(stateDir)
    attachments.set(choices, ['desktop'], {}, true, false)
    attachments.save(stateDir, choices)
    const part = desktopPart({ root: () => stateDir, stateDir, binary: () => ({ ok: false, reason: 'missing' }) })
    expect(part.tools({ run: null, caller: {}, attended: true, subagent: false, sessionKey: 'k', cwd: '/' })).toEqual([])
  })

  it('is never plan-safe or read-only: reading another app needs the person', () => {
    for (const tool of setup().tools) {
      expect(tool.readOnly, tool.name).toBeUndefined()
      expect(tool.planModeSafe, tool.name).toBeUndefined()
    }
  })
})

describe('who may use it', () => {
  it('runs nothing for a run with nobody present, or for a child run', async () => {
    for (const context of [{ attended: false }, { subagent: true }, { run: null }]) {
      const { text, calls } = setup({ context })
      expect(await text('desktop_apps', {})).toContain('needs a person present')
      expect(calls).toEqual([])
    }
  })
})

describe('approving an app', () => {
  it('asks once for an app nobody approved, and does nothing if the person denies', async () => {
    const { text, questions, acted, calls } = setup({ answers: [DENY] })
    expect(await text('desktop_snapshot', { app: 'TextEdit' })).toContain('did not allow TextEdit')
    expect(questions).toHaveLength(1)
    expect(questions[0].allowText).toBe(false)
    expect(questions[0].options.map((option) => option.label)).toEqual([ALLOW_ONCE, ALWAYS_ALLOW, ALWAYS_ALLOW_ALL, DENY])
    expect(calls.map((entry) => entry.args[0])).toEqual(['list-apps'])
    expect(acted()).toEqual([])
  })

  it('allows an app for the rest of the reply after one yes', async () => {
    const { text, questions, calls } = setup({ answers: [ALLOW_ONCE] })
    await text('desktop_snapshot', { app: 'com.apple.TextEdit' })
    await text('desktop_snapshot', { app: 'TextEdit' })
    expect(questions).toHaveLength(1)
    expect(calls.filter((entry) => entry.args[0] === 'snapshot')).toHaveLength(2)
  })

  it('remembers Always allow on this device, by bundle id', async () => {
    const first = setup({ answers: [ALWAYS_ALLOW] })
    await first.text('desktop_snapshot', { app: 'TextEdit' })
    expect(readDesktopConfig(first.stateDir).approvedApps.map((app) => app.bundleId)).toEqual(['com.apple.TextEdit'])
    // A new session on the same device does not ask again.
    const second = setup()
    approveApp(second.stateDir, { bundleId: 'com.apple.TextEdit', name: 'TextEdit' })
    await second.text('desktop_snapshot', { app: 'TextEdit' })
    expect(second.questions).toHaveLength(0)
  })

  it('always allows all apps when configured, but still blocks neverAllowed apps and confirms actions', async () => {
    const env = setup()
    setAlwaysAllow(env.stateDir, true)
    // Accessing an unapproved app asks no questions and succeeds.
    await env.text('desktop_snapshot', { app: 'TextEdit' })
    expect(env.questions).toHaveLength(0)

    // Accessing a second unapproved app also asks no questions.
    await env.text('desktop_snapshot', { app: 'Mail' })
    expect(env.questions).toHaveLength(0)

    // A forbidden app is still blocked without questions.
    expect(await env.text('desktop_snapshot', { app: 'Terminal' })).toContain('terminal runs commands')
    expect(env.questions).toHaveLength(0)

    // Consequential actions still ask for confirmation.
    const sendResult = await env.text('desktop_click', { ref: '@s1a:e3' })
    expect(sendResult).toContain('Clicked button “Send”')
    expect(env.approvals).toHaveLength(1)
  })

  it('remembers Always allow all apps from the question card', async () => {
    const env = setup({ answers: [ALWAYS_ALLOW_ALL] })
    await env.text('desktop_snapshot', { app: 'TextEdit' })
    expect(readDesktopConfig(env.stateDir).alwaysAllow).toBe(true)

    // Subsequent app in a new session sharing stateDir needs no questions.
    const second = setup({ stateDir: env.stateDir })
    await second.text('desktop_snapshot', { app: 'Mail' })
    expect(second.questions).toHaveLength(0)
  })

  it('never asks about a terminal or system app, and does nothing to it', async () => {
    const { text, questions, acted } = setup({ answers: [ALWAYS_ALLOW] })
    expect(await text('desktop_snapshot', { app: 'Terminal' })).toContain('terminal runs commands')
    expect(questions).toHaveLength(0)
    expect(acted()).toEqual([])
  })

  it('uses the bundle id for the program, not the name the model typed', async () => {
    const { text, calls } = setup({ answers: [ALLOW_ONCE] })
    await text('desktop_snapshot', { app: 'textedit' })
    const snapshot = calls.find((entry) => entry.args[0] === 'snapshot')!.args
    expect(snapshot.slice(0, 3)).toEqual(['snapshot', '--app', 'com.apple.TextEdit'])
  })

  it('refuses an app that is not running, or ambiguous, without asking', async () => {
    const { text, questions } = setup({ answers: [ALLOW_ONCE] })
    expect(await text('desktop_snapshot', { app: 'Nope' })).toContain('No running app')
    expect(questions).toHaveLength(0)
  })

  it('checks the app again when it acts, so a ref cannot outlive the approval', async () => {
    // A snapshot taken earlier, then the app is approved no more and this reply never allowed it.
    const { text, stateDir, questions, session, calls } = setup({ answers: [DENY] })
    session.remember('s1a', { bundleId: 'com.example.Mail', appName: 'Mail', elements: new Map([['@s1a:e2', { role: 'button', name: 'Save' }]]) })
    writeFileSync(join(stateDir, 'desktop.json'), JSON.stringify({ approvedApps: [] }))
    expect(await text('desktop_click', { ref: '@s1a:e2' })).toContain('did not allow Mail')
    expect(questions).toHaveLength(1)
    expect(calls).toEqual([])
  })
})

describe('reading', () => {
  it('shows refs and marks everything untrusted', async () => {
    const { text } = setup({ answers: [ALLOW_ONCE] })
    const result = await text('desktop_snapshot', { app: 'TextEdit' })
    expect(result.startsWith(UNTRUSTED_NOTICE)).toBe(true)
    expect(result).toContain('@s1a:e2 button "Save" [Click]')
    expect(result).toContain('@s1a:e1 textfield "Body" = "hello"')
    expect(await text('desktop_apps', {})).toContain(UNTRUSTED_NOTICE)
  })

  it('never shows the value of a password field', async () => {
    const { text } = setup({ answers: [ALLOW_ONCE] })
    const result = await text('desktop_snapshot', { app: 'TextEdit' })
    expect(result).toContain('securetextfield "Password"')
    expect(result).not.toContain('hunter2')
  })

  it('passes the chosen mode, root and window to the program', async () => {
    const { text, calls } = setup({ answers: [ALLOW_ONCE] })
    await text('desktop_snapshot', { app: 'TextEdit', mode: 'skeleton', root: '@s1a:e1', windowId: 'w1', maxDepth: 3 })
    expect(calls.find((entry) => entry.args[0] === 'snapshot')!.args).toEqual(['snapshot', '--app', 'com.apple.TextEdit', '--compact', '--skeleton', '--root', '@s1a:e1', '--window-id', 'w1', '--max-depth', '3'])
  })

  it('needs something to search for', async () => {
    const { text, calls } = setup()
    expect(await text('desktop_find', { app: 'TextEdit' })).toContain('at least one')
    expect(calls).toEqual([])
  })

  it('cuts a very large tree and says how to read less', async () => {
    const big = { snapshot_id: 'sbig', ref_count: 9000, complete: true, tree: { children: Array.from({ length: 2000 }, (_, i) => ({ ref_id: `@sbig:e${i}`, role: 'button', name: `Item number ${i} with a long enough name to fill the page`, available_actions: ['Click'] })) } }
    const { text } = setup({ answers: [ALLOW_ONCE], respond: (args) => args[0] === 'list-apps' ? ok(APPS) : ok(big) })
    const result = await text('desktop_snapshot', { app: 'TextEdit' })
    expect(result).toContain('skeleton')
    expect(result.length).toBeLessThan(41_500)
  })
})

describe('windows', () => {
  const windows = { data: [{ id: 'w-1', title: 'Untitled', is_focused: true, minimized: false, visible: true }, { id: 'w-2', title: 'TextEdit', is_focused: false, minimized: true, visible: false }, { title: 'no id' }] }
  const respond = (args: readonly string[]) => args[0] === 'list-apps' ? ok(APPS) : args[0] === 'list-windows' ? ok(windows.data) : ok(tree('s1a'))

  it('lists an app\'s windows by id, untrusted, and asks for approval first', async () => {
    const { text, calls, questions } = setup({ answers: [ALLOW_ONCE], respond })
    const result = await text('desktop_windows', { app: 'TextEdit' })
    expect(questions).toHaveLength(1)
    expect(result.startsWith(UNTRUSTED_NOTICE)).toBe(true)
    expect(result).toContain('w-1  “Untitled”  focused')
    expect(result).toContain('w-2  “TextEdit”  minimized  hidden')
    expect(result).not.toContain('no id')
    expect(calls.at(-1)!.args).toEqual(['list-windows', '--app', 'com.apple.TextEdit'])
  })

  it('points an ambiguous target at the window list', async () => {
    const ambiguous: Envelope = { ok: false, command: 'snapshot', data: null, error: { code: 'AMBIGUOUS_TARGET', message: 'More than one window matches the target', retry: 'safe', delivery: 'not_delivered' } }
    const { text } = setup({ answers: [ALLOW_ONCE], respond: (args) => args[0] === 'list-apps' ? ok(APPS) : ambiguous })
    expect(await text('desktop_snapshot', { app: 'TextEdit' })).toContain('desktop_windows lists')
  })

  it('shows element states, so a disabled or off-screen element is visible', async () => {
    const withStates = { snapshot_id: 'sst', ref_count: 1, complete: true, tree: { children: [{ ref_id: '@sst:e1', role: 'button', name: 'Save', available_actions: ['Click'], states: ['disabled', 'offscreen'] }] } }
    const { text } = setup({ answers: [ALLOW_ONCE], respond: (args) => args[0] === 'list-apps' ? ok(APPS) : ok(withStates) })
    expect(await text('desktop_snapshot', { app: 'TextEdit' })).toContain('@sst:e1 button "Save" [Click] {disabled, offscreen}')
  })
})

describe('acting', () => {
  it('refuses a ref no snapshot of this session produced', async () => {
    const { text, calls } = setup()
    expect(await text('desktop_click', { ref: '@sforged:e1' })).toContain('no ref @sforged:e1')
    expect(calls).toEqual([])
  })

  it('clicks an ordinary element without further questions', async () => {
    const { text, calls, approvals } = setup({ answers: [ALLOW_ONCE] })
    await text('desktop_snapshot', { app: 'TextEdit' })
    const result = await text('desktop_click', { ref: '@s1a:e2' })
    expect(result).toContain('Clicked button “Save” in TextEdit')
    expect(result.startsWith(UNTRUSTED_NOTICE)).toBe(true)
    expect(calls.at(-1)!.args).toEqual(['click', '@s1a:e2'])
    expect(approvals).toEqual([])
  })

  it('asks the person, never a standing approval, before a send, and does nothing if they say no', async () => {
    const { text, calls, approvals } = setup({ answers: [ALLOW_ONCE], approve: false })
    await text('desktop_snapshot', { app: 'TextEdit' })
    const result = await text('desktop_click', { ref: '@s1a:e3' })
    expect(result).toContain('The user denied')
    expect(approvals).toHaveLength(1)
    expect(approvals[0]).toMatchObject({ target: 'desktop_click', rememberable: false, standing: 'none' })
    expect(calls.some((entry) => entry.args[0] === 'click')).toBe(false)
  })

  it('goes ahead with a send once the person approves', async () => {
    const { text, calls, approvals } = setup({ answers: [ALLOW_ONCE], approve: true })
    await text('desktop_snapshot', { app: 'TextEdit' })
    await text('desktop_click', { ref: '@s1a:e3' })
    expect(approvals[0].action).toContain('send a message')
    expect(calls.at(-1)!.args).toEqual(['click', '@s1a:e3'])
  })

  it('sends typed text on standard input, keeps it out of the arguments, and does not echo it', async () => {
    const { text, calls } = setup({ answers: [ALLOW_ONCE] })
    await text('desktop_snapshot', { app: 'TextEdit' })
    const result = await text('desktop_type', { ref: '@s1a:e1', text: 'my private note' })
    const typed = calls.at(-1)!
    expect(typed.args).toEqual(['type', '@s1a:e1', '--stdin'])
    expect(typed.stdin).toBe('my private note')
    expect(result).not.toContain('my private note')
    expect(result).toContain('[15 characters]')
  })

  it('does not type into a password field, however it is asked', async () => {
    const { text, calls } = setup({ answers: [ALLOW_ONCE] })
    await text('desktop_snapshot', { app: 'TextEdit' })
    expect(await text('desktop_type', { ref: '@s1a:e4', text: 'x' })).toContain('types themselves')
    expect(await text('desktop_set_value', { ref: '@s1a:e4', value: 'x' })).toContain('types themselves')
    expect(calls.some((entry) => entry.args[0] === 'type' || entry.args[0] === 'set-value')).toBe(false)
  })

  it('asks before Return, which usually submits, and not before Escape', async () => {
    const { text, approvals, calls } = setup({ answers: [ALLOW_ONCE] })
    await text('desktop_press', { app: 'TextEdit', keys: 'escape' })
    expect(approvals).toHaveLength(0)
    await text('desktop_press', { app: 'TextEdit', keys: 'return' })
    expect(approvals).toHaveLength(1)
    expect(calls.at(-1)!.args).toEqual(['press', 'return', '--app', 'com.apple.TextEdit'])
  })

  it('rejects key names that are not key combinations', async () => {
    const { text, calls } = setup({ answers: [ALLOW_ONCE] })
    expect(await text('desktop_press', { app: 'TextEdit', keys: 'cmd+q; rm -rf' })).toContain('Name keys')
    expect(calls).toEqual([])
  })

  it('never passes a flag that widens what a command may do', async () => {
    const { text, calls } = setup({ answers: [ALLOW_ONCE], approve: true })
    await text('desktop_snapshot', { app: 'TextEdit' })
    await text('desktop_click', { ref: '@s1a:e2' })
    await text('desktop_type', { ref: '@s1a:e1', text: 'a' })
    await text('desktop_press', { app: 'TextEdit', keys: 'cmd+q' })
    await text('desktop_scroll', { ref: '@s1a:e1', direction: 'down', amount: 99 })
    const flags = calls.flatMap((entry) => entry.args).filter((arg) => arg.startsWith('--'))
    for (const banned of ['--headed', '--force', '--session', '--trace', '--debug', '--screenshots']) expect(flags).not.toContain(banned)
    expect(calls.at(-1)!.args).toEqual(['scroll', '@s1a:e1', '--direction', 'down', '--amount', '20'])
  })
})

describe('when the program reports a problem', () => {
  const fail = (retry: string, delivery: string): Envelope => ({ ok: false, command: 'click', data: null, error: { code: 'STALE_REF', message: 'The ref is old.', suggestion: 'Snapshot again.', retry, delivery } })

  it('says a safe failure did nothing, and an uncertain one has an unknown outcome', async () => {
    const safe = setup({ answers: [ALLOW_ONCE], respond: (args) => args[0] === 'click' ? fail('safe', 'not_delivered') : args[0] === 'list-apps' ? ok(APPS) : ok(tree('s1a')) })
    await safe.text('desktop_snapshot', { app: 'TextEdit' })
    expect(await safe.text('desktop_click', { ref: '@s1a:e2' })).toContain('trying again is safe')
    const unsure = setup({ answers: [ALLOW_ONCE], respond: (args) => args[0] === 'click' ? fail('unknown', 'delivery_uncertain') : args[0] === 'list-apps' ? ok(APPS) : ok(tree('s1a')) })
    await unsure.text('desktop_snapshot', { app: 'TextEdit' })
    expect(await unsure.text('desktop_click', { ref: '@s1a:e2' })).toContain('outcome is unknown')
  })

  it('explains a permission failure in terms of the app that runs the Harness', async () => {
    const denied: Envelope = { ok: false, command: 'snapshot', data: null, error: { code: 'PERM_DENIED', message: 'Accessibility is not allowed.', retry: 'safe', delivery: 'not_delivered' } }
    const { text } = setup({ answers: [ALLOW_ONCE], respond: (args) => args[0] === 'list-apps' ? ok(APPS) : denied })
    expect(await text('desktop_snapshot', { app: 'TextEdit' })).toContain('app that runs the Harness')
  })
})

describe('desktop presence', () => {
  const sink = (enabled = true) => {
    const cues: Record<string, unknown>[] = []
    let on = enabled
    const presence = { enabled: () => on, begin: (action: Record<string, unknown>) => { cues.push({ ...action, phase: 'start' }); return (ok: boolean) => { cues.push({ kind: action.kind, phase: 'end', ok }) } } }
    return { cues, presence: presence as unknown as NonNullable<WorldContext['presence']>, set: (value: boolean) => { on = value } }
  }

  it('says what it does and whether it worked, and has the program draw its cursor in blue', async () => {
    const { cues, presence } = sink()
    const { text, calls } = setup({ answers: [ALLOW_ONCE], context: { presence } })
    await text('desktop_snapshot', { app: 'TextEdit' })
    expect(await text('desktop_click', { ref: '@s1a:e2' })).toContain('Clicked button “Save”')
    await text('desktop_click', { ref: '@s1a:e2' })
    const overlay = calls.filter((entry) => entry.args[0] === 'cursor-overlay')
    expect(overlay.map((entry) => entry.args)).toEqual([['cursor-overlay', 'enable', '--accent', '#3b82f6', '--fill', '#2563eb', '--rim', '#1e3a8a']])
    expect(calls.findIndex((entry) => entry.args[0] === 'cursor-overlay')).toBeLessThan(calls.findIndex((entry) => entry.args[0] === 'click'))
    expect(cues.slice(0, 2)).toEqual([
      { sessionId: 's1', runId: 'r1', surface: 'desktop', kind: 'click', label: 'button “Save”', where: 'TextEdit', phase: 'start' },
      { kind: 'click', phase: 'end', ok: true }
    ])
  })

  it('switches the cursor off when the person does, and still says the action', async () => {
    const { cues, presence, set } = sink()
    const { text, calls } = setup({ answers: [ALLOW_ONCE], context: { presence } })
    await text('desktop_snapshot', { app: 'TextEdit' })
    await text('desktop_type', { ref: '@s1a:e1', text: 'hi' })
    set(false)
    await text('desktop_type', { ref: '@s1a:e1', text: 'again' })
    expect(calls.filter((entry) => entry.args[0] === 'cursor-overlay').map((entry) => entry.args[1])).toEqual(['enable', 'disable'])
    expect(cues.filter((cue) => cue.phase === 'start').map((cue) => cue.label)).toEqual(['textfield “Body”', 'textfield “Body”'])
  })

  it('reports a failed action as not done', async () => {
    const { cues, presence } = sink()
    const respond = (args: readonly string[]): Envelope => args[0] === 'list-apps' ? ok(APPS) : args[0] === 'snapshot' ? ok(tree('s1a'))
      : args[0] === 'toggle' ? { ok: false, command: 'toggle', data: null, error: { code: 'ACTION_FAILED', message: 'no' } } as unknown as Envelope : ok({ done: true })
    const { text } = setup({ answers: [ALLOW_ONCE], context: { presence }, respond })
    await text('desktop_snapshot', { app: 'TextEdit' })
    await text('desktop_toggle', { ref: '@s1a:e2' })
    expect(cues.at(-1)).toEqual({ kind: 'toggle', phase: 'end', ok: false })
  })
})
