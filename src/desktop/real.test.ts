// The real agent-desktop, read-only: version, status and the list of running apps. It starts
// nothing that acts, so it is safe where the package is installed on a supported Mac, and skipped elsewhere.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { parseApps } from './apps'
import { DESKTOP_VERSION, resolveDesktopBinary } from './binary'
import { runDesktop } from './runner'
import { DENY, DesktopSession, desktopTools } from './tools'
import type { ActiveRun, QuestionInput } from '../sessions/registry'
import type { WorldContext } from '../world/world'

const found = process.platform === 'darwin' ? resolveDesktopBinary() : { ok: false as const }
const binary = found.ok ? found.value : null

describe.skipIf(!binary)('the real agent-desktop (read-only)', () => {
  const home = join(mkdtempSync(join(tmpdir(), 'desktop-real-')), 'home')

  it('reports its version and the platform', async () => {
    const result = await runDesktop(['version'], { binary: binary!, home })
    expect(result.ok).toBe(true)
    expect(result.data).toMatchObject({ os: 'macos', version: DESKTOP_VERSION })
  })

  it('reports permission states without prompting, and does not trace', async () => {
    const result = await runDesktop(['status'], { binary: binary!, home })
    expect(result.ok).toBe(true)
    const data = result.data as { permissions: { accessibility: { state: string } }; tracing: boolean; state_root: string }
    expect(['granted', 'denied', 'unknown']).toContain(data.permissions.accessibility.state)
    expect(data.tracing).toBe(false)
    expect(data.state_root).toBe(home)
  })

  it('lists running apps by bundle id', async () => {
    const result = await runDesktop(['list-apps'], { binary: binary!, home })
    expect(result.ok).toBe(true)
    expect(parseApps(result.data).length).toBeGreaterThan(0)
  })

  it('through the tools: lists apps untrusted, never touches a terminal, and does nothing to an app the person denies', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'desktop-real-state-'))
    const questions: QuestionInput[] = []
    const run = { runId: 'r', sessionId: 's', onInterrupt: () => undefined, requestAnswer: async (q: QuestionInput) => { questions.push(q); return { selected: [DENY] } }, requestApproval: async () => 'denied' } as unknown as ActiveRun
    const context: WorldContext = { run, caller: {}, attended: true, subagent: false, sessionKey: 's', cwd: stateDir }
    const tools = desktopTools(context, { stateDir, binary: () => found as never }, new DesktopSession())
    const call = async (name: string, input: Record<string, unknown>) => { const r = await tools.find((tool) => tool.name === name)!.execute(input); return typeof r === 'string' ? r : r.text }
    const listing = await call('desktop_apps', {})
    expect(listing).toContain('External content follows')
    expect(listing).toMatch(/com\.apple\.\w+/)
    const apps = parseApps((await runDesktop(['list-apps'], { binary: binary!, home })).data)
    const terminal = apps.find((app) => app.bundleId === 'com.apple.Terminal' || app.bundleId.startsWith('dev.warp.') || app.bundleId === 'com.googlecode.iterm2')
    if (terminal) {
      expect(await call('desktop_snapshot', { app: terminal.bundleId })).toContain('cannot be used by desktop control')
      expect(questions).toHaveLength(0)
    }
    const other = apps.find((app) => app.bundleId === 'com.apple.finder')
    if (other) {
      expect(await call('desktop_snapshot', { app: other.bundleId })).toContain('did not allow')
      expect(questions).toHaveLength(1)
    }
  })
})
