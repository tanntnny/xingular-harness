import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { configureBuiltins, create, importSkillFolder, read, remove, validate, write } from './components'

describe('component library creation', () => {
  it('refuses a linked registry parent without writing outside the data root', () => {
    const root = mkdtempSync(join(tmpdir(), 'component-root-'))
    const outside = mkdtempSync(join(tmpdir(), 'component-outside-'))
    mkdirSync(join(root, 'registry'))
    symlinkSync(outside, join(root, 'registry', 'skills'))
    expect(() => create(root, 'skills', 'audit')).toThrow('not symbolic links')
    expect(existsSync(join(outside, 'audit'))).toBe(false)
  })
})

describe('editing and importing library skills', () => {
  const root = () => mkdtempSync(join(tmpdir(), 'component-edit-'))

  it('saves an edited SKILL.md only while the loaded hash and the folder name still match', () => {
    const base = root()
    create(base, 'skills', 'release-checklist')
    const before = read(base, 'skills/release-checklist')
    const next = before.content.replace('Describe when this skill applies.', 'Use before publishing a release.')
    const saved = write(base, 'skills/release-checklist', next, before.hash)
    expect(saved.content).toContain('Use before publishing a release.')
    expect(() => write(base, 'skills/release-checklist', next, before.hash)).toThrow('changed on disk')
    expect(() => write(base, 'skills/release-checklist', next.replace('name: release-checklist', 'name: other'), saved.hash)).toThrow('frontmatter name')
    expect(validate(base, 'skills/release-checklist')).toEqual({ ok: true, problem: null })
  })

  it('moves a removed skill to the trash and refuses a built-in item', () => {
    const base = root()
    create(base, 'skills', 'incident-notes')
    remove(base, 'skills/incident-notes')
    expect(existsSync(join(base, 'registry/skills/incident-notes'))).toBe(false)
    expect(existsSync(join(base, 'trash/registry/skills'))).toBe(true)
    const builtin = join(mkdtempSync(join(tmpdir(), 'component-builtin-')), 'skills', 'shipped')
    mkdirSync(builtin, { recursive: true })
    writeFileSync(join(builtin, 'SKILL.md'), '---\nname: shipped\ndescription: Shipped.\n---\nText.\n')
    configureBuiltins([join(builtin, '..', '..')])
    try {
      expect(() => remove(base, 'skills/shipped')).toThrow('Built-in')
    } finally {
      configureBuiltins([])
    }
  })

  it('imports a skill folder with its scripts, and refuses a frontmatter name that does not match', () => {
    const base = root()
    const folder = join(mkdtempSync(join(tmpdir(), 'component-import-')), 'deploy-site')
    mkdirSync(join(folder, 'scripts'), { recursive: true })
    writeFileSync(join(folder, 'SKILL.md'), '---\nname: deploy-site\ndescription: Deploy a site.\n---\n# Steps\n')
    writeFileSync(join(folder, 'scripts', 'check.sh'), '#!/bin/sh\n')
    const items = importSkillFolder(base, folder)
    expect(items.find((item) => item.id === 'skills/deploy-site')).toBeTruthy()
    expect(existsSync(join(base, 'registry/skills/deploy-site/scripts/check.sh'))).toBe(true)
    const wrong = join(mkdtempSync(join(tmpdir(), 'component-import-')), 'deploy-site')
    mkdirSync(wrong, { recursive: true })
    writeFileSync(join(wrong, 'SKILL.md'), '---\nname: other\ndescription: Other.\n---\n# Steps\n')
    expect(() => importSkillFolder(base, wrong)).toThrow('frontmatter name')
  })
})
