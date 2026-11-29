import { describe, expect, it } from 'vitest'

import { linkLocation } from './links'
import { findTextLinks, linkifyMarkdownPaths } from './textLinks'

const base = '/work/project'
const raws = (text: string) => findTextLinks(text, { base }).map(link => link.raw)

describe('findTextLinks', () => {
  it('finds web addresses and drops the punctuation that ends the sentence', () => {
    const [link] = findTextLinks('See https://example.test/docs/a_(b). Then go.')
    expect(link).toMatchObject({ raw: 'https://example.test/docs/a_(b)', target: { kind: 'web', url: 'https://example.test/docs/a_(b)' } })
    expect(raws('(https://example.test/x), and more')).toEqual(['https://example.test/x'])
  })

  it('finds relative and absolute paths with their line and column', () => {
    const links = findTextLinks('Edit src/core/links.ts:40:3, then /etc/hosts and ./README.md.', { base })
    expect(links.map(link => link.raw)).toEqual(['src/core/links.ts:40:3', '/etc/hosts', './README.md'])
    expect(links[0]).toMatchObject({ target: { kind: 'path', path: '/work/project/src/core/links.ts' }, location: { line: 40, column: 3 } })
    expect(links[0]!.start).toBe(5)
  })

  it('finds line ranges, GitHub-style #L anchors, file:// URLs, and framework route segments', () => {
    const links = findTextLinks('Check src/a.ts:10-20, src/b.ts#L5-L9, src/routes/[id]/page.tsx, and file:///etc/hosts.', { base })
    expect(links.map(link => link.raw)).toEqual([
      'src/a.ts:10-20',
      'src/b.ts#L5-L9',
      'src/routes/[id]/page.tsx',
      'file:///etc/hosts'
    ])
    expect(links[0]!.location).toEqual({ line: 10, endLine: 20 })
    expect(links[1]!.location).toEqual({ line: 5, endLine: 9 })
    expect(links[2]!.target).toEqual({ kind: 'path', path: '/work/project/src/routes/[id]/page.tsx' })
    expect(links[3]!.target).toEqual({ kind: 'path', path: '/etc/hosts' })
  })

  it('takes paths out of code spans, quotes and brackets', () => {
    expect(raws('Open `package.json` or "docs/a.md" (see lib/x.ts).')).toEqual(['package.json', 'docs/a.md', 'lib/x.ts'])
  })

  it('marks @ mentions and leaves bare names alone', () => {
    const links = findTextLinks('Look at @src/app.ts and ask @reviewer', { base })
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ raw: 'src/app.ts', mention: true, start: 9 })
  })

  it('needs a base for a relative path and refuses home and scheme paths', () => {
    expect(findTextLinks('src/app.ts')).toEqual([])
    expect(raws('~/notes.md javascript:alert(1) 1.5 v2 e')).toEqual([])
  })

  it('finds nothing inside a web address', () => {
    expect(raws('https://example.test/src/app.ts')).toEqual(['https://example.test/src/app.ts'])
  })
})

describe('linkLocation', () => {
  it('reads a line and an optional column', () => {
    expect(linkLocation('a.ts:12')).toEqual({ line: 12 })
    expect(linkLocation('a.ts:12:4')).toEqual({ line: 12, column: 4 })
    expect(linkLocation('a.ts')).toBeNull()
    expect(linkLocation('https://example.test:8080')).toBeNull()
  })
})

describe('linkifyMarkdownPaths', () => {
  it('links paths with the address the caller gives and marks them with a title', () => {
    const href = (link: { raw: string }) => link.raw.startsWith('src/') ? link.raw.replace(/:\d+$/u, '') : null
    expect(linkifyMarkdownPaths('See lib/a b.ts? No: `src/a.ts:3` and docs/x.md.', { base: '/', href, title: 'found' }))
      .toBe('See lib/a b.ts? No: [`src/a.ts:3`](src/a.ts "found") and docs/x.md.')
    expect(linkifyMarkdownPaths('Open src/my file', { base: '/', href: () => '/w/my file.md' })).toBe('Open [src/my](</w/my file.md>) file')
  })
})

describe('linkTarget without Node', () => {
  it('resolves relative paths and normalises dot segments', async () => {
    const { displayPath, isPathLikeLabel, linkTarget } = await import('./linkTarget')
    expect(linkTarget('../docs/./a.md:3', { base: '/work/app/src' })).toEqual({ kind: 'path', path: '/work/app/docs/a.md' })
    expect(linkTarget('/a//b/../c.md')).toEqual({ kind: 'path', path: '/a/c.md' })
    expect(linkTarget('C:\\work\\a.md')).toEqual({ kind: 'path', path: 'C:\\work\\a.md' })
    expect(displayPath('/work/app/src/a.ts', '/work/app')).toBe('src/a.ts')
    expect(displayPath('/etc/hosts', '/work/app')).toBe('/etc/hosts')
    expect(isPathLikeLabel('/work/app/src/a.ts', '/work/app/src/a.ts', '/work/app')).toBe(true)
    expect(isPathLikeLabel('src/a.ts', '/work/app/packages/web/src/a.ts', '/work/app')).toBe(true)
    expect(isPathLikeLabel('the plan', '/work/app/docs/plan.md', '/work/app')).toBe(false)
    expect(isPathLikeLabel('plan.md', '/work/app/docs/plan.md', '/work/app')).toBe(false)
  })
})
