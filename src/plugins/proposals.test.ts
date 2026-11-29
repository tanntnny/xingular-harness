import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { methods } from '../server/methods'
import * as components from '../variant/components'
import * as proposals from './proposals'

const roots: string[] = []
const open: Harness[] = []
afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function setup() {
  const base = mkdtempSync(join(tmpdir(), 'proposals-'))
  roots.push(base)
  const root = join(base, 'data')
  const harness = createHarness({ dataRoot: root, stateDir: join(base, 'state'), secrets: memorySecretStore() })
  open.push(harness)
  harness.accounts.create('Main', 'apiKey')
  return { base, root, harness, table: methods(harness) }
}
const files = { 'extensions/guard.ts': 'export default function () {}\n', 'skills/audit/SKILL.md': '---\nname: audit\ndescription: Audit\n---\nText' }
const create = (root: string, input: unknown = files) => proposals.create(root, 'review-kit', 'Review tools', input)

it('previews deterministic content and requires the reviewed hash to reject', () => {
  const { root, table } = setup()
  const proposal = table['plugins.proposals.create']({ name: 'review-kit', description: 'Review tools', files }) as proposals.Proposal
  expect(table['plugins.proposals.preview']({ id: proposal.id })).toEqual(proposal)
  expect(create(root, Object.fromEntries(Object.entries(files).reverse())).hash).toBe(proposal.hash)
  expect(JSON.parse(proposal.manifest)).toEqual({ name: 'review-kit', version: '1.0.0', description: 'Review tools' })
  expect(table['plugins.proposals.list']({})).toHaveLength(2)
  expect(() => table['plugins.proposals.reject']({ id: proposal.id })).toThrow()
  expect(() => proposals.reject(root, proposal.id, '0'.repeat(64))).toThrow('Stale')
  expect(table['plugins.proposals.reject']({ id: proposal.id, hash: proposal.hash })).toMatchObject({ status: 'rejected' })
  expect(() => proposals.reject(root, proposal.id, proposal.hash)).toThrow('no longer pending')
  expect(existsSync(join(root, 'plugins/review-kit'))).toBe(false)
})

it('rejects hostile paths, supplied manifests, unsupported files and invalid skills', () => {
  const { root } = setup()
  for (const bad of [
    { ...files, '../escape.md': 'x' }, { ...files, '/extensions/a.ts': 'x' },
    { ...files, 'extensions/x\\y.ts': 'x' }, { ...files, 'extensions/../x.ts': 'x' },
    { ...files, 'extensions/.git/x.ts': 'x' }, { ...files, 'extensions/x.ts': '\ud800' },
    { ...files, 'extensions/x.ts': 'x'.repeat(262145) }, { ...files, 'package.json': '{"name":"review-kit"}' },
    { ...files, 'extensions/x.sh': 'x' }, { ...files, 'skills/audit/SKILL.md': '---\nname: wrong\ndescription: Audit\n---\nx' },
    { ...files, 'skills/audit/SKILL.md': '---\nname: audit\n---\nx' }, { ...files, 'extensions/guard.ts/x.ts': 'x' }
  ]) expect(() => create(root, bad)).toThrow()
  expect(() => proposals.preview(root, '../escape')).toThrow()
})

it('rejects changed content before and during asynchronous acceptance', async () => {
  const { root, harness } = setup()
  const proposal = create(root)
  const path = join(root, 'plugin-proposals', `${proposal.id}.json`)
  const alter = () => writeFileSync(path, JSON.stringify({ ...proposal, description: 'Changed' }))
  alter()
  await expect(proposals.accept(harness, proposal.id, proposal.hash)).rejects.toThrow('Stale')
  expect(() => proposals.reject(root, proposal.id, proposal.hash)).toThrow('Stale')
  writeFileSync(path, JSON.stringify(proposal))
  const pending = proposals.accept(harness, proposal.id, proposal.hash)
  alter()
  await expect(pending).rejects.toThrow('Stale')
  expect(existsSync(join(root, 'plugins/review-kit'))).toBe(false)
})

it('accepts off and untrusted, without executing code, and generates the manifest', async () => {
  const { base, root, harness, table } = setup()
  const marker = join(base, 'executed')
  const proposal = create(root, { ...files, 'extensions/guard.ts': `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, 'executed')\n` })
  expect(() => table['plugins.proposals.accept']({ id: proposal.id })).toThrow()
  expect(await table['plugins.proposals.accept']({ id: proposal.id, hash: proposal.hash })).toMatchObject({ status: 'accepted' })
  expect(readFileSync(join(root, 'plugins/review-kit/package.json'), 'utf8')).toBe(proposal.manifest)
  const plugins = await table['plugins.list']({}) as any[]
  expect(plugins.find((plugin) => plugin.id === 'package:review-kit')).toMatchObject({ trust: 'untrusted', attachment: { global: false } })
  expect(harness.plugins.trust.list()).toEqual([])
  expect(existsSync(marker)).toBe(false)
  await expect(proposals.accept(harness, proposal.id, proposal.hash)).rejects.toThrow('no longer pending')
})

it('never overwrites an existing destination', async () => {
  const { root, harness } = setup()
  const proposal = create(root)
  mkdirSync(join(root, 'plugins/review-kit'), { recursive: true })
  writeFileSync(join(root, 'plugins/review-kit/keep'), 'original')
  await expect(proposals.accept(harness, proposal.id, proposal.hash)).rejects.toThrow()
  expect(readFileSync(join(root, 'plugins/review-kit/keep'), 'utf8')).toBe('original')
  expect(proposals.preview(root, proposal.id).status).toBe('pending')
})

it('saves a requested skill and accepts it into the library, not as a package', async () => {
  const { root, table } = setup()
  expect(() => proposals.createSkill(root, 'Deploy site', 'Deploy a site', '# Steps\n')).toThrow('lowercase')
  expect(() => proposals.createSkill(root, 'deploy-site', 'Deploy\na site', '# Steps\n')).toThrow('one line')
  expect(() => proposals.createSkill(root, 'deploy-site', 'Deploy a site', '   ')).toThrow('instructions')
  const proposal = proposals.createSkill(root, 'deploy-site', 'Deploy a site safely', '# Steps\n\n1. Build.\n')
  expect(proposal).toMatchObject({ target: 'skill', status: 'pending', name: 'deploy-site' })
  expect(table['plugins.proposals.preview']({ id: proposal.id })).toEqual(proposal)
  const accepted = await table['plugins.proposals.accept']({ id: proposal.id, hash: proposal.hash })
  expect(accepted).toMatchObject({ target: 'skill', status: 'accepted' })
  const file = join(root, 'registry/skills/deploy-site/SKILL.md')
  expect(readFileSync(file, 'utf8')).toContain('name: deploy-site')
  expect(readFileSync(file, 'utf8')).toContain('1. Build.')
  expect(existsSync(join(root, 'plugins/deploy-site'))).toBe(false)
  const again = proposals.createSkill(root, 'deploy-site', 'Deploy a site safely', '# Steps\n')
  await expect(table['plugins.proposals.accept']({ id: again.id, hash: again.hash })).rejects.toThrow('already comes from')
})

it('carries a requested skill\'s references, scripts and assets into the library', async () => {
  const { root, table } = setup()
  const files = { 'references/api.md': '# API\n', 'scripts/check.py': 'print("ok")\n', 'assets/template.txt': 'Hello\n' }
  const proposal = proposals.createSkill(root, 'api-check', 'Check the API', '# Steps\n\nRead references/api.md, then run python3 scripts/check.py.\n', null, files)
  expect(Object.keys(proposal.files).sort()).toEqual(['skills/api-check/SKILL.md', 'skills/api-check/assets/template.txt', 'skills/api-check/references/api.md', 'skills/api-check/scripts/check.py'])
  expect(proposals.preview(root, proposal.id)).toEqual(proposal)
  await table['plugins.proposals.accept']({ id: proposal.id, hash: proposal.hash })
  const folder = join(root, 'registry/skills/api-check')
  expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toContain('name: api-check')
  expect(readFileSync(join(folder, 'references/api.md'), 'utf8')).toBe('# API\n')
  expect(readFileSync(join(folder, 'scripts/check.py'), 'utf8')).toBe('print("ok")\n')
  expect(readFileSync(join(folder, 'assets/template.txt'), 'utf8')).toBe('Hello\n')
})

it('refuses skill files outside the skill folders, SKILL.md itself, and hidden or escaping paths', () => {
  const { root } = setup()
  const request = (files: unknown) => () => proposals.createSkill(root, 'api-check', 'Check the API', '# Steps\n', null, files)
  expect(request({ 'SKILL.md': 'x' })).toThrow('SKILL.md')
  expect(request({ 'other/x.md': 'x' })).toThrow('must be under')
  expect(request({ 'references/../../x.md': 'x' })).toThrow()
  expect(request({ 'references/.hidden': 'x' })).toThrow()
  expect(request({ 'scripts/a.py': 'x', 'scripts/A.py': 'y' })).toThrow('case')
  expect(request({ 'references/big.md': 'x'.repeat(256 * 1024 + 1) })).toThrow('size limit')
  expect(request(['references/x.md'])).toThrow('object')
  expect(proposals.list(root)).toEqual([])
})

async function editableSkill() {
  const context = setup()
  const skill = proposals.createSkill(context.root, 'review-notes', 'Write notes', 'Original instructions.', null, { 'references/source.md': 'original' })
  await proposals.accept(context.harness, skill.id, skill.hash)
  const folder = join(context.root, 'registry/skills/review-notes')
  mkdirSync(join(folder, 'assets'))
  writeFileSync(join(folder, 'assets/keep.bin'), Buffer.from([0, 200, 255]))
  return { ...context, folder }
}

it('reviews exact additions and edits, keeps unmentioned bytes, and never writes on reject', async () => {
  const { root, harness, folder } = await editableSkill()
  const edit = () => proposals.editSkill(root, 'review-notes', undefined, 'New instructions.', null, {
    'references/source.md': 'revised', 'scripts/check.py': 'print("ok")'
  })
  const proposal = edit()
  expect(proposals.preview(root, proposal.id)).toEqual(proposal)
  expect(proposal.edit?.before).toMatchObject({
    'skills/review-notes/SKILL.md': expect.stringContaining('Original instructions.'),
    'skills/review-notes/references/source.md': 'original',
    'skills/review-notes/scripts/check.py': null
  })
  proposals.reject(root, proposal.id, proposal.hash)
  expect(readFileSync(join(folder, 'references/source.md'), 'utf8')).toBe('original')
  expect(existsSync(join(folder, 'scripts'))).toBe(false)
  const pending = edit()
  const competitor = edit()
  await expect(proposals.accept(harness, pending.id, '0'.repeat(64))).rejects.toThrow('Stale proposal review')
  await expect(proposals.accept(harness, pending.id, pending.hash)).resolves.toMatchObject({ status: 'accepted' })
  expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe(pending.files['skills/review-notes/SKILL.md'])
  expect(readFileSync(join(folder, 'references/source.md'), 'utf8')).toBe('revised')
  expect(readFileSync(join(folder, 'scripts/check.py'), 'utf8')).toBe('print("ok")')
  expect(readFileSync(join(folder, 'assets/keep.bin'))).toEqual(Buffer.from([0, 200, 255]))
  await expect(proposals.accept(harness, competitor.id, competitor.hash)).rejects.toThrow('request a fresh edit proposal')
})

it('detects unrelated manual changes, bound diff tampering and missing or unsafe targets', async () => {
  const { root, harness, folder, base } = await editableSkill()
  const edit = () => proposals.editSkill(root, 'review-notes', undefined, undefined, null, { 'references/source.md': 'revised' })
  const proposal = edit()
  const record = join(root, 'plugin-proposals', `${proposal.id}.json`)
  writeFileSync(record, JSON.stringify({ ...proposal, edit: { ...proposal.edit, before: { 'skills/review-notes/references/source.md': 'forged' } } }))
  await expect(proposals.accept(harness, proposal.id, proposal.hash)).rejects.toThrow('Stale proposal review')
  const pending = edit()
  writeFileSync(join(folder, 'SKILL.md'), 'manual edit')
  await expect(proposals.accept(harness, pending.id, pending.hash)).rejects.toThrow('request a fresh edit proposal')
  expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe('manual edit')
  expect(readFileSync(join(folder, 'references/source.md'), 'utf8')).toBe('original')
  expect(() => proposals.editSkill(root, 'plugin-authoring', undefined, 'new')).toThrow('missing')
  symlinkSync(base, join(dirname(folder), 'outside'), 'dir')
  expect(() => proposals.editSkill(root, 'outside', undefined, 'new')).toThrow('missing')
})

it('refuses invalid edits and restores the entire skill when recording approval fails', async () => {
  const { root, folder } = await editableSkill()
  const primary = readFileSync(join(folder, 'SKILL.md'), 'utf8')
  const edit = (files: unknown) => proposals.editSkill(root, 'review-notes', undefined, undefined, null, files)
  expect(() => edit({ 'references/source.md': 'original' })).toThrow('does not change')
  expect(() => edit({ 'references/source.md': null })).toThrow('only add or replace')
  expect(() => edit({ 'references/SOURCE.md': 'new' })).toThrow('conflicts')
  expect(() => edit({ 'references/source.md/child': 'new' })).toThrow('conflicts')
  const snapshot = components.skillEditBase(root, 'review-notes')
  expect(() => components.applySkillEdit(root, 'review-notes', snapshot.hash, {
    'SKILL.md': primary.replace('Original instructions.', 'New.'), 'references/source.md': 'revised', 'scripts/new.py': 'pass'
  }, () => { throw new Error('failed to record decision') })).toThrow('failed to record decision')
  expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toBe(primary)
  expect(readFileSync(join(folder, 'references/source.md'), 'utf8')).toBe('original')
  expect(existsSync(join(folder, 'scripts'))).toBe(false)
})
