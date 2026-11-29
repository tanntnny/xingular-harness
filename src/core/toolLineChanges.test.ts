import { describe, expect, it } from 'vitest'
import { measureLineChanges, toolLineChanges, writeLineChanges } from './toolLineChanges'

describe('tool line changes', () => {
  it('counts new files, replacements, retained lines and a changed final newline', () => {
    expect(measureLineChanges('', 'a\nb\nc\n')).toEqual({ additions: 3, deletions: 0 })
    expect(measureLineChanges('keep\nold\nend\n', 'keep\nnew\nextra\nend\n')).toEqual({ additions: 2, deletions: 1 })
    expect(measureLineChanges('a\nb\nc\n', 'b\na\nc\n')).toEqual({ additions: 1, deletions: 1 })
    expect(measureLineChanges('a', 'a\n')).toEqual({ additions: 1, deletions: 1 })
    expect(measureLineChanges('a\n', 'a\n')).toBeUndefined()
    expect(measureLineChanges('\0binary', 'text')).toBeUndefined()
    expect(measureLineChanges('a\n'.repeat(2100), 'b\n'.repeat(2100))).toBeUndefined()
  })

  it('counts Edit hunks, not path headers or newline markers', () => {
    const result = { details: { patch: '--- a\n+++ b\n@@ -1,2 +1,3 @@\n context\n----\n++++\n+extra\n\\ No newline at end of file\n' } }
    expect(toolLineChanges('edit', false, result)).toEqual({ additions: 2, deletions: 1 })
    expect(toolLineChanges('edit', true, result)).toBeUndefined()
    expect(toolLineChanges('bash', false, result)).toBeUndefined()
    expect(toolLineChanges('edit', false, { details: { patch: '@@ -1 +1,2 @@\n-old\n+new' } })).toBeUndefined()
    expect(toolLineChanges('write', false, { [writeLineChanges]: { additions: 4, deletions: 0 } })).toEqual({ additions: 4, deletions: 0 })
  })
})
