// The Foundation of each space: what ships with a release and is never edited at run time. Its
// default c1–c8 text is what a space's Variation inherits; a file the Variation leaves out follows
// every release (specs/foundation-variation).
import { createHash } from 'node:crypto'

import { PACKAGE_VERSION } from '../core/version'
import { PRESET_PROMPTS } from '../presets/prompts'
import { GUARDRAILS, MEMORY, PLUGIN_CHOICES, SYSTEM_PROMPT, TOOL_GUIDANCE, type Variant } from '../variant/surface'

/** The three spaces, in the order they are listed. Bench keeps the id `workbench` on disk. */
export const SPACE_IDS = ['chat', 'code', 'workbench'] as const
export type SpaceId = (typeof SPACE_IDS)[number]

export function isSpaceId(value: unknown): value is SpaceId {
  return typeof value === 'string' && (SPACE_IDS as readonly string[]).includes(value)
}

/**
 * A space id from any name a caller may use: the space id, `bench` for Bench, `office` (the
 * retired preset Chat absorbed) or the old `preset-<id>` scope form. Anything else is null.
 */
export function normalizeSpaceId(value: string | null | undefined): SpaceId | null {
  if (!value) return null
  const id = value.startsWith('preset-') ? value.slice('preset-'.length) : value
  if (id === 'bench') return 'workbench'
  if (id === 'office') return 'chat'
  return isSpaceId(id) ? id : null
}

/** Release overrides, for tests that stand in for a later release. Never set in production. */
let override: Partial<Record<SpaceId, Variant>> = {}
let releaseOverride: string | null = null

/** Replaces a space's default c1–c8 text until reset; for tests of release upgrades only. */
export function overrideFoundationForTest(space: SpaceId, defaults: Variant | null, release?: string): void {
  if (defaults) override = { ...override, [space]: defaults }
  else {
    const next = { ...override }
    delete next[space]
    override = next
  }
  releaseOverride = release ?? null
}

/**
 * The plugins each space's Foundation switches on (caps-01): what the space cannot work without.
 * Everything else keeps its own default until an agent's Variation switches it on.
 */
export const FOUNDATION_PLUGINS: Readonly<Record<SpaceId, readonly string[]>> = {
  chat: ['openui', 'office-suite'],
  code: ['subagents', 'worktrees'],
  workbench: ['subagents', 'variant-management']
}

/** The space's default c1–c8 files: c1, c2, c4, an empty c3, and c8's plugin choices. */
export function foundationVariant(space: SpaceId): Variant {
  const replaced = override[space]
  if (replaced) return { ...replaced }
  const prompt = PRESET_PROMPTS[space]
  return {
    [SYSTEM_PROMPT]: `${prompt.instructions}\n`,
    [GUARDRAILS]: `${prompt.guardrails}\n`,
    [MEMORY]: '',
    [TOOL_GUIDANCE]: `${prompt.toolGuidance}\n`,
    [PLUGIN_CHOICES]: `${JSON.stringify({ on: FOUNDATION_PLUGINS[space], off: [] }, null, 2)}\n`
  }
}

/** The release a Foundation ships with: this package's version. */
export function foundationRelease(): string {
  return releaseOverride ?? PACKAGE_VERSION
}

/** A stable digest of a space's default text: it changes exactly when a release changes the defaults. */
export function foundationDefaults(space: SpaceId): string {
  const defaults = foundationVariant(space)
  const hash = createHash('sha1')
  for (const rel of Object.keys(defaults).sort()) hash.update(`${rel}\0${defaults[rel]}\0`)
  return hash.digest('hex').slice(0, 16)
}

export interface FoundationId {
  space: SpaceId
  release: string
  defaults: string
}

export function foundationId(space: SpaceId): FoundationId {
  return { space, release: foundationRelease(), defaults: foundationDefaults(space) }
}

/** A short hash of one file's text, as a pinned file records the default it was edited from. */
export function textHash(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 16)
}
