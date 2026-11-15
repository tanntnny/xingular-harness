// The Claude Code marketplaces the Harness ships with. They are constants, not records the
// person added: removing one only hides it, and adding the same source again restores it.
import { createHash } from 'node:crypto'

import type { ClaudeMarketplaceSource } from './schema'

export interface DefaultMarketplace {
  id: string
  /** Shown until the first refresh reads the marketplace's own name. */
  name: string
  owner: string
  description: string
  source: Extract<ClaudeMarketplaceSource, { kind: 'github' }>
}

/** The id a marketplace gets from its source. Adding a default's source by hand yields the same id. */
export const marketplaceIdOf = (source: ClaudeMarketplaceSource): string => createHash('sha256').update(JSON.stringify(source)).digest('hex').slice(0, 24)

const github = (repo: string): DefaultMarketplace['source'] => ({ kind: 'github', repo, ref: null, path: '.claude-plugin/marketplace.json' })

const define = (name: string, description: string, repo: string): DefaultMarketplace => {
  const source = github(repo)
  return { id: marketplaceIdOf(source), name, owner: 'Anthropic', description, source }
}

export const DEFAULT_MARKETPLACES: readonly DefaultMarketplace[] = [
  define('claude-plugins-official', 'The Claude Code plugin directory: skills, commands, agents and connectors.', 'anthropics/claude-plugins-official'),
  define('anthropic-agent-skills', 'Anthropic’s public agent skills: documents, spreadsheets, design and more.', 'anthropics/skills')
]

export const isDefaultMarketplace = (id: string): boolean => DEFAULT_MARKETPLACES.some((item) => item.id === id)
