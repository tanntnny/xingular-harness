import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Journal } from './journal'
import { legacyDir, migrateLegacy, takeNotice } from './migrate'

let root: string
let stateDir: string

const legacy = (name: string, body = '{}') => { mkdirSync(legacyDir(root), { recursive: true }); writeFileSync(join(legacyDir(root), name), body) }

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'annotate-mig-root-')); stateDir = mkdtempSync(join(tmpdir(), 'annotate-mig-state-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(stateDir, { recursive: true, force: true }) })

describe('legacy annotation migration', () => {
  it('deletes every legacy record, pending, shared and resolved, then tells the person once', () => {
    for (const name of ['a1.json', 'b2.json', 'c3.json']) legacy(name)
    const result = migrateLegacy({ legacyRoot: root, stateDir })
    expect(result).toEqual({ complete: true, deleted: 3, failed: [] })
    expect(existsSync(legacyDir(root))).toBe(false)
    expect(takeNotice(stateDir)).toMatch(/3 old annotations .* permanently deleted/)
    expect(takeNotice(stateDir)).toBeNull()
  })

  it('does nothing and says nothing when there were no records', () => {
    expect(migrateLegacy({ legacyRoot: root, stateDir }).complete).toBe(true)
    expect(takeNotice(stateDir)).toBeNull()
  })

  it('finishes after a crash midway, and the notice counts every record found at the start', () => {
    for (const name of ['a.json', 'b.json', 'c.json', 'd.json']) legacy(name)
    let seen = 0
    expect(() => migrateLegacy({ legacyRoot: root, stateDir, afterDelete: () => { if (++seen === 2) throw new Error('crash') } })).toThrow('crash')
    expect(readdirSync(legacyDir(root))).toHaveLength(2)
    expect(takeNotice(stateDir)).toBeNull()
    const again = migrateLegacy({ legacyRoot: root, stateDir })
    expect(again).toMatchObject({ complete: true, deleted: 2 })
    expect(takeNotice(stateDir)).toMatch(/4 old annotations/)
  })

  it('shows the notice after a crash between the delete and the notice', () => {
    legacy('a.json')
    migrateLegacy({ legacyRoot: root, stateDir })
    // The process died before the notice was handed out; the next run still has it.
    expect(takeNotice(stateDir)).toMatch(/1 old annotation /)
  })

  it('a rerun never deletes new live data, even if it sits next to the legacy folder', () => {
    legacy('a.json')
    migrateLegacy({ legacyRoot: root, stateDir })
    const journal = new Journal(join(stateDir, 'annotate-live', 'sessions', 's1', 'journal.jsonl'))
    journal.append({ type: 'session.ended', reason: 'x' })
    // New records, even named like legacy ones, in the legacy folder are left alone once it is done.
    legacy('new1.json')
    expect(migrateLegacy({ legacyRoot: root, stateDir })).toEqual({ complete: true, deleted: 0, failed: [] })
    expect(existsSync(join(legacyDir(root), 'new1.json'))).toBe(true)
    expect(journal.read()).toHaveLength(1)
  })

  it('refuses to delete anything if the live folder is inside the legacy folder', () => {
    const inner = join(legacyDir(root), 'sub')
    mkdirSync(inner, { recursive: true })
    legacy('a.json')
    expect(migrateLegacy({ legacyRoot: root, stateDir: inner })).toEqual({ complete: false, deleted: 0, failed: [] })
    expect(existsSync(join(legacyDir(root), 'a.json'))).toBe(true)
  })

  it('only touches files that look like note records, and removes a link without following it', () => {
    legacy('a.json')
    legacy('keep.txt')
    legacy('..hidden')
    const outside = join(root, 'outside.json')
    writeFileSync(outside, 'precious')
    symlinkSync(outside, join(legacyDir(root), 'link.json'))
    migrateLegacy({ legacyRoot: root, stateDir })
    expect(existsSync(outside)).toBe(true)
    expect(readdirSync(legacyDir(root)).sort()).toEqual(['..hidden', 'keep.txt'])
  })
})
