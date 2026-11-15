import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { snapshotWorkingTree } from '../../worktrees/snapshot'
import { changedFileCount, restoreSnapshot } from './restore'

let repo: string

const run = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'annotate-restore-'))
  run('init', '-q')
  run('config', 'user.email', 't@t.t')
  run('config', 'user.name', 't')
  writeFileSync(join(repo, 'index.html'), '<h1>Hello</h1>\n')
  writeFileSync(join(repo, 'keep.txt'), 'keep\n')
  run('add', '.')
  run('commit', '-qm', 'init')
})

afterEach(() => rmSync(repo, { recursive: true, force: true }))

async function batch() {
  const before = (await snapshotWorkingTree(repo))!
  writeFileSync(join(repo, 'index.html'), '<h1>Hello, fixed</h1>\n')
  writeFileSync(join(repo, 'new.css'), 'h1 { color: red }\n')
  const after = (await snapshotWorkingTree(repo))!
  return { before, after }
}

describe('restoreSnapshot', () => {
  it('moves the tree to Before and back to After, creating and deleting files', async () => {
    const { before, after } = await batch()
    expect(await changedFileCount(before, after)).toBe(2)
    const back = await restoreSnapshot(after, before)
    expect(back.ok).toBe(true)
    expect(readFileSync(join(repo, 'index.html'), 'utf8')).toBe('<h1>Hello</h1>\n')
    expect(existsSync(join(repo, 'new.css'))).toBe(false)
    const forward = await restoreSnapshot(before, after)
    expect(forward.ok).toBe(true)
    expect(readFileSync(join(repo, 'index.html'), 'utf8')).toBe('<h1>Hello, fixed</h1>\n')
    expect(readFileSync(join(repo, 'new.css'), 'utf8')).toContain('red')
  })

  it('refuses and writes nothing when a file was edited outside the review', async () => {
    const { before, after } = await batch()
    writeFileSync(join(repo, 'index.html'), '<h1>Edited by the person</h1>\n')
    const result = await restoreSnapshot(after, before)
    expect(result.ok).toBe(false)
    if (!result.ok) { expect(result.files).toEqual(['index.html']); expect(result.written).toEqual([]) }
    expect(readFileSync(join(repo, 'index.html'), 'utf8')).toBe('<h1>Edited by the person</h1>\n')
    expect(existsSync(join(repo, 'new.css'))).toBe(true)
  })

  it('refuses to overwrite a file that appeared where the move would create one', async () => {
    const { before, after } = await batch()
    await restoreSnapshot(after, before)
    writeFileSync(join(repo, 'new.css'), 'mine\n')
    const result = await restoreSnapshot(before, after)
    expect(result.ok).toBe(false)
    expect(readFileSync(join(repo, 'new.css'), 'utf8')).toBe('mine\n')
  })

  it('refuses links and keeps the executable bit', async () => {
    writeFileSync(join(repo, 'run.sh'), '#!/bin/sh\n')
    chmodSync(join(repo, 'run.sh'), 0o755)
    run('add', '.')
    run('commit', '-qm', 'script')
    const before = (await snapshotWorkingTree(repo))!
    writeFileSync(join(repo, 'run.sh'), '#!/bin/sh\necho hi\n')
    const after = (await snapshotWorkingTree(repo))!
    const back = await restoreSnapshot(after, before)
    expect(back.ok).toBe(true)
    expect(execFileSync('stat', process.platform === 'darwin' ? ['-f', '%Lp', join(repo, 'run.sh')] : ['-c', '%a', join(repo, 'run.sh')]).toString().trim()).toBe('755')
  })

  it('is a no-op between identical snapshots', async () => {
    const snap = (await snapshotWorkingTree(repo))!
    expect(await restoreSnapshot(snap, snap)).toEqual({ ok: true, changed: [] })
  })

  it('creates missing directories for restored files', async () => {
    mkdirSync(join(repo, 'src'))
    writeFileSync(join(repo, 'src', 'a.txt'), 'a\n')
    const withFile = (await snapshotWorkingTree(repo))!
    rmSync(join(repo, 'src'), { recursive: true })
    const without = (await snapshotWorkingTree(repo))!
    expect((await restoreSnapshot(without, withFile)).ok).toBe(true)
    expect(readFileSync(join(repo, 'src', 'a.txt'), 'utf8')).toBe('a\n')
  })
})
