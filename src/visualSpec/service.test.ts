import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { APPROVED_SPEC_REF, SPEC_BOARDS } from './contracts'
import { visualSpecMethods } from './methods'
import { visualSpec } from './service'

const spec = 'specs/review/spec.md'
let home: string
let root: string
const exec = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const write = (path: string, content: string, cwd = root): void => {
  const out = join(cwd, path)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, content)
}
const board = (name: string, note = 'Open spec', version = 1): string => JSON.stringify({ type: 'excalidraw', version: 2, elements: [
  { id: 'review', type: 'frame', name }, { id: 'label', type: 'text', frameId: 'review', text: note, version }
] })
const fill = (text: string, note: string, cwd = root): void => {
  write(spec, text, cwd)
  write(SPEC_BOARDS[0], board('Review from Code', note), cwd)
  write(SPEC_BOARDS[1], board('Read approved snapshot', note), cwd)
}
const approve = async (cwd = root) => {
  const service = visualSpec(cwd)
  return (await service.approve((await service.compare()).token)).id
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'visual-spec-')))
  root = join(home, 'repo')
  mkdirSync(root)
  exec(root, 'init', '-q')
  write('code.txt', 'original')
  exec(root, 'add', 'code.txt')
  exec(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'initial')
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe('Visual Spec approved snapshots', () => {
  it('compares and restores every planning file while leaving branch and staged work alone', async () => {
    const service = visualSpec(root)
    const head = exec(root, 'rev-parse', 'HEAD')
    write('code.txt', 'staged')
    exec(root, 'add', 'code.txt')
    fill('# First\n', 'Open review')
    write('docs/GLOSSARY.md', 'Approval: saved design\n')
    const firstDraft = await service.compare()
    expect(firstDraft).toMatchObject({ base: null, target: null, canApprove: true })
    expect(firstDraft.changes).toHaveLength(4)
    const first = await approve()
    fill('# Second\n', 'Compare versions')
    write('docs/GLOSSARY.md', 'Approval: saved planning snapshot\n')
    const second = await approve()
    expect((await service.history()).revisions.map(({ id, baseline }) => [id, baseline])).toEqual([[second, first], [first, null]])
    const review = await service.compare(first, second)
    expect(review.changes).toContainEqual({ path: SPEC_BOARDS[0], kind: 'modified', frames: [{ name: 'Review from Code', kind: 'modified' }] })
    expect(await service.file(spec, review.token, first, second)).toEqual({ before: '# First\n', after: '# Second\n' })
    const preview = await service.previewRestore(first)
    expect(preview.dirty).toEqual([])
    expect(await service.restore(first, preview.token)).toEqual({ restored: ['docs/GLOSSARY.md', SPEC_BOARDS[1], spec, SPEC_BOARDS[0]] })
    expect(readFileSync(join(root, spec), 'utf8')).toBe('# First\n')
    expect(readFileSync(join(root, SPEC_BOARDS[0]), 'utf8')).toBe(board('Review from Code', 'Open review'))
    expect(readFileSync(join(root, SPEC_BOARDS[1]), 'utf8')).toBe(board('Read approved snapshot', 'Open review'))
    expect(exec(root, 'show', ':code.txt')).toBe('staged')
    expect(exec(root, 'rev-parse', 'HEAD')).toBe(head)
    expect(exec(root, 'rev-parse', APPROVED_SPEC_REF)).toBe(second)
  })

  it('refuses stale approval and restore, dirty affected files, and unsafe planning paths', async () => {
    const service = visualSpec(root)
    fill('First', 'First')
    const draft = await service.compare()
    write(spec, 'Changed since review')
    await expect(service.approve(draft.token)).rejects.toThrow(/changed/)
    const first = await approve()
    fill('Second', 'Second')
    await approve()
    const preview = await service.previewRestore(first)
    write(spec, 'Unsaved draft on disk')
    await expect(service.restore(first, preview.token)).rejects.toThrow(/stale/)
    const dirty = await service.previewRestore(first)
    expect(dirty.dirty).toEqual([spec])
    await expect(service.restore(first, dirty.token)).rejects.toThrow(/draft or staged edits/)
    const current = await service.compare()
    await expect(service.file('../code.txt', current.token)).rejects.toThrow('Visual Spec file')
    rmSync(join(root, 'specs/review'), { recursive: true })
    symlinkSync(home, join(root, 'specs/review'))
    await expect(service.compare()).rejects.toThrow(/symlink/)
  })

  it('refuses staged planning paths and unmerged entries', async () => {
    const service = visualSpec(root)
    fill('First', 'First')
    const first = await approve()
    fill('Second', 'Second')
    await approve()
    const preview = await service.previewRestore(first)
    exec(root, 'add', spec)
    await expect(service.restore(first, preview.token)).rejects.toThrow(/stale/)
    expect((await service.previewRestore(first)).dirty).toEqual([spec])
    const id = exec(root, 'rev-parse', `:${spec}`)
    const rows = `0 ${'0'.repeat(id.length)}\t${spec}\n100644 ${id} 1\t${spec}\n100644 ${id} 2\t${spec}\n`
    execFileSync('git', ['update-index', '--index-info'], { cwd: root, input: rows })
    await expect(service.restore(first, preview.token)).rejects.toThrow(/Git conflicts/)
  })

  it('rejects unbound arrows and ignores editor bookkeeping in frame summaries', async () => {
    fill('First', 'Open spec')
    await approve()
    write(SPEC_BOARDS[0], board('Review from Code', 'Open spec', 2))
    expect((await visualSpec(root).compare()).changes).toEqual([{ path: SPEC_BOARDS[0], kind: 'modified', frames: [] }])
    const broken = JSON.parse(board('Review from Code'))
    broken.elements.push({ id: 'arrow', type: 'arrow', points: [[0, 0], [20, 0]] })
    write(SPEC_BOARDS[0], JSON.stringify(broken))
    await expect(approve()).rejects.toThrow(/unbound arrow/)
  })

  it('binds confirmation to the selected registered checkout', async () => {
    fill('First', 'First')
    const first = await approve()
    fill('Second', 'Second')
    await approve()
    const worktree = join(home, 'linked')
    exec(root, 'worktree', 'add', '--detach', '-q', worktree)
    fill('Second', 'Second', worktree)
    write('projects.json', JSON.stringify([{ id: 'p', name: 'Project', slug: 'p', rootPath: root, createdAt: '2026-01-01', autoMaintenance: false }]), home)
    const rpc = visualSpecMethods({ env: { root: home } })
    const checkouts = await rpc['visualSpec.checkouts']!({ projectId: 'p' }) as { path: string; id: string }[]
    expect(checkouts.map(entry => entry.path)).toEqual([root, worktree])
    const preview = await visualSpec(root).previewRestore(first)
    await expect(rpc['visualSpec.restore']!({ projectId: 'p', checkoutId: checkouts[1]!.id, target: first, token: preview.token })).rejects.toThrow(/stale/)
    await expect(rpc['visualSpec.history']!({ projectId: 'p', checkoutId: '../outside' })).rejects.toThrow(/does not belong/)
    const other = await visualSpec(worktree).previewRestore(first)
    exec(worktree, 'switch', '-qc', 'another-branch')
    await expect(rpc['visualSpec.restore']!({ projectId: 'p', checkoutId: checkouts[1]!.id, target: first, token: other.token })).rejects.toThrow(/stale/)
    const reviewed = await visualSpec(worktree).previewRestore(first)
    await rpc['visualSpec.restore']!({ projectId: 'p', checkoutId: checkouts[1]!.id, target: first, token: reviewed.token })
    expect(readFileSync(join(worktree, spec), 'utf8')).toBe('First')
    expect(readFileSync(join(root, spec), 'utf8')).toBe('Second')
  })

  it('reads a specs folder kept one level below the checkout root', async () => {
    const service = visualSpec(root)
    fill('# Nested\n', 'Nested', join(root, 'v1'))
    write('v1/GLOSSARY.md', 'Spec: the agreed behaviour\n')
    const draft = await service.compare()
    expect(draft).toMatchObject({ specRoot: 'v1', canApprove: true })
    expect(draft.changes.map(change => change.path)).toEqual(['GLOSSARY.md', SPEC_BOARDS[1], spec, SPEC_BOARDS[0]])
    const first = await approve()
    expect(exec(root, 'show', '-s', '--format=%(trailers:key=Spec-Root,valueonly)', first)).toBe('v1')
    expect(exec(root, 'log', '-1', '--format=%H', APPROVED_SPEC_REF, '--', spec)).toBe(first)
    fill('# Nested again\n', 'Nested', join(root, 'v1'))
    await approve()
    const preview = await service.previewRestore(first)
    expect(preview.dirty).toEqual([])
    await service.restore(first, preview.token)
    expect(readFileSync(join(root, 'v1', spec), 'utf8')).toBe('# Nested\n')
    write(spec, 'Edited and staged', join(root, 'v1'))
    exec(root, 'add', `v1/${spec}`)
    expect((await service.previewRestore(first)).dirty).toEqual([spec])
  })

  it('prefers specs at the root, and refuses to guess between nested folders', async () => {
    fill('Nested', 'Nested', join(root, 'v1'))
    fill('Root', 'Root')
    const atRoot = await visualSpec(root).compare()
    expect(atRoot.specRoot).toBe('')
    expect(atRoot.changes.find(change => change.path === spec)).toBeTruthy()
    rmSync(join(root, 'specs'), { recursive: true })
    fill('Other', 'Other', join(root, 'v2'))
    await expect(visualSpec(root).compare()).rejects.toThrow('Several folders have planning specs (v1/specs, v2/specs)')
  })
})
