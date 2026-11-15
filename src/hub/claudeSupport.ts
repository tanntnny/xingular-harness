// Pure rules for which Claude marketplace plugins the Harness can install. No Node imports, so an
// embedding application can re-export this file and show the same answer the Harness enforces.
import type { ClaudeMarketplaceSource, HubEntry } from './schema'

export interface SnapshotTarget {
  repo: string
  sha: string
  /** A safe path inside the repository, or '.' for the repository root. */
  path: string
}

const SHA = /^[a-f0-9]{40}$/

/** owner/name, where neither part is a dot segment: the address parser would quietly turn `../x` into another repository. */
export const isRepo = (value: string): boolean => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value) && value.split('/').every((part) => part !== '.' && part !== '..')

/** A relative path inside a repository: no absolute path, no dot segments, no separators tricks. */
export function safeRepoPath(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim() || value.includes('\\') || /^(?:\.\/)?[A-Za-z]:/.test(value) || /[\x00-\x1f\x7f]/.test(value)) return null
  const path = value.replace(/^\.\//, '')
  if (path === '.' || value === './') return '.'
  if (path.startsWith('/') || path.split('/').some((part) => part === '' || part === '.' || part === '..')) return null
  return path
}

export function githubRepoOf(url: string): string | null {
  let parsed: URL
  try { parsed = new URL(url) } catch { return null }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) return null
  const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(parsed.pathname)
  return match && isRepo(`${match[1]}/${match[2]}`) ? `${match[1]}/${match[2]}` : null
}

export function pinnedGitHubUrl(url: string, sha: string | null): string | null {
  if (!sha || !SHA.test(sha)) return null
  const repo = githubRepoOf(url)
  return repo ? `git:https://github.com/${repo}@${sha}` : null
}

export function hasExactNpmVersion(packageName: string, version: string | null): boolean {
  const embedded = /^(@[a-z0-9_.-]+\/[a-z0-9_.-]+|[a-z0-9_.-]+)@(\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?)$/i.exec(packageName)
  if (embedded) return !version || version === embedded[2]
  return /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(packageName) && Boolean(version && /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version))
}

export function hasDeclaredComponents(entry: HubEntry): boolean {
  if (entry.delivery.kind !== 'claude-plugin') return false
  const declared = entry.delivery.declared
  return Boolean(declared && ((declared.skills?.length ?? 0) + (declared.commands?.length ?? 0) + (declared.agents?.length ?? 0)) > 0)
}

/**
 * The exact repository, commit and folder a plugin comes from, when every part is immutable: a
 * full commit and a public GitHub repository. Relative paths count only when the marketplace
 * itself was resolved to the commit they are relative to. A local folder never qualifies.
 */
export function snapshotTarget(entry: HubEntry, marketplace: ClaudeMarketplaceSource | null): SnapshotTarget | null {
  if (entry.delivery.kind !== 'claude-plugin') return null
  const source = entry.delivery.source
  if (source.kind === 'relative') {
    const pinned = source.pinnedRoot
    const path = safeRepoPath(source.path)
    if (!pinned || !path) return null
    // The Hub always passes the marketplace it read the entry from. Without one (a screen describing the entry), the entry's own pin is shown.
    if (marketplace && (marketplace.kind !== 'github' || marketplace.repo !== pinned.repo)) return null
    return { repo: pinned.repo, sha: pinned.sha, path }
  }
  if (source.kind === 'github') return source.sha ? { repo: source.repo, sha: source.sha, path: '.' } : null
  if (source.kind === 'url' || source.kind === 'git-subdir') {
    const repo = githubRepoOf(source.url)
    const path = source.kind === 'git-subdir' ? safeRepoPath(source.path) : '.'
    if (!repo || !source.sha || !SHA.test(source.sha) || !path) return null
    return { repo, sha: source.sha, path }
  }
  return null
}

/** A plugin that is a whole repository without declared components installs as a plain git package. */
export function needsSnapshot(target: SnapshotTarget, entry: HubEntry): boolean {
  return target.path !== '.' || hasDeclaredComponents(entry)
}

/** Why a plugin cannot be installed by the Harness, or null when it can. */
export function pluginSourceBlock(entry: HubEntry, marketplace: ClaudeMarketplaceSource | null = null): string | null {
  if (entry.delivery.kind !== 'claude-plugin') return null
  const source = entry.delivery.source
  if (source.kind === 'unsupported') return `Harness cannot fetch Claude plugin source type "${source.type}".`
  if (source.kind === 'command') return 'This plugin asks Claude Code to run a local command to create its files. Harness never executes marketplace commands.'
  if (source.kind === 'archive') return 'Claude archive plugin sources are listed but not installed by Harness yet.'
  if (source.kind === 'relative' && !source.path) return 'The relative plugin path is invalid.'
  if (source.kind === 'npm') {
    if (source.registry) return 'Custom npm registries are not yet supported for marketplace installations.'
    if (!hasExactNpmVersion(source.package, source.version)) return 'Harness installs npm plugins only at an exact version; this listing does not pin one.'
    return null
  }
  if (snapshotTarget(entry, marketplace)) return null
  if (source.kind === 'relative') return 'This relative plugin path can be installed only from a GitHub marketplace that Harness resolved to a full commit. Refresh the marketplace, or add it from GitHub.'
  return 'This source needs a public GitHub repository pinned to a full commit.'
}

/** Features of the plugin the Harness reads as inert or not at all. Never blocks an install. */
export function pluginCompatibilityNote(entry: HubEntry): string | null {
  if (entry.delivery.kind !== 'claude-plugin' || !entry.compatibility?.unsupported.length) return null
  return `Unsupported Claude Code features: ${entry.compatibility.unsupported.join(', ')}.`
}

/** The single line the terminal shows: the reason an install is refused, else a compatibility note. */
export function pluginSourceWarning(entry: HubEntry, marketplace: ClaudeMarketplaceSource | null = null): string | null {
  return pluginSourceBlock(entry, marketplace) ?? pluginCompatibilityNote(entry)
}
