import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import type { ToolResult } from '../../tools/types'
import { LocalArtifactStore } from '../store'
import { artifactTools } from '../tools'
import { designEngineDir } from './engine'
import { designFileTarget } from './fileTarget'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); roots.push(dir); return dir }

const HTML = '<!doctype html><html><body style="margin:0"><div style="padding:24px;background:#fff"><h1>Share</h1></div></body></html>'
const hashOf = (text: string) => /hash: ([0-9a-f]{16})/.exec(text)?.[1] ?? ''

function tools(cwd: string, planMode: boolean, saved: Array<{ path: string; created: boolean }> = []) {
  const store = new LocalArtifactStore(() => temp('design-store-'))
  const list = artifactTools({ store, caller: { agentName: 'A' }, runId: 'r', cwd, planMode, onFileSaved: (path, created) => void saved.push({ path, created }) })
  const tool = (name: string) => list.find(entry => entry.name === name)!
  return { tool }
}

describe('plan-05 design drafts are .fig files', () => {
  it('names a file target', () => {
    expect(designFileTarget('design_import_html', { file: 'a.fig' })).toBe(true)
    expect(designFileTarget('design_import_html', { id: 'x' })).toBe(false)
    expect(designFileTarget('artifact_create', { file: 'a.fig' })).toBe(false)
  })

  it('refuses a plan-mode file outside the planning folder, and a file that is not .fig', async () => {
    const cwd = temp('design-cwd-')
    const { tool } = tools(cwd, true)
    expect(String(await tool('design_import_html').execute({ file: 'designs/x.fig', html: HTML, name: 'Share', width: 390, height: 300 }))).toMatch(/\.xagent\/plan\//)
    expect(String(await tool('design_import_html').execute({ file: '.xagent/plan/share/designs/x.png', html: HTML, name: 'Share', width: 390, height: 300 }))).toMatch(/\.fig/)
    expect(tool('design_import_html').planModeSafe!({ file: '.xagent/plan/share/designs/x.fig' })).toBe(true)
    expect(tool('design_import_html').planModeSafe!({ file: 'designs/x.fig' })).toBe(false)
    expect(tool('design_import_html').planModeSafe!({ id: 'artifact' })).toBe(false)
  })

  it('refuses a stale hash on an existing file', async () => {
    const cwd = temp('design-cwd-')
    writeFileSync(join(cwd, 'x.fig'), 'not really a design')
    const { tool } = tools(cwd, false)
    expect(String(await tool('design_render').execute({ file: 'x.fig' }))).toMatch(/Give expected_hash/)
    expect(String(await tool('design_render').execute({ file: 'x.fig', expected_hash: '0000000000000000' }))).toMatch(/changed since you read it/)
  })

  it.runIf(designEngineDir())('imports into a planning file, renders it with the hash, refuses a stale one, and allows any .fig in a normal turn', { timeout: 60_000 }, async () => {
    const cwd = temp('design-cwd-')
    const saved: Array<{ path: string; created: boolean }> = []
    const plan = tools(cwd, true, saved)
    const imported = String(await plan.tool('design_import_html').execute({ file: '.xagent/plan/share/designs/x.fig', html: HTML, name: 'Share', width: 390, height: 300 }))
    const hash = hashOf(imported)
    expect(hash).toMatch(/^[0-9a-f]{16}$/)
    expect(readFileSync(join(cwd, '.xagent', 'plan', 'share', 'designs', 'x.fig')).length).toBeGreaterThan(0)
    expect(saved).toEqual([{ path: join(cwd, '.xagent', 'plan', 'share', 'designs', 'x.fig'), created: true }])
    const rendered = await plan.tool('design_render').execute({ file: '.xagent/plan/share/designs/x.fig', expected_hash: hash }) as ToolResult
    expect(rendered.image?.mimeType).toBe('image/png')
    writeFileSync(join(cwd, '.xagent', 'plan', 'share', 'designs', 'x.fig'), Buffer.concat([readFileSync(join(cwd, '.xagent', 'plan', 'share', 'designs', 'x.fig')), Buffer.from([0])]))
    expect(String(await plan.tool('design_render').execute({ file: '.xagent/plan/share/designs/x.fig', expected_hash: hash }))).toMatch(/changed since you read it/)
    const normal = tools(cwd, false)
    expect(hashOf(String(await normal.tool('design_import_html').execute({ file: 'designs/x.fig', html: HTML, name: 'Share', width: 390, height: 300 })))).toMatch(/^[0-9a-f]{16}$/)
  })
})
