import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { git, gitText } from '../worktrees/git'
import type { RunEvent } from './contracts'
import { PlanReads, excludePlanningFolder, forbiddenPlanningRoots, planWriteRefusal, planningKind } from './planningFolder'
import type { PiEvent, PiSessionLike, SessionFactoryInput } from './runner'
import { loadRun } from './runStore'

const roots: string[] = []
const harnesses: Harness[] = []
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); roots.push(dir); return dir }

function checkout(): string {
  const cwd = temp('plan-cwd-')
  mkdirSync(join(cwd, 'src'))
  writeFileSync(join(cwd, 'src', 'a.ts'), 'a\n')
  return cwd
}
const context = (cwd: string) => ({ cwd, forbidden: forbiddenPlanningRoots() })

describe('plan-01 Plan mode writes only the planning folder', () => {
  it('admits writes and edits inside .xagent/plan/ and creates the real folder', () => {
    const cwd = checkout()
    const reads = new PlanReads()
    expect(planWriteRefusal(context(cwd), 'write', { path: '.xagent/plan/share/plan.md' }, reads)).toBeNull()
    expect(existsSync(join(cwd, '.xagent', 'plan'))).toBe(true)
    writeFileSync(join(cwd, '.xagent', 'plan', 'share.md'), 'x')
    expect(planWriteRefusal(context(cwd), 'edit', { path: '.xagent/plan/share.md' }, reads)).toBeNull()
  })

  it.each([
    ['a file outside the folder', 'src/a.ts'],
    ['a path that climbs out with ..', '.xagent/plan/../a.ts'],
    ['the folder itself', '.xagent/plan']
  ])('refuses %s', (_name, path) => {
    const cwd = checkout()
    expect(planWriteRefusal(context(cwd), 'write', { path }, new PlanReads())).toMatch(/\.xagent\/plan\//)
  })

  it('refuses a write through a symlink inside the folder that points out of it, dangling or not', () => {
    const cwd = checkout()
    mkdirSync(join(cwd, '.xagent', 'plan'), { recursive: true })
    symlinkSync(join(cwd, 'src'), join(cwd, '.xagent', 'plan', 'link'))
    symlinkSync(join(cwd, 'nowhere.ts'), join(cwd, '.xagent', 'plan', 'dangling.md'))
    expect(planWriteRefusal(context(cwd), 'write', { path: '.xagent/plan/link/b.ts' }, new PlanReads())).toMatch(/symlink/)
    expect(planWriteRefusal(context(cwd), 'write', { path: '.xagent/plan/dangling.md' }, new PlanReads())).toMatch(/symlink/)
  })

  it('refuses every write when .xagent/plan or .xagent is itself a symlink', () => {
    const cwd = checkout()
    mkdirSync(join(cwd, '.xagent'))
    symlinkSync(join(cwd, 'src'), join(cwd, '.xagent', 'plan'))
    expect(planWriteRefusal(context(cwd), 'write', { path: '.xagent/plan/x.md' }, new PlanReads())).toMatch(/symlink/)
    const other = checkout()
    symlinkSync(join(other, 'src'), join(other, '.xagent'))
    expect(planWriteRefusal(context(other), 'write', { path: '.xagent/plan/x.md' }, new PlanReads())).toMatch(/symlink/)
    expect(existsSync(join(other, 'src', 'plan'))).toBe(false)
  })

  it('refuses any write when the folder would be inside the Harness profile folder', () => {
    const home = temp('plan-home-')
    mkdirSync(join(home, '.xagent'))
    const refusal = planWriteRefusal({ cwd: home, forbidden: [join(home, '.xagent')] }, 'write', { path: '.xagent/plan/x/plan.md' }, new PlanReads())
    expect(refusal).toMatch(/profile or data folder/)
    expect(existsSync(join(home, '.xagent', 'plan'))).toBe(false)
    expect(forbiddenPlanningRoots().some(root => root.endsWith(join('', '.xagent')) && root.includes(realpathSync(homedir()).split('/').pop()!))).toBe(true)
  })
})

describe('plan-02 kinds and fresh reads', () => {
  it('names each kind by its place in a plan folder', () => {
    expect(planningKind('share/plan.md')).toBe('plan')
    expect(planningKind('share/sketches/a.html')).toBe('sketch')
    expect(planningKind('share/designs/b.fig')).toBe('design')
    expect(planningKind('share/notes.md')).toBe('other')
    expect(planningKind('plan.md')).toBe('other')
  })

  it('refuses a write over a file changed since it was read, and admits it after a new read', () => {
    const cwd = checkout()
    const path = join(cwd, '.xagent', 'plan', 'share', 'plan.md')
    mkdirSync(join(cwd, '.xagent', 'plan', 'share'), { recursive: true })
    writeFileSync(path, '# Share\n')
    const reads = new PlanReads()
    expect(planWriteRefusal(context(cwd), 'write', { path: '.xagent/plan/share/plan.md' }, reads)).toMatch(/Read it again/)
    reads.note(path)
    expect(planWriteRefusal(context(cwd), 'write', { path: '.xagent/plan/share/plan.md' }, reads)).toBeNull()
    writeFileSync(path, '# Share, edited by the person, and longer\n')
    expect(planWriteRefusal(context(cwd), 'write', { path: '.xagent/plan/share/plan.md' }, reads)).toMatch(/Read it again/)
    reads.note(path)
    expect(planWriteRefusal(context(cwd), 'write', { path: '.xagent/plan/share/plan.md' }, reads)).toBeNull()
  })
})

async function repo(): Promise<string> {
  const root = temp('plan-repo-')
  await git(root, ['init', '-q', '-b', 'main'])
  writeFileSync(join(root, 'a.txt'), 'a\n')
  await git(root, ['add', '.'])
  await git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'])
  return root
}

describe('plan-04 the planning folder stays out of git', () => {
  it('appends the anchored folder to info/exclude once, and git status lists nothing under it', async () => {
    const root = await repo()
    mkdirSync(join(root, '.xagent', 'plan', 'share'), { recursive: true })
    writeFileSync(join(root, '.xagent', 'plan', 'share', 'plan.md'), '# Plan\n')
    expect(await excludePlanningFolder(root)).toBe(true)
    const exclude = join(root, '.git', 'info', 'exclude')
    const once = readFileSync(exclude, 'utf8')
    expect(once.split('\n')).toContain('/.xagent/plan/')
    expect(await excludePlanningFolder(root)).toBe(false)
    expect(readFileSync(exclude, 'utf8')).toBe(once)
    expect(await gitText(root, ['status', '--porcelain'])).toBe('')
    expect(existsSync(join(root, '.gitignore'))).toBe(false)
  })

  it('anchors a project in a subfolder, and leaves exclude alone when .gitignore already ignores it', async () => {
    const root = await repo()
    mkdirSync(join(root, 'v1', '.xagent', 'plan', 'x'), { recursive: true })
    writeFileSync(join(root, 'v1', '.xagent', 'plan', 'x', 'plan.md'), '# X\n')
    await excludePlanningFolder(join(root, 'v1'))
    expect(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8').split('\n')).toContain('/v1/.xagent/plan/')
    expect(await gitText(root, ['status', '--porcelain'])).toBe('')

    const ignored = await repo()
    writeFileSync(join(ignored, '.gitignore'), '.xagent/\n')
    const before = existsSync(join(ignored, '.git', 'info', 'exclude')) ? readFileSync(join(ignored, '.git', 'info', 'exclude'), 'utf8') : null
    expect(await excludePlanningFolder(ignored)).toBe(false)
    const after = existsSync(join(ignored, '.git', 'info', 'exclude')) ? readFileSync(join(ignored, '.git', 'info', 'exclude'), 'utf8') : null
    expect(after).toBe(before)
  })

  it('writes the common directory exclude from a linked worktree, and nothing outside git', async () => {
    const root = await repo()
    const linked = join(temp('plan-wt-'), 'wt')
    await git(root, ['worktree', 'add', '-q', '-b', 'side', linked])
    await excludePlanningFolder(linked)
    expect(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8').split('\n')).toContain('/.xagent/plan/')
    const plain = temp('plan-plain-')
    expect(await excludePlanningFolder(plain)).toBe(false)
  })
})

// ---- A plan turn through the headless gate ----
const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))

describe('plan-01 in a plan turn', () => {
  it('admits planning writes, refuses the rest with the folder named, and keeps Bash read-only', async () => {
    const cwd = checkout()
    const reasons: Array<string | null> = []
    const events: RunEvent[] = []
    const harness = createHarness({
      dataRoot: temp('plan-data-'), stateDir: temp('plan-state-'), secrets: memorySecretStore(),
      sessionFactory: async (input: SessionFactoryInput) => {
        let listener: (event: PiEvent) => void = () => undefined
        const session: PiSessionLike = {
          sessionId: 'native-plan',
          subscribe: fn => { listener = fn; return () => undefined },
          prompt: async () => {
            for (const [tool, args] of [['write', { path: '.xagent/plan/share/plan.md' }], ['write', { path: 'src/a.ts' }], ['edit', { path: '.xagent/plan/../a.ts' }], ['bash', { command: 'touch x', workspaceWriteScope: 'outside' }]] as const) {
              reasons.push(await input.gate.check(tool, args))
            }
            listener({ type: 'message_start', message: { role: 'assistant' } })
            listener({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } })
          },
          sendCustomMessage: async () => undefined,
          abort: async () => undefined,
          dispose: () => undefined
        }
        return session
      }
    })
    harnesses.push(harness)
    harness.accounts.create('Main', 'apiKey')
    harness.runs.listen(event => void events.push(event))
    await harness.sessions.run({ run: { id: 'p1', sessionId: 's' }, cwd, sessionDir: join(harness.env.root, 'sessions', 's'), text: 'plan it', plan: true, caller: { agentId: 'a', agentName: 'A', actor: 'Code' }, tools: { allow: ['read', 'write', 'edit', 'bash'], gated: ['write', 'edit', 'bash'] } })
    for (let i = 0; i < 100 && loadRun(harness.env.root, 'p1').status !== 'completed'; i++) await tick()
    expect(reasons[0]).toBeNull()
    expect(reasons[1]).toMatch(/\.xagent\/plan\//)
    expect(reasons[2]).toMatch(/\.xagent\/plan\//)
    expect(reasons[3]).toMatch(/read-only/)
    expect(readFileSync(join(cwd, 'src', 'a.ts'), 'utf8')).toBe('a\n')
  })
})

// ---- How a plan turn ends (plan-02, plan-03, plan-06) ----
type Step = { tool: 'write' | 'edit' | 'read'; path: string; text?: string }

async function planTurn(cwd: string, steps: Step[], options: { reply?: string; id?: string; extra?: Record<string, unknown>; harness?: Harness } = {}) {
  const events: RunEvent[] = []
  const refusals: Array<string | null> = []
  const harness = options.harness ?? createHarness({
    dataRoot: temp('plan-data-'), stateDir: temp('plan-state-'), secrets: memorySecretStore(),
    sessionFactory: async (input: SessionFactoryInput) => {
      let listener: (event: PiEvent) => void = () => undefined
      const session: PiSessionLike = {
        sessionId: 'native-plan',
        subscribe: fn => { listener = fn; return () => undefined },
        prompt: async () => {
          for (const [index, step] of ((harness as unknown as { steps: Step[] }).steps).entries()) {
            const refusal = await input.gate.check(step.tool, { path: step.path })
            refusals.push(refusal)
            if (refusal || step.tool === 'read') continue
            const id = `call-${index}`
            listener({ type: 'tool_execution_start', toolCallId: id, toolName: step.tool, args: { path: step.path } })
            mkdirSync(join(cwd, step.path, '..'), { recursive: true })
            writeFileSync(join(cwd, step.path), step.text ?? 'x')
            listener({ type: 'tool_execution_end', toolCallId: id, toolName: step.tool, isError: false })
          }
          listener({ type: 'message_start', message: { role: 'assistant' } })
          listener({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: (harness as unknown as { reply: string }).reply }] } })
        },
        sendCustomMessage: async () => undefined,
        abort: async () => undefined,
        dispose: () => undefined
      }
      return session
    }
  })
  if (!options.harness) {
    harnesses.push(harness)
    harness.accounts.create('Main', 'apiKey')
  }
  Object.assign(harness, { steps, reply: options.reply ?? 'The plan is in the file.' })
  harness.runs.listen(event => void events.push(event))
  const id = options.id ?? 'plan-turn'
  await harness.sessions.run({ run: { id, sessionId: 's' }, cwd, sessionDir: join(harness.env.root, 'sessions', 's'), text: 'plan it', plan: true, caller: { agentId: 'a', agentName: 'A', actor: 'Code' }, tools: { allow: ['read', 'write', 'edit'] }, ...(options.extra ?? {}) } as never)
  for (let i = 0; i < 100 && loadRun(harness.env.root, id).status !== 'completed'; i++) await tick()
  await tick(60)
  return { harness, events, refusals, record: loadRun(harness.env.root, id) }
}

describe('plan-02 every planning write is reported with its kind', () => {
  it('emits planning.file.saved for each kind and lists them on the record', async () => {
    const cwd = checkout()
    const { events, record } = await planTurn(cwd, [
      { tool: 'write', path: '.xagent/plan/share/plan.md', text: '# Share\n' },
      { tool: 'write', path: '.xagent/plan/share/sketches/a.html', text: '<p>a</p>' },
      { tool: 'write', path: '.xagent/plan/share/designs/b.fig', text: 'fig' },
      { tool: 'write', path: '.xagent/plan/share/notes.md', text: 'notes' },
      { tool: 'edit', path: '.xagent/plan/share/plan.md', text: '# Share\n\nMore.\n' }
    ])
    const saved = events.filter(event => event.type === 'planning.file.saved').map(event => event.payload as { relativePath: string; kind: string; created: boolean })
    expect(saved.map(file => [file.relativePath, file.kind, file.created])).toEqual([
      ['share/plan.md', 'plan', true],
      ['share/sketches/a.html', 'sketch', true],
      ['share/designs/b.fig', 'design', true],
      ['share/notes.md', 'other', true],
      ['share/plan.md', 'plan', false]
    ])
    expect(record.planFiles?.map(file => file.kind)).toEqual(['plan', 'sketch', 'design', 'other'])
  })
})

describe('plan-03 a plan turn ends ready, or with no plan', () => {
  it('is ready on the one plan.md it wrote', async () => {
    const { record } = await planTurn(checkout(), [{ tool: 'write', path: '.xagent/plan/share/plan.md', text: '# Share\n' }])
    expect(record.planOutcome).toBe('plan_ready')
    expect(record.planFile).toEqual({ path: '.xagent/plan/share/plan.md', relativePath: 'share/plan.md', kind: 'plan' })
  })

  it('takes the last plan.md when it wrote two, and lists both', async () => {
    const { record } = await planTurn(checkout(), [
      { tool: 'write', path: '.xagent/plan/one/plan.md', text: '# One\n' },
      { tool: 'write', path: '.xagent/plan/two/plan.md', text: '# Two\n' }
    ])
    expect(record.planFile?.relativePath).toBe('two/plan.md')
    expect(record.planFiles?.map(file => file.relativePath)).toEqual(['one/plan.md', 'two/plan.md'])
  })

  it('ends with no plan when it wrote none, keeping the reply, and reads a plan block as plain text', async () => {
    const reply = 'Nothing to plan: it already exists.\n<proposed_plan>\n# Old style\n</proposed_plan>'
    const { record, events } = await planTurn(checkout(), [], { reply })
    expect(record.planOutcome).toBe('no_plan')
    expect(record.planFile).toBeUndefined()
    expect(events.some(event => (event.type as string) === 'plan.draft.saved')).toBe(false)
    expect(events.filter(event => event.type === 'message.completed').map(event => (event.payload as { text: string }).text)).toContain(reply)
  })
})

describe('plan-06 implementing and revising are ordinary messages', () => {
  it('ignores a planDraft field, adds no hidden note, and a revising turn ends ready on the same plan', async () => {
    const cwd = checkout()
    mkdirSync(join(cwd, '.xagent', 'plan', 'share'), { recursive: true })
    writeFileSync(join(cwd, '.xagent', 'plan', 'share', 'plan.md'), '# Share\n')
    const { record } = await planTurn(cwd, [{ tool: 'edit', path: '.xagent/plan/share/plan.md', text: '# Share\n\nRevised.\n' }], {
      extra: { planDraft: { id: 'd1', revision: 'r1', action: 'revise' }, hiddenNotes: [] }
    })
    expect(record.planOutcome).toBe('plan_ready')
    expect(record.planFile?.path).toBe('.xagent/plan/share/plan.md')
    expect(record.status).toBe('completed')
  })

  it('has no plans.* methods', async () => {
    const { methods } = await import('../server/methods')
    const harness = createHarness({ dataRoot: temp('plan-data-'), stateDir: temp('plan-state-'), secrets: memorySecretStore() })
    harnesses.push(harness)
    const table = { ...methods(harness), ...harness.plugins ? {} : {} }
    expect(Object.keys(table).some(name => name.startsWith('plans.'))).toBe(false)
  })
})
