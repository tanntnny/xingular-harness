import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import type { RunEvent } from '../sessions/contracts'
import type { PiEvent, PiSessionLike } from '../sessions/runner'
import { loadRun, updateRun } from '../sessions/runStore'
import { git } from '../worktrees/git'
import { changesMethods } from './methods'
import { changesDiff, changesStatus } from './service'

const roots: string[] = []
const harnesses: Harness[] = []
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); roots.push(dir); return dir }
const commit = (root: string, message: string) => git(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message])

async function repo(): Promise<string> {
  const root = temp('harness-changes-')
  await git(root, ['init', '-q', '-b', 'main'])
  for (const [name, text] of Object.entries({ 'mod.txt': 'a\nb\nc\n', 'gone.txt': 'bye\n', 'old.txt': 'one\ntwo\nthree\nfour\n', '.gitignore': 'ignored.txt\n' })) writeFileSync(join(root, name), text)
  await git(root, ['add', '.'])
  await commit(root, 'base')
  return root
}

const context = (root = temp('harness-data-')) => ({ root })

describe('changes-01 uncommitted changes', () => {
  it('lists modified, staged added, deleted, renamed and untracked files with counts, and skips ignored ones', async () => {
    const root = await repo()
    writeFileSync(join(root, 'mod.txt'), 'a\nB\nc\nd\n')
    writeFileSync(join(root, 'staged.txt'), 'new\n')
    await git(root, ['add', 'staged.txt'])
    rmSync(join(root, 'gone.txt'))
    await git(root, ['mv', 'old.txt', 'renamed.txt'])
    writeFileSync(join(root, 'untracked.txt'), 'u\n')
    writeFileSync(join(root, 'ignored.txt'), 'secret\n')
    mkdirSync(join(root, '.git', 'info'), { recursive: true })
    writeFileSync(join(root, '.git', 'info', 'exclude'), '/excluded.txt\n')
    writeFileSync(join(root, 'excluded.txt'), 'x\n')

    const status = await changesStatus(context(), root, 'uncommitted')
    if ('unavailable' in status) throw new Error('unavailable')
    const byPath = Object.fromEntries(status.files.map(file => [file.path, file]))
    expect(byPath['mod.txt']).toMatchObject({ status: 'modified', additions: 2, deletions: 1, binary: false })
    expect(byPath['staged.txt']).toMatchObject({ status: 'added', additions: 1, deletions: 0 })
    expect(byPath['gone.txt']).toMatchObject({ status: 'deleted', deletions: 1 })
    expect(byPath['renamed.txt']).toMatchObject({ status: 'renamed', oldPath: 'old.txt' })
    expect(byPath['untracked.txt']).toMatchObject({ status: 'untracked', additions: 1 })
    expect(byPath['ignored.txt']).toBeUndefined()
    expect(byPath['excluded.txt']).toBeUndefined()
    expect(status.files).toHaveLength(5)

    const diff = await changesDiff(context(), root, 'uncommitted', 'mod.txt')
    if ('unavailable' in diff) throw new Error('unavailable')
    expect(diff.hunks).toHaveLength(1)
    expect(diff.hunks[0]).toMatchObject({ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4 })
    expect(diff.hunks[0].lines).toEqual([
      { kind: 'context', oldLine: 1, newLine: 1, text: 'a' },
      { kind: 'remove', oldLine: 2, text: 'b' },
      { kind: 'add', newLine: 2, text: 'B' },
      { kind: 'context', oldLine: 3, newLine: 3, text: 'c' },
      { kind: 'add', newLine: 4, text: 'd' }
    ])
  })

  it('filters by a path prefix relative to the repository top', async () => {
    const root = await repo()
    mkdirSync(join(root, 'specs'))
    writeFileSync(join(root, 'specs', 'a.md'), 'x\n')
    writeFileSync(join(root, 'mod.txt'), 'changed\n')
    const status = await changesStatus(context(), join(root), 'uncommitted', ['specs/'])
    expect('files' in status && status.files.map(file => file.path)).toEqual(['specs/a.md'])
  })
})

describe('changes-03 the branch against its base', () => {
  it('lists the branch commit and the uncommitted edit against the merge-base', async () => {
    const root = await repo()
    await git(root, ['checkout', '-q', '-b', 'feature'])
    writeFileSync(join(root, 'committed.txt'), 'c\n')
    await git(root, ['add', 'committed.txt'])
    await commit(root, 'feature')
    writeFileSync(join(root, 'mod.txt'), 'edited\n')
    const status = await changesStatus(context(), root, 'branch')
    expect('files' in status && status.files.map(file => file.path).sort()).toEqual(['committed.txt', 'mod.txt'])
  })

  it('uses a worktree base ref when one is given', async () => {
    const root = await repo()
    await git(root, ['branch', 'trunk'])
    await git(root, ['checkout', '-q', '-b', 'feature'])
    writeFileSync(join(root, 'x.txt'), 'x\n')
    await git(root, ['add', 'x.txt'])
    await commit(root, 'x')
    await git(root, ['branch', '-q', '-D', 'main'])
    const status = await changesStatus({ root: temp('harness-data-'), baseRefOf: () => 'trunk' }, root, 'branch')
    expect('files' in status && status.files.map(file => file.path)).toEqual(['x.txt'])
  })

  it('is unavailable with only an orphan branch', async () => {
    const root = temp('harness-orphan-')
    await git(root, ['init', '-q', '-b', 'lonely'])
    writeFileSync(join(root, 'a.txt'), 'a\n')
    await git(root, ['add', '.'])
    await commit(root, 'only')
    expect(await changesStatus(context(), root, 'branch')).toEqual({ unavailable: 'no-base' })
  })
})

const board = (frames: Array<{ id: string; name: string; label: string }>) => JSON.stringify({
  type: 'excalidraw',
  elements: frames.flatMap(frame => [
    { id: frame.id, type: 'frame', name: frame.name },
    { id: `${frame.id}-box`, type: 'rectangle', frameId: frame.id, boundElements: [{ id: `${frame.id}-text`, type: 'text' }] },
    { id: `${frame.id}-text`, type: 'text', frameId: frame.id, containerId: `${frame.id}-box`, text: frame.label }
  ])
})

describe('changes-04 boards and large files', () => {
  it('summarises a board by frame, marks binaries and truncates large files', async () => {
    const root = await repo()
    mkdirSync(join(root, 'specs'))
    writeFileSync(join(root, 'specs', 'user-flow.excalidraw'), board([{ id: 'f1', name: 'Share', label: 'one' }]))
    writeFileSync(join(root, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]))
    writeFileSync(join(root, 'big.txt'), 'small\n')
    await git(root, ['add', '.'])
    await commit(root, 'more')
    writeFileSync(join(root, 'specs', 'user-flow.excalidraw'), board([{ id: 'f1', name: 'Share', label: 'two' }, { id: 'f2', name: 'Open', label: 'new' }]))
    writeFileSync(join(root, 'pic.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 9, 9, 9]))
    writeFileSync(join(root, 'big.txt'), 'line of text\n'.repeat(170_000))

    const boardDiff = await changesDiff(context(), root, 'uncommitted', 'specs/user-flow.excalidraw')
    expect('board' in boardDiff && boardDiff.board?.frames).toEqual([{ name: 'Share', kind: 'changed' }, { name: 'Open', kind: 'added' }])
    const png = await changesDiff(context(), root, 'uncommitted', 'pic.png')
    expect(png).toMatchObject({ binary: true, hunks: [] })
    const status = await changesStatus(context(), root, 'uncommitted')
    expect('files' in status && status.files.find(file => file.path === 'pic.png')?.binary).toBe(true)
    const big = await changesDiff(context(), root, 'uncommitted', 'big.txt')
    expect(big).toMatchObject({ truncated: true, hunks: [] })
  })
})

describe('changes-08 outside git', () => {
  it('is unavailable with not-git', async () => {
    const folder = temp('harness-plain-')
    expect(await changesStatus(context(), folder, 'uncommitted')).toEqual({ unavailable: 'not-git' })
    expect(await changesStatus(context(), folder, 'branch')).toEqual({ unavailable: 'not-git' })
  })
})

describe('changes methods', () => {
  it('refuse a folder that is not a project, worktree or conversation folder', async () => {
    const root = await repo()
    const methods = changesMethods({ root: () => temp('harness-data-') })
    await expect(methods['changes.status']({ cwd: root, scope: 'uncommitted' })).rejects.toThrow(/not a known/)
    const known = changesMethods({ root: () => temp('harness-data-'), worktrees: async () => [{ path: root, baseRef: 'main' }] })
    await expect(known['changes.status']({ cwd: root, scope: 'uncommitted' })).resolves.toMatchObject({ files: [] })
    await expect(known['changes.diff']({ cwd: root, scope: 'uncommitted', path: '../x' })).rejects.toThrow(/inside the repository/)
  })
})

// ---- A real run (fake Pi session) in a git folder ----

const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms))

function writingSession(cwd: string, writes: Array<{ id: string; tool: 'write' | 'edit'; path: string; text: string }>): PiSessionLike {
  let listener: (event: PiEvent) => void = () => undefined
  return {
    sessionId: 'native-changes',
    subscribe: fn => { listener = fn; return () => undefined },
    prompt: async () => {
      for (const write of writes) {
        listener({ type: 'tool_execution_start', toolCallId: write.id, toolName: write.tool, args: { path: write.path } })
        writeFileSync(join(cwd, write.path), write.text)
        listener({ type: 'tool_execution_end', toolCallId: write.id, toolName: write.tool, isError: false })
      }
      listener({ type: 'message_start', message: { role: 'assistant' } })
      listener({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } })
    },
    sendCustomMessage: async () => undefined,
    abort: async () => undefined,
    dispose: () => undefined
  }
}

async function runIn(cwd: string, writes: Parameters<typeof writingSession>[1]) {
  const harness = createHarness({
    dataRoot: temp('harness-data-'), stateDir: temp('harness-state-'), secrets: memorySecretStore(),
    sessionFactory: async () => writingSession(cwd, writes)
  })
  harnesses.push(harness)
  harness.accounts.create('Main', 'apiKey')
  const events: RunEvent[] = []
  harness.runs.listen(event => void events.push(event))
  await harness.sessions.run({ run: { id: 'turn-1', sessionId: 's-1' }, cwd, sessionDir: join(harness.env.root, 'sessions', 's-1'), text: 'write a.ts', caller: { agentId: 'a', agentName: 'A', actor: 'Code' }, tools: { allow: ['read', 'write', 'edit'], gated: [] } })
  for (let i = 0; i < 100 && !['completed', 'failed', 'interrupted'].includes(loadRun(harness.env.root, 'turn-1').status); i++) await tick()
  return { harness, events }
}

describe('changes-02 and changes-06 a turn', () => {
  it('records both snapshots and the change summary, and its scope ignores later edits', async () => {
    const root = await repo()
    writeFileSync(join(root, 'b.ts'), 'b\n')
    await git(root, ['add', 'b.ts'])
    await commit(root, 'b')
    const { harness, events } = await runIn(root, [{ id: 'w1', tool: 'write', path: 'a.ts', text: 'export const a = 1\n' }, { id: 'e1', tool: 'edit', path: 'mod.txt', text: 'a\nb\nc\nz\n' }])
    const record = loadRun(harness.env.root, 'turn-1')
    expect(record.status).toBe('completed')
    expect(record.workspaceSnapshot?.commit).toBeTruthy()
    expect(record.workspaceSnapshotEnd?.commit).toBeTruthy()
    expect(record.changeSummary).toEqual({ files: 2, additions: 2, deletions: 0 })
    // changes-06: a new file is added, an existing one modified.
    expect(events.filter(event => event.type === 'file.changed').map(event => event.payload)).toEqual([
      { path: 'a.ts', change: 'added' },
      { path: 'mod.txt', change: 'modified' }
    ])

    writeFileSync(join(root, 'b.ts'), 'person edit\n')
    const turn = await changesStatus({ root: harness.env.root }, root, { turn: 'turn-1' })
    expect('files' in turn && turn.files.map(file => file.path).sort()).toEqual(['a.ts', 'mod.txt'])
    expect('since' in turn && turn.since).toBe(false)

    updateRun(harness.env.root, 'turn-1', entry => { delete entry.workspaceSnapshotEnd })
    const since = await changesStatus({ root: harness.env.root }, root, { turn: 'turn-1' })
    expect('since' in since && since.since).toBe('since-start')
    expect('files' in since && since.files.map(file => file.path).sort()).toEqual(['a.ts', 'b.ts', 'mod.txt'])
  })

  it('changes-08: a turn outside git has no change summary', async () => {
    const folder = temp('harness-plain-')
    const { harness } = await runIn(folder, [{ id: 'w1', tool: 'write', path: 'a.ts', text: 'a\n' }])
    expect(loadRun(harness.env.root, 'turn-1').changeSummary).toBeUndefined()
  })
})

describe('files.readBytes and files.writeBytes', () => {
  it('reads and replaces a binary file in a known folder, refusing a stale hash and paths outside it', async () => {
    const root = await repo()
    mkdirSync(join(root, '.xagent', 'plan', 's', 'designs'), { recursive: true })
    writeFileSync(join(root, '.xagent', 'plan', 's', 'designs', 'x.fig'), Buffer.from([1, 2, 3]))
    const methods = changesMethods({ root: () => temp('harness-data-'), worktrees: async () => [{ path: root, baseRef: 'main' }] })
    const read = await methods['files.readBytes']({ cwd: root, path: '.xagent/plan/s/designs/x.fig' }) as { data: string; hash: string }
    expect(Buffer.from(read.data, 'base64')).toEqual(Buffer.from([1, 2, 3]))
    await expect(methods['files.writeBytes']({ cwd: root, path: '.xagent/plan/s/designs/x.fig', data: Buffer.from([9]).toString('base64'), expectedHash: 'stale' })).rejects.toThrow(/changed since/)
    await methods['files.writeBytes']({ cwd: root, path: '.xagent/plan/s/designs/x.fig', data: Buffer.from([9]).toString('base64'), expectedHash: read.hash })
    expect(readFileSync(join(root, '.xagent', 'plan', 's', 'designs', 'x.fig'))).toEqual(Buffer.from([9]))
    await expect(methods['files.readBytes']({ cwd: root, path: '../x' })).rejects.toThrow(/inside the folder/)
    await expect(changesMethods({ root: () => temp('harness-data-') })['files.readBytes']({ cwd: root, path: 'mod.txt' })).rejects.toThrow(/not a known/)
  })
})
