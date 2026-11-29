import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { defaultSkillPath, defaultSkillPaths, listSkills, readSkillFile, skillFiles, REA_SKILL_ID, TUI_SKILL_ID } from './defaultSkills'
import { loadSkill } from './dispatch'
import '../plugins/builtin'

it('advertises and loads the shipped skill without a variant', () => {
  expect(defaultSkillPaths(null)).toEqual([defaultSkillPath(), defaultSkillPath('web-artifacts-builder')])
  expect(loadSkill(null, 'web-artifacts-builder')).toContain('bundle-artifact.sh')
  expect(loadSkill(null, '')).toContain('plugin-authoring')
  expect(loadSkill(null, 'plugin-authoring')).toContain('pi.registerCommand')
})

it('loads the bundled web builder and lets a pinned variant replace it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'web-builder-skill-'))
  const folder = join(dir, 'skills', 'web-artifacts-builder')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), 'Variant web builder')
  expect(loadSkill(null, 'web-artifacts-builder')).toContain('artifact_import_web')
  expect(loadSkill(dir, 'web-artifacts-builder')).toBe('Variant web builder')
  expect(defaultSkillPaths(dir)).not.toContain(defaultSkillPath('web-artifacts-builder'))
})

it('tells the model where a skill is installed and what it must not copy', () => {
  const body = readSkillFile(null, 'plugin-authoring')!.body
  for (const route of ['.agents/skills', '.pi/skills', '~/.agents/skills', '_shared/pi/skills', '.claude/skills']) expect(body).toContain(route)
  expect(body).toContain('plugin_propose')
  expect(body).toContain('request_skill')
  for (const folder of ['references/', 'scripts/', 'assets/']) expect(body).toContain(folder)
})

it('preserves a pinned variant skill with the same name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'default-skill-'))
  const folder = join(dir, 'skills', 'plugin-authoring')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), 'Variant instructions')
  expect(defaultSkillPaths(dir)).toEqual([defaultSkillPath('web-artifacts-builder')])
  expect(loadSkill(dir, 'plugin-authoring')).toBe('Variant instructions')
})

it('reads a variant skill without its frontmatter', () => {
  const dir = mkdtempSync(join(tmpdir(), 'default-skill-'))
  const folder = join(dir, 'skills', 'review')
  mkdirSync(join(folder, 'scripts'), { recursive: true })
  writeFileSync(join(folder, 'scripts', 'check.sh'), '#!/bin/sh\n')
  writeFileSync(join(folder, 'SKILL.md'), '---\nname: review\ndescription: Review a change.\n---\n\nInspect the diff.\n')
  const skill = readSkillFile(dir, 'review')!
  expect(skill).toMatchObject({ name: 'review', baseDir: folder, body: 'Inspect the diff.\n', helpers: ['check.sh'] })
  expect(skill.path).toBe(join(folder, 'SKILL.md'))
  expect(loadSkill(dir, 'review')).toContain('description: Review a change.')
})

it('exposes the TUI skill only when its contribution is selected and lets a variant override it', () => {
  expect(loadSkill(null, 'tui-inspection')).toContain('no skill')
  expect(loadSkill(null, 'tui-inspection', undefined, [TUI_SKILL_ID])).toContain('tui-test')
  expect(defaultSkillPaths(null, [TUI_SKILL_ID])).toContain(defaultSkillPath('tui-inspection'))
  const dir = mkdtempSync(join(tmpdir(), 'tui-skill-'))
  const folder = join(dir, 'skills', 'tui-inspection')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), 'Variant TUI instructions')
  expect(loadSkill(dir, 'tui-inspection')).toBe('Variant TUI instructions')
  expect(defaultSkillPaths(dir, [TUI_SKILL_ID])).not.toContain(defaultSkillPath('tui-inspection'))
})

it('selects the REA skill only with its contribution and respects variant overrides', () => {
  expect(loadSkill(null, '')).not.toContain('reverse-engineer-anything')
  expect(readSkillFile(null, 'reverse-engineer-anything')).toBeNull()
  expect(loadSkill(null, 'reverse-engineer-anything', undefined, [REA_SKILL_ID])).toContain('rea-agents@6.8.0')
  expect(defaultSkillPaths(null, [REA_SKILL_ID])).toContain(defaultSkillPath('reverse-engineer-anything'))
  const dir = mkdtempSync(join(tmpdir(), 'rea-skill-'))
  const folder = join(dir, 'skills', 'reverse-engineer-anything')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), 'Variant REA instructions')
  expect(loadSkill(dir, 'reverse-engineer-anything', undefined, [REA_SKILL_ID])).toBe('Variant REA instructions')
  expect(defaultSkillPaths(dir, [REA_SKILL_ID])).not.toContain(defaultSkillPath('reverse-engineer-anything'))
})

it.skipIf(!existsSync(join(process.cwd(), 'node_modules/rea-agents/skills/reverse-engineer-anything')))('ships the complete generated REA skill from the pinned dependency', () => {
  const shipped = join(process.cwd(), 'builtin/skills/reverse-engineer-anything')
  const upstream = join(process.cwd(), 'node_modules/rea-agents/skills/reverse-engineer-anything')
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)).map(name => join(entry.name, name)) : [entry.name]).sort()
  for (const path of files(upstream)) expect(readFileSync(join(shipped, path))).toEqual(readFileSync(join(upstream, path)))
  expect(files(shipped).filter(path => path !== 'LICENSE')).toEqual(files(upstream))
  expect(readFileSync(join(shipped, 'LICENSE'))).toEqual(readFileSync(join(process.cwd(), 'node_modules/rea-agents/LICENSE')))
})

it('falls back to the shipped skill and refuses names that are not one', () => {
  expect(readSkillFile(null, 'plugin-authoring')).toMatchObject({ name: 'plugin-authoring', body: expect.stringContaining('pi.registerCommand') })
  expect(readSkillFile(null, 'missing')).toBeNull()
  expect(readSkillFile(null, '../review')).toBeNull()
  expect(readSkillFile(null, 'Review')).toBeNull()
})

it('loads a skill the session discovered, lists it, and ranks it after the variant and the shipped skills', () => {
  const home = mkdtempSync(join(tmpdir(), 'discovered-skill-'))
  const folder = join(home, '.agents', 'skills', 'deploy')
  mkdirSync(join(folder, 'references'), { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), '---\nname: deploy\ndescription: Deploy a site.\n---\n\nShip it.\n')
  const discovered = [join(folder, 'SKILL.md')]
  expect(loadSkill(null, 'deploy')).toContain('There is no skill named deploy.')
  expect(loadSkill(null, '', undefined, [], discovered)).toContain('deploy')
  const text = loadSkill(null, 'deploy', undefined, [], discovered)
  expect(text).toContain('Ship it.')
  expect(text).toContain(`Skill file: ${join(folder, 'SKILL.md')}.`)
  expect(text).toContain(`References in this skill resolve against ${folder}.`)
  expect(readSkillFile(null, 'deploy', [], [folder])).toMatchObject({ name: 'deploy', body: 'Ship it.\n', baseDir: folder })

  const loaded: string[] = []
  loadSkill(null, 'deploy', (name) => loaded.push(name), [], discovered)
  expect(loaded).toEqual(['deploy'])

  const variant = mkdtempSync(join(tmpdir(), 'discovered-variant-'))
  mkdirSync(join(variant, 'skills', 'deploy'), { recursive: true })
  writeFileSync(join(variant, 'skills', 'deploy', 'SKILL.md'), 'Variant deploy')
  expect(loadSkill(variant, 'deploy', undefined, [], discovered)).toBe('Variant deploy')
})

it('names a discovered skill as Pi does: by its frontmatter name, not its folder', () => {
  const home = mkdtempSync(join(tmpdir(), 'discovered-skill-'))
  const folder = join(home, 'audit')
  mkdirSync(folder)
  writeFileSync(join(folder, 'SKILL.md'), '---\nname: runtime-audit\ndescription: Audit.\n---\nAudit steps.\n')
  expect(loadSkill(null, 'runtime-audit', undefined, [], [folder])).toContain('Audit steps.')
  expect(loadSkill(null, 'audit', undefined, [], [folder])).toContain('There is no skill named audit.')
})

it('prefers the shipped skill to a discovered one of the same name, as Pi is given them', () => {
  const home = mkdtempSync(join(tmpdir(), 'discovered-skill-'))
  const folder = join(home, 'plugin-authoring')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), 'Someone else\'s plugin-authoring')
  const text = loadSkill(null, 'plugin-authoring', undefined, [], [join(folder, 'SKILL.md')])
  expect(text).toContain('pi.registerCommand')
  expect(text).not.toContain('Skill file:')
})

it('ignores discovered paths that are not a skill folder\'s SKILL.md', () => {
  const home = mkdtempSync(join(tmpdir(), 'discovered-skill-'))
  const folder = join(home, 'loose')
  mkdirSync(folder)
  writeFileSync(join(folder, 'notes.md'), 'not a skill')
  const before = [...skillFiles(null)]
  expect([...skillFiles(null, [], [join(home, 'missing'), join(folder, 'notes.md'), folder])]).toEqual(before)
})

it('ships a plugin\'s skill only with that plugin, by exact contribution id', () => {
  const folders = (contributions: string[]) => defaultSkillPaths(null, contributions).map(path => path.split('/').at(-2))
  expect(folders([])).toEqual(['plugin-authoring', 'web-artifacts-builder'])
  expect(folders(['desktop/skill/desktop'])).toEqual(['plugin-authoring', 'web-artifacts-builder', 'desktop'])
  // A package that names a skill the same does not switch a shipped one on.
  expect(folders(['someone-else/skill/desktop', 'desktop/skill/other'])).toEqual(['plugin-authoring', 'web-artifacts-builder'])
  expect(loadSkill(null, 'desktop', undefined, ['desktop/skill/desktop'])).toContain('accessibility tree')
})

it('lists the skills a session can load with their descriptions, as skill_load resolves them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'list-skill-'))
  const variant = join(dir, 'variant')
  const found = join(dir, 'plugin-skill')
  mkdirSync(join(variant, 'skills', 'mine'), { recursive: true })
  mkdirSync(found, { recursive: true })
  writeFileSync(join(variant, 'skills', 'mine', 'SKILL.md'), '---\nname: mine\ndescription: Does the mine thing\n---\nBody')
  writeFileSync(join(found, 'SKILL.md'), '---\nname: from-plugin\ndescription: >-\n  Folded\n  text\n---\nBody')
  const listing = listSkills(variant, [], [found])
  expect(listing.find((skill) => skill.name === 'mine')?.description).toBe('Does the mine thing')
  expect(listing.find((skill) => skill.name === 'from-plugin')?.description).toBe('Folded text')
  expect(listing.map((skill) => skill.name)).toEqual([...skillFiles(variant, [], [found]).keys()].sort((a, b) => a.localeCompare(b)))
})
