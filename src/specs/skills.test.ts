import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { changesDiff, changesStatus } from '../changes/service'
import { createHarness } from '../harness'
import { methods } from '../server/methods'
import { git } from '../worktrees/git'

const SKILLS = join(__dirname, '../../builtin/skills')
const skill = (name: string): string => readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8')
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('specflow-01 the draft is reviewed in Changes', () => {
  it('ends a written draft with xagent specs check and two contextual Next steps', () => {
    const plan = skill('plan-spec')
    expect(plan).toContain('xagent specs check')
    expect(plan).toContain('next_steps')
    expect(plan).toContain('"Review spec changes"')
    expect(plan).toContain("{changes: {scope: 'uncommitted', paths: ['<root>specs/']}}")
    expect(plan).toContain('"Approve the spec"')
    expect(plan).not.toContain('Revise the spec')
    expect(plan).toContain('branch')
    expect(plan).toContain('xagent specs commit <capability>')
    expect(plan).toContain('Never commit an approval on your own judgment')
  })

  it('lists only the spec files under specs/, with a board frame summary', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'specflow-')))
    roots.push(root)
    const frame = (label: string) => JSON.stringify({ type: 'excalidraw', elements: [{ id: 'f', type: 'frame', name: 'Share' }, { id: 't', type: 'text', frameId: 'f', text: label }] })
    await git(root, ['init', '-q', '-b', 'main'])
    mkdirSync(join(root, 'specs'))
    writeFileSync(join(root, 'specs', 'user-flow.excalidraw'), frame('one'))
    writeFileSync(join(root, 'app.ts'), 'a\n')
    await git(root, ['add', '.'])
    await git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'])
    mkdirSync(join(root, 'specs', 'share'))
    writeFileSync(join(root, 'specs', 'share', 'spec.md'), '# Share\n')
    writeFileSync(join(root, 'specs', 'user-flow.excalidraw'), frame('two'))
    writeFileSync(join(root, 'app.ts'), 'unrelated\n')
    const status = await changesStatus({ root }, root, 'uncommitted', ['specs/'])
    expect('files' in status && status.files.map(file => file.path).sort()).toEqual(['specs/share/spec.md', 'specs/user-flow.excalidraw'])
    const board = await changesDiff({ root }, root, 'uncommitted', 'specs/user-flow.excalidraw')
    expect('board' in board && board.board?.frames).toEqual([{ name: 'Share', kind: 'changed' }])
  })
})

describe('specflow-04 and specflow-05 to-ticket reads the approval commit', () => {
  it('gives the trailer lookup, the baseline rule and the old-ref fallback', () => {
    const tickets = skill('to-ticket')
    expect(tickets).toContain("git log -1 --format=%H --grep='^Spec-Approved: <capability>$'")
    expect(tickets).toContain('the previous `Spec-Approved: <capability>` commit')
    expect(tickets).toContain('refs/xingular/visual-spec/approved')
    expect(tickets).toContain('Spec-Root')
  })

  it('names Changes, the Approve the spec reply and the unwritten preview when nothing is approved', () => {
    const none = skill('to-ticket').split('## No approval yet')[1]!
    expect(none).toContain('**Changes**')
    expect(none).toContain('"Approve the spec"')
    expect(none).toContain('never written to `tickets/`')
    expect(none).not.toContain('Spec Review')
  })
})

describe('specflow-07 Spec Review is gone', () => {
  it('has no visualSpec methods and no skill mentions Spec Review', () => {
    const harness = createHarness({ dataRoot: mkdtempSync(join(tmpdir(), 'specflow-data-')), stateDir: mkdtempSync(join(tmpdir(), 'specflow-state-')), secrets: memorySecretStore() })
    try {
      expect(Object.keys(methods(harness)).filter(name => name.startsWith('visualSpec.'))).toEqual([])
    } finally { void harness.close() }
    for (const name of readdirSync(SKILLS)) {
      let text = ''
      try { text = readFileSync(join(SKILLS, name, 'SKILL.md'), 'utf8') } catch { continue }
      expect(text, name).not.toContain('Spec Review')
    }
  })
})
