// What Pi turns a typed `/name args` or `/skill:name args` into, computed here instead of by Pi
// (ADR-0089). The harness sends the expansion as a hidden note and keeps the typed command as the
// person's message, so the transcript never fills with a prompt the person did not write.
//
// The substitution rules mirror Pi's `prompt-templates` module, which the package does not export
// (`exports` publishes only the root). Keep them in step with Pi's `expandPromptTemplate`,
// `parseCommandArgs` and `substituteArgs`.
import { readFileSync } from 'node:fs'

import { bodyOf } from '../core/frontmatter'

/** A prompt template as Pi's resource loader reports it. */
export interface PromptTemplateText {
  name: string
  content: string
}

/** A loaded skill, `baseDir` included for Pi's "References are relative to" line. */
export interface SkillText {
  name: string
  filePath: string
  baseDir: string
}

export interface SlashCommandExpansion {
  /** The command as Pi names it: a template's name, or `skill:<name>`. */
  name: string
  /** The text Pi would have put in the person's message. */
  text: string
}

const COMMAND = /^\/([^\s]+)(?:\s+([\s\S]*))?$/
const SKILL_COMMAND = 'skill:'

/** Splits command arguments on whitespace, keeping quoted runs whole (`""` is an empty argument). */
export function parseCommandArgs(argsString: string): string[] {
  const args: string[] = []
  let current = ''
  let hasToken = false
  let inQuote: string | null = null
  for (const char of argsString) {
    if (inQuote) {
      if (char === inQuote) inQuote = null
      else current += char
    } else if (char === '"' || char === "'") {
      inQuote = char
      hasToken = true
    } else if (/\s/.test(char)) {
      if (hasToken) {
        args.push(current)
        current = ''
        hasToken = false
      }
    } else {
      current += char
      hasToken = true
    }
  }
  if (hasToken) args.push(current)
  return args
}

/** `$1`, `$@`, `$ARGUMENTS`, `${N:-default}`, `${@:-default}` and `${@:N[:L]}`, once, left to right. */
export function substituteArgs(content: string, args: readonly string[]): string {
  const all = args.join(' ')
  return content.replace(/\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/gu, (_match, target: string | undefined, fallback: string | undefined, sliceStart: string | undefined, sliceLength: string | undefined, plain: string | undefined) => {
    if (target) {
      const value = target === '@' || target === 'ARGUMENTS' ? all : args[Number(target) - 1]
      return value ? value : fallback ?? ''
    }
    if (sliceStart) {
      const start = Math.max(Number(sliceStart) - 1, 0)
      return sliceLength ? args.slice(start, start + Number(sliceLength)).join(' ') : args.slice(start).join(' ')
    }
    if (plain === 'ARGUMENTS' || plain === '@') return all
    return args[Number(plain) - 1] ?? ''
  })
}

/** The template a typed `/name args` names, expanded, or null when the text names no template. */
export function expandPromptTemplate(text: string, templates: readonly PromptTemplateText[]): SlashCommandExpansion | null {
  if (!text.startsWith('/')) return null
  const match = COMMAND.exec(text)
  const name = match?.[1]
  if (!name) return null
  const template = templates.find(candidate => candidate.name === name)
  if (!template) return null
  return { name, text: substituteArgs(template.content, parseCommandArgs(match?.[2] ?? '')) }
}

/** The skill a typed `/skill:name args` names, in Pi's skill block, or null when it names no skill. */
export function expandSkillCommand(text: string, skills: readonly SkillText[]): SlashCommandExpansion | null {
  if (!text.startsWith(`/${SKILL_COMMAND}`)) return null
  const match = COMMAND.exec(text)
  const name = match?.[1]?.slice(SKILL_COMMAND.length)
  if (!name) return null
  const skill = skills.find(candidate => candidate.name === name)
  if (!skill) return null
  let body: string
  try {
    body = bodyOf(readFileSync(skill.filePath, 'utf8')).trim()
  } catch {
    // Pi reports the read error and sends the text unchanged; an unreadable skill leaves it alone.
    return null
  }
  const block = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`
  const args = (match?.[2] ?? '').trim()
  return { name: `skill:${skill.name}`, text: args ? `${block}\n\n${args}` : block }
}
