import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const skill = (name: string): string => readFileSync(join(__dirname, '../../builtin/skills', name, 'SKILL.md'), 'utf8')

it('sends a person to a Spec Review that exists, with numbered steps, when nothing is approved', () => {
  const tickets = skill('to-ticket')
  expect(tickets).toContain('## No approval yet')
  expect(tickets).toContain("the project's **Files** panel → **Spec Review**")
  expect(tickets).toContain('`xagent` → **Files** → **Spec Review**')
  expect(tickets).toContain('never invent a project title')
  // Tickets go beside the specs, wherever the approval says they live.
  expect(tickets).toContain('Spec-Root')
  expect(skill('plan-spec')).toContain('3. Run `$to-ticket <capability>` in a fresh session.')
})
