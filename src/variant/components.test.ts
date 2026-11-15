import { existsSync, mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { create } from './components'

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
