import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { git, gitText } from '../worktrees/git'
import { runSpecsCli } from './cli'
import { approvalOf, checkSpecs, commitSpec } from './specs'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const temp = (prefix: string) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); roots.push(dir); return dir }
const id = ['-c', 'user.name=t', '-c', 'user.email=t@t']

const board = (name: string, arrow: 'bound' | 'unbound' | 'none' = 'none', duplicate = false) => JSON.stringify({
  type: 'excalidraw',
  elements: [
    { id: 'f', type: 'frame', name },
    { id: 'a', type: 'rectangle', frameId: 'f', boundElements: arrow === 'bound' ? [{ id: 'arrow', type: 'arrow' }] : [] },
    { id: duplicate ? 'a' : 'b', type: 'rectangle', frameId: 'f', boundElements: arrow === 'bound' ? [{ id: 'arrow', type: 'arrow' }] : [] },
    ...(arrow === 'none' ? [] : [{ id: 'arrow', type: 'arrow', frameId: 'f', points: [[0, 0], [1, 1]], startBinding: { elementId: 'a' }, ...(arrow === 'bound' ? { endBinding: { elementId: 'b' } } : {}) }])
  ]
})

function specRoot(root: string, options: { boardText?: string; specText?: string } = {}) {
  mkdirSync(join(root, 'specs', 'share'), { recursive: true })
  writeFileSync(join(root, 'specs', 'share', 'spec.md'), options.specText ?? '# Share\n')
  writeFileSync(join(root, 'specs', 'user-flow.excalidraw'), options.boardText ?? board('User flow', 'bound'))
  writeFileSync(join(root, 'specs', 'data-flow.excalidraw'), board('Data flow'))
  writeFileSync(join(root, 'specs', 'GLOSSARY.md'), '# Glossary\n')
}

async function repo(): Promise<string> {
  const root = temp('specs-repo-')
  await git(root, ['init', '-q', '-b', 'main'])
  writeFileSync(join(root, 'README.md'), 'readme\n')
  writeFileSync(join(root, 'app.ts'), 'one\n')
  await git(root, ['add', '.'])
  await git(root, [...id, 'commit', '-q', '-m', 'init'])
  return root
}

describe('specflow-06 xagent specs check', () => {
  it('passes a valid root and names each problem with its path', async () => {
    const valid = temp('specs-ok-')
    specRoot(valid)
    const out: string[] = []
    expect(await runSpecsCli(['check', valid], { write: text => void out.push(text) })).toBe(0)
    expect(out.join('')).toMatch(/Specs OK: 1 spec/)

    const missing = temp('specs-missing-')
    mkdirSync(join(missing, 'specs'))
    expect(checkSpecs(missing).problems).toContainEqual({ path: 'specs/', message: 'has no <capability>/spec.md' })

    const unbound = temp('specs-arrow-')
    specRoot(unbound, { boardText: board('User flow', 'unbound') })
    expect(checkSpecs(unbound).problems.map(problem => `${problem.path}: ${problem.message}`)).toEqual([expect.stringMatching(/^specs\/user-flow\.excalidraw: has an unbound arrow/)])

    const duplicate = temp('specs-dup-')
    specRoot(duplicate, { boardText: board('User flow', 'none', true) })
    expect(checkSpecs(duplicate).problems[0]).toMatchObject({ path: 'specs/user-flow.excalidraw', message: expect.stringMatching(/duplicate element IDs/) })

    const conflict = temp('specs-conflict-')
    specRoot(conflict, { specText: '# Share\n<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> other\n' })
    const errors: string[] = []
    expect(await runSpecsCli(['check', conflict], { error: text => void errors.push(text) })).toBe(1)
    expect(errors.join('')).toContain('specs/share/spec.md:2: has a conflict marker')
  })
})

describe('specflow-02 approving commits only the spec', () => {
  it('commits only the spec paths with the trailer, leaves other work byte for byte, runs no hook, and records a second approval as an empty commit', async () => {
    const root = await repo()
    writeFileSync(join(root, 'staged.ts'), 'staged\n')
    await git(root, ['add', 'staged.ts'])
    writeFileSync(join(root, 'app.ts'), 'unstaged edit\n')
    mkdirSync(join(root, '.git', 'hooks'), { recursive: true })
    writeFileSync(join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\ntouch hook-ran\nexit 1\n')
    chmodSync(join(root, '.git', 'hooks', 'pre-commit'), 0o755)
    specRoot(root)
    const before = { status: await gitText(root, ['status', '--porcelain']), staged: await gitText(root, ['diff', '--cached', '--', 'staged.ts']) }
    const parent = await gitText(root, ['rev-parse', 'HEAD'])

    const result = await commitSpec('share', root)
    expect(await gitText(root, ['rev-parse', 'HEAD'])).toBe(result.commit)
    expect((await gitText(root, ['diff', '--name-only', parent, result.commit])).split('\n').sort()).toEqual(['specs/GLOSSARY.md', 'specs/data-flow.excalidraw', 'specs/share/spec.md', 'specs/user-flow.excalidraw'])
    expect(await gitText(root, ['show', '-s', '--format=%(trailers:key=Spec-Approved,valueonly)', result.commit])).toBe('share')
    expect(await gitText(root, ['show', '-s', '--format=%s', result.commit])).toBe('Spec: share')
    expect(await gitText(root, ['diff', '--cached', '--', 'staged.ts'])).toBe(before.staged)
    expect(readFileSync(join(root, 'app.ts'), 'utf8')).toBe('unstaged edit\n')
    expect(await gitText(root, ['status', '--porcelain'])).toBe(before.status.split('\n').filter(line => !line.includes('specs/')).join('\n'))
    expect(() => readFileSync(join(root, 'hook-ran'))).toThrow()

    const again = await commitSpec('share', root)
    expect(again.empty).toBe(true)
    expect(await gitText(root, ['rev-parse', `${again.commit}^`])).toBe(result.commit)
    expect(await gitText(root, ['diff', '--name-only', result.commit, again.commit])).toBe('')
    expect(await gitText(root, ['show', '-s', '--format=%(trailers:key=Spec-Approved,valueonly)', again.commit])).toBe('share')
  })

  it('writes Spec-Root for a nested spec root', async () => {
    const root = await repo()
    mkdirSync(join(root, 'v1'))
    specRoot(join(root, 'v1'))
    const result = await commitSpec('share', join(root, 'v1'))
    expect(await gitText(root, ['show', '-s', '--format=%(trailers:key=Spec-Root,valueonly)', result.commit])).toBe('v1')
    expect(await gitText(root, ['diff', '--name-only', 'HEAD^', 'HEAD'])).toContain('v1/specs/share/spec.md')
  })
})

describe('specflow-03 unsafe states are refused', () => {
  async function refused(prepare: (root: string) => Promise<void>, reason: RegExp) {
    const root = await repo()
    specRoot(root)
    await prepare(root)
    const head = (await git(root, ['rev-parse', 'HEAD'], { allowFail: true })).stdout.trim()
    const errors: string[] = []
    expect(await runSpecsCli(['commit', 'share'], { cwd: root, error: text => void errors.push(text) })).toBe(1)
    expect(errors.join('')).toMatch(reason)
    expect((await git(root, ['rev-parse', 'HEAD'], { allowFail: true })).stdout.trim()).toBe(head)
  }

  it('refuses a detached HEAD', () => refused(async root => { await git(root, ['checkout', '-q', '--detach']) }, /detached/))
  it('refuses a merge in progress', () => refused(async root => {
    await git(root, ['checkout', '-q', '-b', 'side'])
    writeFileSync(join(root, 'app.ts'), 'side\n')
    await git(root, [...id, 'commit', '-q', '-am', 'side'])
    await git(root, ['checkout', '-q', 'main'])
    writeFileSync(join(root, 'app.ts'), 'main\n')
    await git(root, [...id, 'commit', '-q', '-am', 'main'])
    await git(root, [...id, 'merge', 'side'], { allowFail: true })
  }, /merge is in progress/))
  it('refuses a conflicted spec file', () => refused(async root => {
    await git(root, ['add', 'specs'])
    await git(root, [...id, 'commit', '-q', '-m', 'spec'])
    await git(root, ['checkout', '-q', '-b', 'side'])
    writeFileSync(join(root, 'specs', 'GLOSSARY.md'), '# Side\n')
    await git(root, [...id, 'commit', '-q', '-am', 'side'])
    await git(root, ['checkout', '-q', 'main'])
    writeFileSync(join(root, 'specs', 'GLOSSARY.md'), '# Main\n')
    await git(root, [...id, 'commit', '-q', '-am', 'main'])
    await git(root, [...id, 'merge', 'side'], { allowFail: true })
    await git(root, ['merge', '--abort'], { allowFail: true })
    // A conflict left in the index without a merge in progress.
    await git(root, [...id, 'merge', 'side'], { allowFail: true })
    rmSync(join(root, '.git', 'MERGE_HEAD'), { force: true })
  }, /conflict/))
  it('refuses a failing check', () => refused(async root => { writeFileSync(join(root, 'specs', 'user-flow.excalidraw'), board('User flow', 'unbound')) }, /do not pass xagent specs check/))
})

describe('specflow-04 tickets come from the approval commit', () => {
  it('returns the newer approval with the older as its baseline, and falls back to the old ref', async () => {
    const root = await repo()
    specRoot(root)
    const first = await commitSpec('share', root)
    writeFileSync(join(root, 'specs', 'share', 'spec.md'), '# Share v2\n')
    const second = await commitSpec('share', root)
    expect(await approvalOf('share', root)).toEqual({ approval: second.commit, baseline: first.commit, legacy: false })

    const old = await repo()
    specRoot(old)
    await git(old, ['add', 'specs'])
    await git(old, [...id, 'commit', '-q', '-m', 'legacy approval'])
    const legacy = await gitText(old, ['rev-parse', 'HEAD'])
    await git(old, ['update-ref', 'refs/xingular/visual-spec/approved', legacy])
    writeFileSync(join(old, 'specs', 'share', 'spec.md'), '# Share v2\n')
    const next = await commitSpec('share', old)
    expect(await approvalOf('share', old)).toEqual({ approval: next.commit, baseline: legacy, legacy: false })
    expect(await approvalOf('missing', old)).toEqual({ approval: null, baseline: null, legacy: false })
  })
})
