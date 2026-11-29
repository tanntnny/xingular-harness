import { describe, expect, it } from 'vitest'

import { leadingSlashCommandRange, splitUserMessageText } from './slashCommandHighlight'

describe('slash command highlighting', () => {
  const names = ['help', 'side', 'annotate:', 'annotate:notes', 'annotate:submit', 'review', 'skill:diagnose']

  it('recognizes a registered leading token after whitespace and excludes its arguments', () => {
    expect(leadingSlashCommandRange('  /annotate:notes inspect this', names)).toEqual({
      start: 2, end: 17, name: 'annotate:notes'
    })
    expect(leadingSlashCommandRange('/annotate:', names)).toEqual({ start: 0, end: 10, name: 'annotate:' })
  })

  it('keeps unknown, partial and non-leading slash tokens unrecognized', () => {
    expect(leadingSlashCommandRange('/helpful argument', names)).toBeUndefined()
    expect(leadingSlashCommandRange('hello /help', names)).toBeUndefined()
    expect(leadingSlashCommandRange('/unknown argument', names)).toBeUndefined()
  })

  it('splits user messages into command, ordinary text and attachment spans', () => {
    expect(splitUserMessageText('/review inspect [Image #2]', names)).toEqual([
      { kind: 'command', text: '/review' },
      { kind: 'text', text: ' inspect ' },
      { kind: 'attachment', text: '[Image #2]', image: 2 }
    ])
  })

  it('leaves unknown command-like text and image-label styling independent', () => {
    expect(splitUserMessageText('/typo [Image #1]', names)).toEqual([
      { kind: 'text', text: '/typo ' },
      { kind: 'attachment', text: '[Image #1]', image: 1 }
    ])
    expect(splitUserMessageText('/skill:diagnose trace', names)[0]).toEqual({
      kind: 'command', text: '/skill:diagnose'
    })
  })

  it('links web addresses, mentions and existing paths in a user message', () => {
    const parts = splitUserMessageText('Read @src/a.ts and https://example.test/x, skip nope/x.ts', [], { base: '/work/app', exists: path => path === '/work/app/src/a.ts' })
    expect(parts.filter(part => part.kind === 'link')).toEqual([
      { kind: 'link', text: '@src/a.ts', url: 'file:///work/app/src/a.ts' },
      { kind: 'link', text: 'https://example.test/x', url: 'https://example.test/x' }
    ])
  })

  it('numbers image labels so a click can open the image', () => {
    expect(splitUserMessageText('see [Image #2]', [])).toContainEqual({ kind: 'attachment', text: '[Image #2]', image: 2 })
  })
})
