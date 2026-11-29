import { expect, test } from 'vitest'

import { PI_PREAMBLE, piPromptOverrides, promptSkills, skillDescription, SKILL_DESCRIPTION_LIMIT } from './piPrompt'

test('a long skill description is cut at a sentence, or else a word, and a short one is kept as it is', () => {
  const short = 'Use when writing a changelog.'
  expect(skillDescription(short)).toBe(short)
  const sentences = `${'First sentence that explains when the skill applies and why. '.repeat(3)}${'More detail. '.repeat(30)}`
  const bySentence = skillDescription(sentences)
  expect(bySentence.length).toBeLessThanOrEqual(SKILL_DESCRIPTION_LIMIT)
  expect(bySentence.endsWith('.')).toBe(true)
  const words = `Use for ${'words without any sentence end '.repeat(20)}`
  const byWord = skillDescription(words)
  expect(byWord.length).toBeLessThanOrEqual(SKILL_DESCRIPTION_LIMIT)
  expect(byWord.endsWith('…')).toBe(true)
  expect(byWord).not.toMatch(/\s…$/u)
})

test('the prompt skill list keeps every skill, name and path, and only shortens descriptions', () => {
  const skills = [
    { name: 'a', description: 'x'.repeat(1_000), filePath: '/skills/a/SKILL.md', extra: 1 },
    { name: 'b', description: 'Short.', filePath: '/skills/b/SKILL.md', extra: 2 }
  ]
  const result = promptSkills({ skills, diagnostics: ['kept'] })
  expect(result.diagnostics).toEqual(['kept'])
  expect(result.skills.map((skill) => [skill.name, skill.filePath, skill.extra])).toEqual([['a', '/skills/a/SKILL.md', 1], ['b', '/skills/b/SKILL.md', 2]])
  expect(result.skills[0]!.description.length).toBeLessThanOrEqual(SKILL_DESCRIPTION_LIMIT)
  expect(result.skills[1]!.description).toBe('Short.')
  // The originals are not changed: the listing loader still shows the full text.
  expect(skills[0]!.description).toHaveLength(1_000)
})

test('Pi\'s own preamble gives way to the compiler\'s, and a person\'s SYSTEM.md still wins', () => {
  const { systemPromptOverride } = piPromptOverrides()
  expect(systemPromptOverride(undefined)).toBe(PI_PREAMBLE)
  expect(systemPromptOverride('  ')).toBe(PI_PREAMBLE)
  expect(systemPromptOverride('My own system prompt.')).toBe('My own system prompt.')
  expect(PI_PREAMBLE).not.toMatch(/\bpi\b/u)
})
