import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

import { githubRepoOf, isRepo, safeRepoPath } from './claudeSupport'
import { claudePluginSourceSchema, hubEntrySchema, type ClaudeDeclaredComponents, type ClaudeMarketplaceSource, type HubEntry } from './schema'

export { hasExactNpmVersion, pinnedGitHubUrl, pluginSourceWarning } from './claudeSupport'

export interface ParsedClaudeMarketplace {
  name: string
  owner: string
  description: string
  entries: HubEntry[]
  problems: string[]
}

const text = (value: unknown, fallback = ''): string => typeof value === 'string' && value.trim() ? value.trim() : fallback
/** A long description is shortened rather than hiding the plugin from the catalog. */
const clamp = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}\u2026` : value)
const validName = (value: string): boolean => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(value) && !value.includes('..')

export function normalizeMarketplaceSource(input: string): ClaudeMarketplaceSource {
  const source = input.trim()
  if (!source) throw new Error('Enter a Claude Code marketplace URL, GitHub repository, or local marketplace folder.')
  const shorthand = /^(?:github:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:[@#]([A-Za-z0-9._/-]+))?$/.exec(source)
  if (shorthand && !isRepo(`${shorthand[1]}/${shorthand[2]}`)) throw new Error('Use a GitHub repository written as owner/name.')
  if (shorthand) return { kind: 'github', repo: `${shorthand[1]}/${shorthand[2]}`, ref: shorthand[3] ?? null, path: '.claude-plugin/marketplace.json' }
  if (source.startsWith('~/')) return { kind: 'directory', path: resolve(process.env.HOME || '', source.slice(2)) }
  if (source.startsWith('/') || /^[A-Za-z]:[\\/]/.test(source)) {
    const path = resolve(source)
    return path.toLowerCase().endsWith('.json') ? { kind: 'file', path } : { kind: 'directory', path }
  }
  let url: URL
  try { url = new URL(source) } catch { throw new Error('Use owner/repo, a public raw.githubusercontent.com marketplace.json URL, or a local marketplace folder.') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port) throw new Error('Marketplace URLs must be public HTTPS links without credentials or query parameters.')
  if (url.hostname === 'github.com') {
    const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.pathname)
    if (match) return { kind: 'github', repo: `${match[1]}/${match[2]}`, ref: null, path: '.claude-plugin/marketplace.json' }
  }
  if (url.hostname !== 'raw.githubusercontent.com' || !url.pathname.toLowerCase().endsWith('.json')) throw new Error('Use a GitHub repository or public raw.githubusercontent.com JSON link.')
  return { kind: 'url', url: url.toString() }
}

function sourceFromEntry(value: unknown, pluginRoot: unknown): ReturnType<typeof claudePluginSourceSchema.parse> {
  if (typeof value === 'string') {
    const path = safeRepoPath(value)
    const root = safeRepoPath(pluginRoot)
    if (!path) return { kind: 'unsupported', type: 'relative-path' }
    if (value === '.' || value.startsWith('./')) return { kind: 'relative', path }
    if (root && !value.includes('/') && !value.includes('\\')) return { kind: 'relative', path: root === '.' ? path : `${root}/${path}` }
    return { kind: 'unsupported', type: 'relative-path' }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { kind: 'unsupported', type: 'missing' }
  const source = value as Record<string, unknown>
  const kind = text(source.source)
  if (kind === 'github') {
    const repo = text(source.repo)
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return { kind: 'unsupported', type: 'github' }
    return claudePluginSourceSchema.parse({ kind: 'github', repo, ref: text(source.ref) || null, sha: text(source.sha) || null })
  }
  if (kind === 'url') return claudePluginSourceSchema.parse({ kind: 'url', url: text(source.url), ref: text(source.ref) || null, sha: text(source.sha) || null })
  if (kind === 'git-subdir') return claudePluginSourceSchema.parse({ kind: 'git-subdir', url: text(source.url), path: safeRepoPath(source.path), ref: text(source.ref) || null, sha: text(source.sha) || null })
  if (kind === 'npm') return claudePluginSourceSchema.parse({ kind: 'npm', package: text(source.package), version: text(source.version) || null, registry: text(source.registry) || null })
  if (kind === 'archive') return claudePluginSourceSchema.parse({ kind: 'archive', url: text(source.url), sha256: text(source.sha256) || null })
  if (kind === 'command') return claudePluginSourceSchema.parse({ kind: 'command', command: text(source.command), timeout: typeof source.timeout === 'number' ? source.timeout : null, mode: source.mode === 'link' ? 'link' : 'copy' })
  return { kind: 'unsupported', type: kind || 'unknown' }
}

// Skills, commands and agents a marketplace entry declares are read from an immutable snapshot.
const DECLARED: Record<string, string> = { skills: 'Skills', commands: 'Commands', agents: 'Agents' }
const COMPONENTS: Record<string, string> = {
  hooks: 'Hooks', mcpServers: 'MCP servers',
  lspServers: 'LSP servers', outputStyles: 'Output styles', workflows: 'Workflows', themes: 'Themes',
  settings: 'Plugin settings', userConfig: 'Plugin configuration', dependencies: 'Dependencies', channels: 'Channels',
  experimental: 'Experimental components'
}
function declaredComponents(raw: Record<string, unknown>): { declared: ClaudeDeclaredComponents | undefined; problems: string[] } {
  const declared: ClaudeDeclaredComponents = {}
  const problems: string[] = []
  for (const key of Object.keys(DECLARED) as Array<keyof ClaudeDeclaredComponents>) {
    const value = raw[key]
    if (value === undefined) continue
    const list = typeof value === 'string' ? [value] : Array.isArray(value) ? value : null
    const paths = list?.map(item => safeRepoPath(item)) ?? []
    if (!list || !paths.length || paths.some(path => path === null || path === '.')) { problems.push(`Declared ${key} are not safe relative paths and were ignored.`); continue }
    declared[key] = [...new Set(paths as string[])].slice(0, 100)
  }
  return { declared: Object.keys(declared).length ? declared : undefined, problems }
}

function compatibility(raw: Record<string, unknown>, source: ReturnType<typeof claudePluginSourceSchema.parse>, declared: ClaudeDeclaredComponents | undefined) {
  const supported: string[] = []
  const unsupported = Object.keys(COMPONENTS).filter(key => raw[key] !== undefined).map(key => `Marketplace-declared ${COMPONENTS[key]}`)
  const snapshottable = source.kind === 'relative' || source.kind === 'github' || source.kind === 'url' || source.kind === 'git-subdir'
  for (const key of Object.keys(DECLARED)) {
    if (raw[key] === undefined) continue
    if (snapshottable && declared?.[key as keyof ClaudeDeclaredComponents]) supported.push(`Marketplace-declared ${DECLARED[key]}`)
    else unsupported.push(`Marketplace-declared ${DECLARED[key]}`)
  }
  if (source.kind === 'command') unsupported.push('Command-based installation (never executed by Harness)')
  else if (source.kind === 'archive') unsupported.push('Archive installation (not yet supported)')
  else if (source.kind === 'unsupported') unsupported.push(`Plugin source type: ${source.type}`)
  return { supported, unsupported }
}

/** A version names the entry's exact content, and for a relative path the commit it is relative to. */
function stableVersion(plugin: Record<string, unknown>, commit: string | null): string {
  const version = text(plugin.version)
  const digest = createHash('sha256').update(JSON.stringify(plugin)).update(commit ?? '').digest('hex').slice(0, 12)
  if (/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) return `${version}${version.includes('-') ? '.' : '-'}claude.${digest}`
  return `0.0.0-claude.${digest}`
}

function marketplaceEntryId(marketplaceId: string, pluginName: string): string {
  const digest = createHash('sha256').update(`${marketplaceId}/${pluginName}`).digest('hex').slice(0, 24)
  return `claude-code/${digest}`
}

export interface ParseOptions {
  /** The full commit the manifest was read from. Relative plugin paths are pinned to it. */
  commit?: string | null
  /** Shown as the publisher instead of the manifest's owner, for marketplaces the Harness ships with. */
  publisher?: string
}

export function parseClaudeMarketplace(value: unknown, source: ClaudeMarketplaceSource, marketplaceId: string, options: ParseOptions = {}): ParsedClaudeMarketplace {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Claude marketplace JSON must be an object.')
  const raw = value as Record<string, unknown>
  const name = text(raw.name)
  if (!validName(name)) throw new Error('Claude marketplace name is missing or invalid.')
  const owner = raw.owner && typeof raw.owner === 'object' && !Array.isArray(raw.owner) ? raw.owner as Record<string, unknown> : {}
  const ownerName = text(owner.name)
  if (!ownerName || !Array.isArray(raw.plugins)) throw new Error('Claude marketplace JSON needs an owner name and a plugins array.')
  const metadata = raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata) ? raw.metadata as Record<string, unknown> : {}
  const pluginRoot = safeRepoPath(metadata.pluginRoot)
  const entries: HubEntry[] = []
  const problems: string[] = []
  // A GitHub marketplace added at a full commit is already pinned; otherwise use the commit it was resolved to.
  const pinnedCommit = source.kind === 'github' ? (source.ref && /^[a-f0-9]{40}$/.test(source.ref) ? source.ref : options.commit ?? null) : null
  for (const [index, item] of raw.plugins.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) { problems.push(`Plugin entry ${index + 1} is not an object.`); continue }
    const plugin = item as Record<string, unknown>
    const pluginName = text(plugin.name)
    if (!validName(pluginName) || plugin.source === undefined) { problems.push(`Plugin entry ${index + 1} needs a valid name and source.`); continue }
    let deliverySource: ReturnType<typeof claudePluginSourceSchema.parse>
    try { deliverySource = sourceFromEntry(plugin.source, pluginRoot) } catch {
      problems.push(`Plugin ${pluginName} has an invalid source.`)
      continue
    }
    if (deliverySource.kind === 'relative' && source.kind === 'github' && pinnedCommit) {
      deliverySource = { ...deliverySource, pinnedRoot: { repo: source.repo, sha: pinnedCommit } }
    }
    const id = marketplaceEntryId(marketplaceId, pluginName)
    const commitForVersion = deliverySource.kind === 'relative' && pinnedCommit && !(source.kind === 'github' && source.ref === pinnedCommit) ? pinnedCommit : null
    const version = stableVersion(plugin, commitForVersion)
    const { declared, problems: declaredProblems } = declaredComponents(plugin)
    for (const problem of declaredProblems) problems.push(`Plugin ${pluginName}: ${problem}`)
    const detail = compatibility(plugin, deliverySource, declared)
    const pinned = deliverySource.kind === 'relative' ? deliverySource.pinnedRoot : undefined
    const sourceUrl = pinned
      ? `https://github.com/${pinned.repo}/tree/${pinned.sha}${deliverySource.kind === 'relative' && deliverySource.path !== '.' ? `/${deliverySource.path}` : ''}`
      : deliverySource.kind === 'git-subdir' && githubRepoOf(deliverySource.url) && deliverySource.sha && safeRepoPath(deliverySource.path)
        ? `https://github.com/${githubRepoOf(deliverySource.url)}/tree/${deliverySource.sha}${deliverySource.path === '.' ? '' : `/${deliverySource.path}`}`
        : source.kind === 'github' ? `https://github.com/${source.repo}` : source.kind === 'url' ? source.url : 'https://claude-code.local/marketplaces/' + marketplaceId
    const official = source.kind === 'github' && source.repo.toLowerCase().startsWith('anthropics/')
    const entry = {
      id,
      title: clamp(text(plugin.displayName, pluginName), 100),
      description: clamp(text(plugin.description, 'Claude Code plugin from ' + name + '.'), 500),
      publisher: clamp(options.publisher ?? ownerName, 100),
      license: clamp(text(plugin.license, 'See marketplace source'), 100),
      version,
      category: 'plugin',
      channel: official ? 'official' as const : 'community' as const,
      tags: Array.isArray(plugin.tags) ? plugin.tags.filter((tag): tag is string => typeof tag === 'string').map(tag => clamp(tag, 60)).slice(0, 20) : [],
      requires: {},
      sourceUrl,
      marketplace: { id: marketplaceId, name, format: 'claude-code' as const },
      compatibility: detail,
      delivery: { kind: 'claude-plugin' as const, marketplaceId, pluginName, source: deliverySource, ...(declared ? { declared } : {}) }
    }
    const parsed = hubEntrySchema.safeParse(entry)
    if (!parsed.success) { problems.push(`Plugin ${pluginName} has invalid metadata.`); continue }
    if (entries.some(existing => existing.id === parsed.data.id)) { problems.push(`Plugin ${pluginName} is listed more than once.`); continue }
    entries.push(parsed.data)
  }
  return { name, owner: ownerName, description: text(raw.description, text(metadata.description)), entries, problems }
}

export function marketplaceSourceLabel(source: ClaudeMarketplaceSource): string {
  if (source.kind === 'github') return `github.com/${source.repo}${source.ref ? `@${source.ref}` : ''}`
  if (source.kind === 'url') return source.url
  return source.path
}
