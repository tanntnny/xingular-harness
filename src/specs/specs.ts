// The spec workflow without a review screen (specs/spec-workflow): `xagent specs check` checks a
// spec root, and `xagent specs commit <capability>` records the person's approval as a commit that
// holds only the capability's spec paths and carries `Spec-Approved: <capability>`. The commit is made
// through a throwaway index, runs no hooks, and moves the branch with a compare-and-swap, so every other
// staged or unstaged change stays exactly as it was.
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'

import { validateBoard } from '../changes/boards'
import { git, gitText } from '../worktrees/git'

export const SPEC_BOARDS = ['user-flow.excalidraw', 'data-flow.excalidraw'] as const
export const CAPABILITY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface SpecProblem { path: string; message: string }
export interface SpecCheck { root: string; prefix: string; specs: string[]; problems: SpecProblem[] }

const opts = { isolated: true, timeoutMs: 15_000, env: { GIT_OPTIONAL_LOCKS: '0' } }
const isDir = (path: string) => { try { const stat = lstatSync(path); return stat.isDirectory() && !stat.isSymbolicLink() } catch { return false } }
const ROOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/

/** The folder that holds `specs/`: the folder itself, or the one top-level folder with a `specs/` (such as `v1/`). */
export function specRootOf(folder: string): { dir: string; prefix: string } {
  const base = realpathSync(folder)
  if (isDir(join(base, 'specs'))) return { dir: base, prefix: '' }
  const found = readdirSync(base, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && ROOT_NAME.test(entry.name) && entry.name !== 'node_modules' && isDir(join(base, entry.name, 'specs')))
    .map(entry => entry.name).sort()
  if (found.length > 1) throw new Error(`Several folders have specs (${found.map(name => `${name}/specs`).join(', ')}). Name the one to check.`)
  return found.length ? { dir: join(base, found[0]!), prefix: found[0]! } : { dir: base, prefix: '' }
}

const CONFLICT = /^(<{7} |={7}$|>{7} )/u

function conflictLines(text: string): number[] {
  return text.split('\n').flatMap((line, index) => CONFLICT.test(line) ? [index + 1] : [])
}

/** Checks a spec root: at least one `specs/*\/spec.md`, two valid boards, no conflict markers. */
export function checkSpecs(folder: string): SpecCheck {
  const { dir, prefix } = specRootOf(folder)
  const show = (path: string) => (prefix ? `${prefix}/${path}` : path)
  const problems: SpecProblem[] = []
  const specsDir = join(dir, 'specs')
  const specs = isDir(specsDir)
    ? readdirSync(specsDir, { withFileTypes: true }).filter(entry => entry.isDirectory() && existsSync(join(specsDir, entry.name, 'spec.md'))).map(entry => `specs/${entry.name}/spec.md`).sort()
    : []
  if (!specs.length) problems.push({ path: show('specs/'), message: 'has no <capability>/spec.md' })
  for (const board of SPEC_BOARDS) {
    const path = `specs/${board}`
    const full = join(dir, path)
    if (!existsSync(full)) { problems.push({ path: show(path), message: 'is missing' }); continue }
    const text = readFileSync(full, 'utf8')
    const markers = conflictLines(text)
    if (markers.length) { problems.push({ path: `${show(path)}:${markers[0]}`, message: 'has a conflict marker' }); continue }
    try { validateBoard(text, show(path)) } catch (error) { problems.push({ path: show(path), message: (error instanceof Error ? error.message : String(error)).replace(`${show(path)} `, '') }) }
  }
  for (const path of [...specs, ...(existsSync(join(dir, 'specs', 'GLOSSARY.md')) ? ['specs/GLOSSARY.md'] : [])]) {
    const markers = conflictLines(readFileSync(join(dir, path), 'utf8'))
    if (markers.length) problems.push({ path: `${show(path)}:${markers[0]}`, message: 'has a conflict marker' })
  }
  return { root: dir, prefix, specs, problems }
}

export function formatCheck(check: SpecCheck): string {
  if (!check.problems.length) return `Specs OK: ${check.specs.length} spec${check.specs.length === 1 ? '' : 's'} and both boards${check.prefix ? ` in ${check.prefix}/specs` : ''}.\n`
  return `${check.problems.map(problem => `${problem.path}: ${problem.message}`).join('\n')}\n`
}

export interface SpecCommit { commit: string; branch: string; paths: string[]; empty: boolean }

async function inProgress(repo: string): Promise<string | null> {
  for (const [name, what] of [['MERGE_HEAD', 'a merge'], ['REBASE_HEAD', 'a rebase'], ['rebase-merge', 'a rebase'], ['rebase-apply', 'a rebase'], ['CHERRY_PICK_HEAD', 'a cherry-pick'], ['REVERT_HEAD', 'a revert']] as const) {
    const path = await gitText(repo, ['rev-parse', '--git-path', name], opts)
    if (existsSync(resolve(repo, path))) return what
  }
  return null
}

/**
 * Commits the approved spec of one capability: only its spec paths, as they are in the working tree,
 * on top of HEAD, with `Spec-Approved: <capability>`. Throws, leaving the branch where it was, when it
 * cannot commit safely.
 */
export async function commitSpec(capability: string, folder: string): Promise<SpecCommit> {
  if (!CAPABILITY.test(capability)) throw new Error('Name the capability in lowercase kebab case, such as share-links.')
  const top = await git(folder, ['rev-parse', '--show-toplevel'], { ...opts, allowFail: true })
  if (top.code !== 0) throw new Error('xagent specs commit needs a git checkout.')
  const repo = realpathSync(top.stdout.trim())
  const real = realpathSync(folder)
  const root = specRootOf(real === repo ? repo : real)
  const prefix = relative(repo, root.dir).split(sep).join('/')
  const at = (path: string) => (prefix ? `${prefix}/${path}` : path)
  if (!existsSync(join(root.dir, 'specs', capability, 'spec.md'))) throw new Error(`${at(`specs/${capability}/spec.md`)} does not exist.`)
  const check = checkSpecs(root.dir)
  if (check.problems.length) throw new Error(`The specs do not pass xagent specs check:\n${formatCheck(check).trimEnd()}`)
  const branch = await git(repo, ['symbolic-ref', '-q', 'HEAD'], { ...opts, allowFail: true })
  if (branch.code !== 0) throw new Error('HEAD is detached. Check out a branch before approving the spec.')
  const ref = branch.stdout.trim()
  const busy = await inProgress(repo)
  if (busy) throw new Error(`${busy[0]!.toUpperCase()}${busy.slice(1)} is in progress. Finish or abort it before approving the spec.`)
  const paths = [`specs/${capability}/`, ...SPEC_BOARDS.map(board => `specs/${board}`), ...(existsSync(join(root.dir, 'specs', 'GLOSSARY.md')) ? ['specs/GLOSSARY.md'] : [])].map(at)
  const conflicted = (await gitText(repo, ['diff', '--name-only', '--diff-filter=U', '--', ...paths], opts)).split('\n').filter(Boolean)
  if (conflicted.length) throw new Error(`The spec paths have conflicts: ${conflicted.join(', ')}. Resolve them first.`)
  const head = await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { ...opts, allowFail: true })
  const parent = head.code === 0 ? head.stdout.trim() : null
  const scratch = mkdtempSync(join(tmpdir(), 'xagent-spec-commit-'))
  try {
    const env = { ...opts.env, GIT_INDEX_FILE: join(scratch, 'index') }
    if (parent) await git(repo, ['read-tree', parent], { ...opts, env })
    await git(repo, ['add', '-A', '--', ...paths], { ...opts, env })
    const tree = await gitText(repo, ['write-tree'], { ...opts, env })
    const empty = parent ? tree === await gitText(repo, ['rev-parse', `${parent}^{tree}`], opts) : false
    const sign = (await git(repo, ['config', '--bool', 'commit.gpgsign'], { ...opts, allowFail: true })).stdout.trim() === 'true'
    const message = `Spec: ${capability}\n\nSpec-Approved: ${capability}${prefix ? `\nSpec-Root: ${prefix}` : ''}\n`
    const commit = await gitText(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), sign ? '-S' : '--no-gpg-sign', '-F', '-'], { ...opts, input: message })
    await git(repo, ['update-ref', '-m', `spec approval: ${capability}`, ref, commit, parent ?? '0'.repeat(commit.length)], opts)
    // The real index now agrees with the new commit on the spec paths; everything else in it is untouched.
    await git(repo, ['reset', '-q', commit, '--', ...paths], { ...opts, allowFail: true })
    return { commit, branch: ref.replace(/^refs\/heads\//, ''), paths, empty }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** The latest approval of a capability on the current branch, and its baseline (specs/spec-workflow, specflow-04). */
export async function approvalOf(capability: string, folder: string, legacyRef = 'refs/xingular/visual-spec/approved'): Promise<{ approval: string | null; baseline: string | null; legacy: boolean }> {
  const grep = `^Spec-Approved: ${capability}$`
  const found = (await git(folder, ['log', '--format=%H', `--grep=${grep}`, 'HEAD'], { ...opts, allowFail: true })).stdout.split('\n').filter(Boolean)
  const legacy = (await git(folder, ['log', '-1', '--format=%H', legacyRef, '--', `specs/${capability}/spec.md`], { ...opts, allowFail: true })).stdout.trim() || null
  if (!found.length) return { approval: legacy, baseline: null, legacy: Boolean(legacy) }
  return { approval: found[0]!, baseline: found[1] ?? legacy, legacy: false }
}
