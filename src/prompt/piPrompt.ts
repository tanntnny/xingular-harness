// What Pi itself adds to a model session's system prompt, made the compiler's (ADR-0118). Pi puts
// its own preamble, tool list, rules and documentation pointers before the compiled sections and
// lists every skill with its full description. A model session's resource loader takes these
// overrides instead. Kept free of the compiler's imports so the terminal's own process can load it.
import { charCount, takeChars } from '../core/text'

/** The first line of the system prompt, in place of Pi's own (ADR-0118); the sections follow it. */
export const PI_PREAMBLE = 'You are an AI agent. Your instructions are in the sections below.'
/** A skill's description, as the prompt's skill list shows it (ADR-0118). Its SKILL.md is unchanged. */
export const SKILL_DESCRIPTION_LIMIT = 200

/** A skill's description cut to the prompt's limit, at a sentence or else a word boundary. */
export function skillDescription(text: string, limit = SKILL_DESCRIPTION_LIMIT): string {
  if (charCount(text.trim()) <= limit) return text
  const head = takeChars(text.trim().replace(/\s+/gu, ' '), limit - 1)
  const sentence = head.lastIndexOf('. ')
  if (sentence >= limit / 2) return head.slice(0, sentence + 1)
  const space = head.lastIndexOf(' ')
  return `${(space >= limit / 2 ? head.slice(0, space) : head).replace(/[\s,;:]+$/u, '')}…`
}

/** The skills Pi lists in the prompt, with each description at the limit; names and paths are kept. */
export function promptSkills<T extends { description: string }, D>(base: { skills: T[]; diagnostics: D[] }): { skills: T[]; diagnostics: D[] } {
  return { ...base, skills: base.skills.map((skill) => ({ ...skill, description: skillDescription(skill.description) })) }
}

/**
 * What a model session's Pi resource loader is given, so the system prompt is the compiler's: the
 * preamble in place of Pi's own text, and the skill list at its limit (ADR-0118). A SYSTEM.md the
 * person wrote for the account or project still replaces the preamble, as it replaces Pi's.
 */
export function piPromptOverrides() {
  return {
    systemPromptOverride: (base: string | undefined): string => (base?.trim() ? base : PI_PREAMBLE),
    skillsOverride: promptSkills
  }
}
