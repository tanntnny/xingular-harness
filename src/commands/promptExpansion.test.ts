import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { expandPromptTemplate, expandSkillCommand, parseCommandArgs, substituteArgs } from './promptExpansion'

describe('a typed command expands the way Pi expands it', () => {
  it('splits arguments on whitespace, keeping quoted runs whole', () => {
    expect(parseCommandArgs('a b')).toEqual(['a', 'b'])
    expect(parseCommandArgs('  "two words"  three ')).toEqual(['two words', 'three'])
    expect(parseCommandArgs("'quoted' \"\"")).toEqual(['quoted', ''])
    expect(parseCommandArgs('')).toEqual([])
  })

  it('fills positional, all-argument and default substitutions once', () => {
    expect(substituteArgs('$1 and $2', ['a'])).toBe('a and ')
    expect(substituteArgs('$@', ['a', 'b'])).toBe('a b')
    expect(substituteArgs('$ARGUMENTS', ['a', 'b'])).toBe('a b')
    expect(substituteArgs('${1:-none}', [])).toBe('none')
    expect(substituteArgs('${@:-none}', [])).toBe('none')
    expect(substituteArgs('${@:2}', ['a', 'b', 'c'])).toBe('b c')
    expect(substituteArgs('${@:2:1}', ['a', 'b', 'c'])).toBe('b')
    // An argument that itself looks like a placeholder is not expanded again.
    expect(substituteArgs('$1', ['$2'])).toBe('$2')
  })

  it('names a template only when the text starts with its name', () => {
    const templates = [{ name: 'review', content: 'Review $1' }]
    expect(expandPromptTemplate('/review the cache', templates)).toEqual({ name: 'review', text: 'Review the' })
    expect(expandPromptTemplate('/review', templates)).toEqual({ name: 'review', text: 'Review ' })
    expect(expandPromptTemplate('/reviewer the cache', templates)).toBeNull()
    expect(expandPromptTemplate('review the cache', templates)).toBeNull()
    expect(expandPromptTemplate('/other', templates)).toBeNull()
  })

  it('reads a skill body without its frontmatter, as Pi does', () => {
    const root = mkdtempSync(join(tmpdir(), 'expand-skill-'))
    const file = join(root, 'SKILL.md')
    writeFileSync(file, '---\nname: helper\n---\n\nBody text.\n')
    const skills = [{ name: 'helper', filePath: file, baseDir: root }]
    expect(expandSkillCommand('/skill:helper do it', skills)).toEqual({
      name: 'skill:helper',
      text: `<skill name="helper" location="${file}">\nReferences are relative to ${root}.\n\nBody text.\n</skill>\n\ndo it`
    })
    expect(expandSkillCommand('/skill:helper', skills)?.text.endsWith('</skill>')).toBe(true)
    expect(expandSkillCommand('/skill:missing', skills)).toBeNull()
    expect(expandSkillCommand('/skill:', skills)).toBeNull()
    expect(expandSkillCommand('/other', skills)).toBeNull()
    // An unreadable skill stays the person's text, as Pi leaves it.
    expect(expandSkillCommand('/skill:helper', [{ name: 'helper', filePath: join(root, 'absent.md'), baseDir: root }])).toBeNull()
  })
})
