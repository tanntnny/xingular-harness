import { describe, expect, it } from 'vitest'

import { linkHint, linkIdOf, linkRun, paintLinkHover } from './linkHover'

/** A screen drawn from rows of digits: each digit is a cell's link id, `.` is no link. */
function screen(rows: string[]) {
  const width = rows[0]!.length
  const idAt = (x: number, y: number) => {
    const cell = rows[y]?.[x]
    return cell && cell !== '.' ? Number(cell) : 0
  }
  return { width, height: rows.length, idAt }
}

describe('linkRun', () => {
  it('finds the run under the pointer and nothing beside a link', () => {
    const { width, height, idAt } = screen(['..111..222'])
    expect(linkRun(width, height, idAt, 3, 0)).toEqual([{ y: 0, start: 2, end: 5 }])
    expect(linkRun(width, height, idAt, 0, 0)).toEqual([])
  })

  it('follows a link that wrapped across rows', () => {
    const { width, height, idAt } = screen([
      '....111111',
      '|111......',
      '..........'
    ])
    expect(linkRun(width, height, idAt, 2, 1)).toEqual([{ y: 0, start: 4, end: 10 }, { y: 1, start: 1, end: 4 }])
    expect(linkRun(width, height, idAt, 5, 0)).toEqual([{ y: 0, start: 4, end: 10 }, { y: 1, start: 1, end: 4 }])
  })

  it('keeps two copies of one address on a row apart', () => {
    const { width, height, idAt } = screen(['11..11', '11....'])
    // The first copy is not the row's last run, so it does not continue into the next row.
    expect(linkRun(width, height, idAt, 0, 0)).toEqual([{ y: 0, start: 0, end: 2 }])
  })
})

describe('paintLinkHover', () => {
  const cell = (id: number) => id << 8

  it('inverts the hovered link and reports a link that moved away', () => {
    const attributes = new Uint32Array([0, cell(3), cell(3), 0])
    expect(paintLinkHover({ width: 4, height: 1, attributes }, 1, 0, 3)).toBe(true)
    expect([...attributes].map(value => value & 32)).toEqual([0, 32, 32, 0])
    expect(linkIdOf(attributes[1]!)).toBe(3)
    expect(paintLinkHover({ width: 4, height: 1, attributes }, 1, 0, 4)).toBe(false)
  })
})

describe('linkHint', () => {
  it('says where a link goes and what a click does', () => {
    expect(linkHint({ kind: 'web', url: 'https://example.test/docs?q=1' })).toBe('↗ example.test/docs?q=1 · click to open')
    expect(linkHint({ kind: 'path', path: '/work/app/src/a.ts' }, { cwd: '/work/app', location: { line: 12 } })).toBe('↗ src/a.ts:12 · click to open')
    expect(linkHint({ kind: 'path', path: '/etc/hosts' }, { cwd: '/work/app' })).toBe('↗ /etc/hosts · click to open')
    expect(linkHint({ kind: 'mail', address: 'a@b.test' })).toBe('✉ a@b.test · click to write')
    expect(linkHint(null)).toBe('This link cannot be opened here')
    expect(linkHint({ kind: 'web', url: `https://example.test/${'a'.repeat(100)}` }, { max: 20 })).toHaveLength(2 + 20 + 16)
  })
})
