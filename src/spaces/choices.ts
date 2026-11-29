// An agent's choices about shared plugins, skills and subagent profiles, read from its resolved
// Variation (specs/agent-capabilities). The Foundation's choice file is the space's default; a
// Variation that pins it speaks for the agent itself.
import { PLUGIN_CHOICES, SKILL_CHOICES, SUBAGENT_ALLOW, type Variant } from '../variant/surface'
import { foundationVariant, type SpaceId } from './foundation'

export interface ChoiceEntries {
  on: string[]
  off: string[]
}

export interface AgentChoices {
  /** The agent's own on/off choices, or null when it inherits the Foundation's. */
  variation: ChoiceEntries | null
  /** What the space's Foundation switches on. */
  foundation: string[]
  /** The shared subagent profiles the agent may spawn; null for all of them. */
  allow: string[] | null
}

const ids = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : []

function parse(text: string | undefined): Record<string, unknown> | null {
  if (!text) return null
  try {
    const value = JSON.parse(text) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** The choices an agent's resolved files make. With no space, only the allowlist and its own files count. */
export function choicesOf(space: SpaceId | null, files: Variant): AgentChoices {
  const foundationText = space ? foundationVariant(space)[PLUGIN_CHOICES] : undefined
  const foundation = ids(parse(foundationText)?.on)
  const plugins = files[PLUGIN_CHOICES] !== undefined && files[PLUGIN_CHOICES] !== foundationText ? parse(files[PLUGIN_CHOICES]) : null
  const skills = parse(files[SKILL_CHOICES])
  const variation = plugins || skills
    ? { on: [...ids(plugins?.on), ...ids(skills?.on)], off: [...ids(plugins?.off), ...ids(skills?.off)] }
    : null
  const allowed = parse(files[SUBAGENT_ALLOW])
  return { variation, foundation, allow: allowed && Array.isArray(allowed.allow) ? ids(allowed.allow) : null }
}
