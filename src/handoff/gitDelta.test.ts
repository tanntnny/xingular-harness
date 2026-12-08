import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { captureGitDelta, hydrateGitDelta } from './gitDelta'

const dirs: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('GitWorkspaceDelta capture & zero-clobber worktree hydration', () => {
  it('transfers unpushed commits, staged edits, unstaged edits, and untracked files into a clean worktree on Machine B', () => {
    const origin = tempDir('xagent-git-origin-')
    const repoA = tempDir('xagent-git-a-')
    const repoB = tempDir('xagent-git-b-')

    git(origin, ['init', '--bare', '-b', 'main'])
    git(repoA, ['clone', origin, '.'])
    git(repoA, ['checkout', '-b', 'main'])
    writeFileSync(join(repoA, 'app.ts'), 'export const v = 1\n')
    writeFileSync(join(repoA, '.gitignore'), 'ignored.log\n')
    git(repoA, ['add', '.'])
    git(repoA, ['commit', '-m', 'initial'])
    git(repoA, ['push', '-u', 'origin', 'main'])

    // Machine B clones the shared origin and stays clean on main.
    git(repoB, ['clone', origin, '.'])
    writeFileSync(join(repoB, 'local-wip.txt'), 'must not be touched')

    // On Machine A: make an unpushed commit + staged edit + unstaged edit + untracked file + ignored file.
    writeFileSync(join(repoA, 'feature.ts'), 'export const feat = "committed-unpushed"\n')
    git(repoA, ['add', 'feature.ts'])
    git(repoA, ['commit', '-m', 'unpushed local commit'])

    writeFileSync(join(repoA, 'app.ts'), 'export const v = 2\n')
    git(repoA, ['add', 'app.ts'])
    writeFileSync(join(repoA, 'app.ts'), 'export const v = 3\n')
    mkdirSync(join(repoA, 'notes'), { recursive: true })
    writeFileSync(join(repoA, 'notes', 'scratch.md'), 'untracked note')
    writeFileSync(join(repoA, 'ignored.log'), 'should be skipped')

    const delta = captureGitDelta(repoA)
    expect(delta.bundleB64).toBeTruthy()
    expect(delta.stagedPatchB64).toBeTruthy()
    expect(delta.unstagedPatchB64).toBeTruthy()
    expect(delta.untracked.map((u) => u.relPath)).toEqual(['notes/scratch.md'])

    // Hydrate onto Machine B -> creates fresh worktree without touching repoB's main checkout.
    const hydrated = hydrateGitDelta(repoB, delta, 'handoff-abc12345')
    expect(hydrated.branch).toBe('xagent/handoff-handoffa')
    expect(hydrated.appliedUntracked).toBe(1)

    // Verify Machine B's original checkout was completely untouched!
    expect(readFileSync(join(repoB, 'app.ts'), 'utf8')).toBe('export const v = 1\n')
    expect(readFileSync(join(repoB, 'local-wip.txt'), 'utf8')).toBe('must not be touched')
    expect(existsSync(join(repoB, 'feature.ts'))).toBe(false)

    // Verify the hydrated worktree matches Machine A's exact state!
    expect(readFileSync(join(hydrated.worktreePath, 'feature.ts'), 'utf8')).toBe('export const feat = "committed-unpushed"\n')
    expect(readFileSync(join(hydrated.worktreePath, 'app.ts'), 'utf8')).toBe('export const v = 3\n')
    expect(git(hydrated.worktreePath, ['show', ':app.ts'])).toBe('export const v = 2')
    expect(readFileSync(join(hydrated.worktreePath, 'notes', 'scratch.md'), 'utf8')).toBe('untracked note')
    expect(existsSync(join(hydrated.worktreePath, 'ignored.log'))).toBe(false)
  })
})
