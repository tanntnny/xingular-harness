import { describe, expect, it } from 'vitest'

import { addHeadingOneSpacing, codeFenceLanguageInfo, fallbackCodeHighlights, linkifyMarkdown, markdownSyntaxStyles } from './markdown'
import { opentuiTheme } from './theme'

describe('level-one heading spacing', () => {
  it('adds one blank line after ATX and setext H1 headings', () => {
    expect(addHeadingOneSpacing('# Title\nBody\n## Section\nText')).toBe('# Title\n\nBody\n## Section\nText')
    expect(addHeadingOneSpacing('Title\n=====\nBody')).toBe('Title\n=====\n\nBody')
  })

  it('adds spacing at the end while preserving existing spacing and line endings', () => {
    expect(addHeadingOneSpacing('# Title')).toBe('# Title\n\n')
    expect(addHeadingOneSpacing('# Title\n\nBody')).toBe('# Title\n\n\nBody')
    expect(addHeadingOneSpacing('# Title\r\nBody')).toBe('# Title\r\n\r\nBody')
  })

  it('does not add spacing for headings inside fenced code blocks', () => {
    const content = '```md\n# Not a heading\n```\n\n## H2\nBody'
    expect(addHeadingOneSpacing(content)).toBe(content)
  })
})

describe('fenced code languages and fallback highlighting', () => {
  it('normalizes common aliases, sanitizes labels, and keeps unlabeled or unknown languages legible', () => {
    expect(codeFenceLanguageInfo('py')).toMatchObject({ label: 'PYTHON', filetype: 'python', fallback: 'python' })
    expect(codeFenceLanguageInfo('bash')).toMatchObject({ label: 'BASH', filetype: 'bash', fallback: 'bash' })
    expect(codeFenceLanguageInfo('typescript title=example')).toMatchObject({ label: 'TYPESCRIPT', filetype: 'typescript' })
    expect(codeFenceLanguageInfo('py\u001b[31m').label).toBe('PYTHON')
    expect(codeFenceLanguageInfo(undefined).label).toBe('CODE')
    expect(codeFenceLanguageInfo('unknown-lang').label).toBe('UNKNOWN-LANG')
    expect(codeFenceLanguageInfo('unknown-lang').fallback).toBeUndefined()
  })

  it('highlights Python keywords, function names, strings, numbers, and comments by source range', () => {
    const content = 'def greet(name):\n  return "hello", 42 # note\n'
    const tokens = fallbackCodeHighlights(content, 'python').map(([start, end, group]) => [content.slice(start, end), group])
    expect(tokens).toEqual([
      ['def', 'keyword'],
      ['greet', 'function'],
      ['return', 'keyword'],
      ['"hello"', 'string'],
      ['42', 'number'],
      ['# note', 'comment']
    ])
  })

  it('highlights shell keywords and JSON values', () => {
    expect(fallbackCodeHighlights('if true; then echo "ready"; fi', 'bash').map(([, , group]) => group)).toEqual([
      'keyword', 'keyword', 'function', 'string', 'keyword'
    ])
    const json = '{"enabled": true, "count": 2}'
    expect(fallbackCodeHighlights(json, 'json').map(([start, end, group]) => [json.slice(start, end), group])).toEqual([
      ['"enabled"', 'string'], ['true', 'keyword'], ['"count"', 'string'], ['2', 'number']
    ])
  })
})

describe('markdown syntax styles', () => {
  const styles = markdownSyntaxStyles(opentuiTheme)

  it('uses the Harness palette to distinguish heading levels', () => {
    expect(styles['markup.heading.1']).toMatchObject({ fg: opentuiTheme.primary, bold: true, underline: true })
    expect(styles['markup.heading.2']).toMatchObject({ fg: opentuiTheme.accent, bold: true })
    expect(styles['markup.heading.3']).toMatchObject({ fg: opentuiTheme.cyan, bold: true })
    expect(styles['markup.heading.4']).toMatchObject({ fg: opentuiTheme.purple, bold: true })
    expect(styles['markup.heading.5']).toMatchObject({ fg: opentuiTheme.muted, bold: true })
    expect(styles['markup.heading.6']).toMatchObject({ fg: opentuiTheme.text, bold: true, italic: true })
  })

  it('colors and underlines link labels and visible destinations blue', () => {
    for (const scope of ['markup.link', 'markup.link.label', 'markup.link.url', 'string.special.url']) {
      expect(styles[scope]).toMatchObject({ fg: opentuiTheme.accent, underline: true })
    }
  })

  it('styles code, quotes, lists, tables, and dividers with restrained theme colors', () => {
    expect(styles['markup.raw.inline']).toMatchObject({ fg: opentuiTheme.cyan, bg: opentuiTheme.panel })
    expect(styles['markup.raw.block']).toMatchObject({ fg: opentuiTheme.text, bg: opentuiTheme.panel })
    expect(styles['markup.quote']).toMatchObject({ fg: opentuiTheme.muted, italic: true })
    expect(styles['markup.list']).toMatchObject({ fg: opentuiTheme.cyan, bold: true })
    expect(styles['markup.list.checked']).toMatchObject({ fg: opentuiTheme.success, bold: true })
    expect(styles['conceal']).toMatchObject({ fg: opentuiTheme.dim })
    expect(styles['punctuation.special']).toMatchObject({ fg: opentuiTheme.dim })
  })
})


describe('linking file paths in replies', () => {
  const existing = new Set(['/work/app/src/a.ts', '/work/app/README.md', '/etc/hosts'])
  const linkify = (content: string) => linkifyMarkdown(content, { base: '/work/app', exists: path => existing.has(path) })

  it('links bare paths that exist, keeping their line', () => {
    expect(linkify('See src/a.ts:12 and /etc/hosts, not and/or.')).toBe('See [src/a.ts:12](file:///work/app/src/a.ts:12) and [/etc/hosts](file:///etc/hosts), not and/or.')
  })

  it('links a code span that is only a path and keeps its code look', () => {
    expect(linkify('Open `README.md` or `npm test`.')).toBe('Open [`README.md`](file:///work/app/README.md) or `npm test`.')
  })

  it('leaves fences, indented code, existing links and web addresses alone', () => {
    const content = ['```ts', 'import x from "src/a.ts"', '```', '    src/a.ts', '[a](src/a.ts) https://example.test/src/a.ts'].join('\n')
    expect(linkify(content)).toBe(content)
  })

  it('leaves a path that does not exist as text', () => {
    expect(linkify('Create src/new.ts next.')).toBe('Create src/new.ts next.')
  })

  it('normalizes full and ./ paths inside base to relative display paths', () => {
    expect(linkify('See /work/app/src/a.ts:12 and `./src/a.ts` and [/work/app/src/a.ts](/work/app/src/a.ts).'))
      .toBe('See [src/a.ts:12](file:///work/app/src/a.ts:12) and [`src/a.ts`](file:///work/app/src/a.ts) and [src/a.ts](file:///work/app/src/a.ts).')
  })

  it('resolves subfolder-relative paths and normalizes their displayed path when a resolver is provided', () => {
    const resolve = (raw: string) => raw === 'src/sub.ts' || raw === 'src/sub.ts:5' ? '/work/app/packages/web/src/sub.ts' : null
    expect(linkifyMarkdown('See src/sub.ts:5 and [web file](src/sub.ts).', { base: '/work/app', resolve }))
      .toBe('See [packages/web/src/sub.ts:5](file:///work/app/packages/web/src/sub.ts:5) and [web file](file:///work/app/packages/web/src/sub.ts).')
  })
})
