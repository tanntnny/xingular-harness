// Opt-in: drives the real TextEdit on this Mac through the real tools and the real approval path.
// It opens an untitled document, types one sentence, reads it back, and closes the document without
// saving. Run it yourself with XINGULAR_DESKTOP_LIVE=1; it needs Accessibility for the app that runs it.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { ActiveRun, ApprovalInput, QuestionInput } from '../sessions/registry'
import { UNTRUSTED_NOTICE } from '../world/untrusted'
import type { WorldContext } from '../world/world'
import { resolveDesktopBinary } from './binary'
import { readDesktopConfig } from './config'
import { ALWAYS_ALLOW, DesktopSession, desktopTools } from './tools'

const BUNDLE = 'com.apple.TextEdit'
const SENTENCE = 'Hello from Xingular desktop control.'
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(!process.env.XINGULAR_DESKTOP_LIVE || process.platform !== 'darwin')('desktop control on a real app (TextEdit)', () => {
  it('asks once, reads, types, verifies, and cleans up', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'desktop-live-'))
    const questions: QuestionInput[] = []
    const approvals: ApprovalInput[] = []
    const run = {
      runId: 'live', sessionId: 'live', onInterrupt: () => undefined,
      requestAnswer: async (question: QuestionInput) => { questions.push(question); return { selected: [ALWAYS_ALLOW] } },
      requestApproval: async (approval: ApprovalInput) => { approvals.push(approval); return 'approved' as const }
    } as unknown as ActiveRun
    const context: WorldContext = { run, caller: {}, attended: true, subagent: false, sessionKey: 'live', cwd: stateDir }
    const binary = resolveDesktopBinary()
    expect(binary.ok).toBe(true)
    const tools = desktopTools(context, { stateDir, binary: () => binary }, new DesktopSession())
    const call = async (name: string, input: Record<string, unknown>): Promise<string> => {
      const result = await tools.find((tool) => tool.name === name)!.execute(input)
      return typeof result === 'string' ? result : result.text
    }

    execFileSync('open', ['-a', 'TextEdit'])
    for (let waited = 0; waited < 10_000 && !(await call('desktop_apps', {})).includes(BUNDLE); waited += 500) await sleep(500)

    // The first use of an app asks; Always allow is remembered on this device by bundle id.
    const created = await call('desktop_press', { app: BUNDLE, keys: 'cmd+n' })
    expect(created, created).toContain('Pressed cmd+n in TextEdit')
    expect(questions).toHaveLength(1)
    expect(readDesktopConfig(stateDir).approvedApps.map((app) => app.bundleId)).toEqual([BUNDLE])
    await sleep(1500)

    const listing = await call('desktop_windows', { app: BUNDLE })
    expect(listing.startsWith(UNTRUSTED_NOTICE), listing).toBe(true)
    const ids = [...listing.matchAll(/^(w-\d+)/gm)].map((match) => match[1])
    expect(ids.length, listing).toBeGreaterThan(0)

    // The document is the window with a text area; an app may also own system windows.
    let windowId = ''
    let area = ''
    for (const id of ids) {
      const seen = await call('desktop_snapshot', { app: BUNDLE, windowId: id })
      const match = /(@\w+:e\d+) textfield/.exec(seen)
      if (match) { windowId = id; area = match[1]; break }
    }
    expect(area, `no text area in windows ${ids.join(', ')}`).toMatch(/^@\w+:e\d+$/)

    const typed = await call('desktop_type', { ref: area, text: SENTENCE })
    expect(typed, typed).toContain('Typed [36 characters]')
    expect(typed).not.toContain(SENTENCE)
    await sleep(500)
    const after = await call('desktop_snapshot', { app: BUNDLE, windowId })
    expect(after, after).toContain(SENTENCE)

    // Return submits, so it asks the person (this run's approval answers yes).
    await call('desktop_press', { app: BUNDLE, keys: 'return' })
    expect(approvals.some((approval) => approval.action.includes('submit what is focused'))).toBe(true)

    // Clean up: close the document, and answer the save prompt by deleting it (a delete asks the person too).
    await call('desktop_press', { app: BUNDLE, keys: 'cmd+w' })
    await sleep(1000)
    for (const id of (await call('desktop_windows', { app: BUNDLE })).matchAll(/^(w-\d+)/gm)) {
      const seen = await call('desktop_snapshot', { app: BUNDLE, windowId: id[1], mode: 'interactive' })
      const button = /(@\w+:e\d+) button "(Delete|Don.t Save)"/.exec(seen)
      if (button) await call('desktop_click', { ref: button[1] })
    }
    // Nothing the tools did wrote outside the Harness state folder, and its folder is private.
    expect(statSync(join(stateDir, 'desktop', 'home')).mode & 0o777).toBe(0o700)
  }, 90_000)
})
