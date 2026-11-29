import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { closeIndex } from '../core/index'
import { runRecordSchema, type RunEvent } from '../sessions/contracts'
import { RunRegistry } from '../sessions/registry'
import { saveRun } from '../sessions/runStore'
import { askUserTool, describeAnswer } from './askUser'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) closeIndex(root) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ask-files-'))
  roots.push(root)
  saveRun(root, runRecordSchema.parse({ id: 'run-1', sessionId: 's', projectId: null, mode: 'code', harness: 'pi', sessionType: 'structured', nativeSessionId: null, workingDirectory: null, worktreeId: null, goal: null, status: 'running', startedAt: 'start', endedAt: null }))
  const registry = new RunRegistry({ root: () => root })
  const events: RunEvent[] = []
  registry.listen(event => void events.push(event))
  const run = registry.start('s', 'run-1')
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ask-cwd-')))
  mkdirSync(join(cwd, '.xagent', 'plan', 'share', 'sketches'), { recursive: true })
  writeFileSync(join(cwd, '.xagent', 'plan', 'share', 'sketches', 'a.html'), '<p>A</p>')
  writeFileSync(join(cwd, '.xagent', 'plan', 'share', 'sketches', 'b.html'), '<p>B</p>')
  return { registry, run, events, cwd }
}

const question = (extra: Record<string, unknown> = {}, options?: unknown[]) => ({
  summary: 'Layout',
  question: 'Which layout should Share use?',
  uiSketch: true,
  files: ['.xagent/plan/share/sketches/a.html', '.xagent/plan/share/sketches/b.html'],
  options: options ?? [
    { label: 'Popover', description: 'A small popover by the button.', recommended: true, sketchFile: '.xagent/plan/share/sketches/a.html' },
    { label: 'Sheet', description: 'A side sheet.', sketchFile: '.xagent/plan/share/sketches/b.html' }
  ],
  ...extra
})

describe('ask-01 a question links its sketches', () => {
  it('emits the links as relative paths with kinds, and each choice keeps its sketchFile', async () => {
    const { registry, run, events, cwd } = fixture()
    const tool = askUserTool(run, { cwd })
    const result = tool.execute({ questions: [question()] })
    await new Promise(resolve => setTimeout(resolve, 10))
    const requested = events.find(event => event.type === 'question.requested')!.payload as { questionId: string; batchId: string; files: unknown; options: Array<{ sketchFile?: string; sketch?: string }> }
    expect(requested.files).toEqual([{ path: '.xagent/plan/share/sketches/a.html', kind: 'sketch' }, { path: '.xagent/plan/share/sketches/b.html', kind: 'sketch' }])
    expect(requested.options.map(option => option.sketchFile)).toEqual(['.xagent/plan/share/sketches/a.html', '.xagent/plan/share/sketches/b.html'])
    expect(requested.options.every(option => option.sketch === undefined)).toBe(true)
    // ask-03: opening a link is the host's business; the answer is the usual one.
    registry.answerQuestions('run-1', requested.batchId, [{ questionId: requested.questionId, answer: { selected: ['Popover'] } }])
    expect(await result).toBe(`Layout: ${describeAnswer({ selected: ['Popover'] })}`)
  })
})

describe('ask-02 bad links are refused', () => {
  it.each([
    ['a missing file', question({ files: ['.xagent/plan/share/sketches/missing.html'] }), /files\[0\].*does not exist/],
    ['a path outside the cwd', question({ files: ['../elsewhere.html'] }), /files\[0\]/],
    ['an absolute path', question({ files: ['/etc/hosts'] }), /files\[0\].*absolute/],
    ['seven files', question({ files: Array.from({ length: 7 }, () => '.xagent/plan/share/sketches/a.html') }), /at most 6/],
    ['a missing sketchFile', question({}, [{ label: 'Popover', description: 'x', recommended: true, sketchFile: 'nope.html' }]), /options\[0\]\.sketchFile/],
    ['a uiSketch choice with neither sketch nor sketchFile', question({ files: undefined }, [{ label: 'Popover', description: 'x', recommended: true }]), /sketch or a sketchFile/]
  ])('refuses %s with no question shown', async (_name, input, error) => {
    const { run, events, cwd } = fixture()
    expect(await askUserTool(run, { cwd }).execute({ questions: [input] })).toMatch(error)
    expect(events.some(event => event.type === 'question.requested')).toBe(false)
  })
})
