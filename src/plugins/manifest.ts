// What a package says about itself in its `package.json`: Pi's own fields, and under `harness`
// which part of the harness it extends, its command namespace, the file of hooks it runs and the
// folder of subagent profiles it brings. A package written for other agent harnesses may have no
// `package.json`; its `plugin.json` then names and describes it.
import { constants, closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import { z } from 'zod'

import { safeRelative } from '../core/fs'
import type { ConnectorTemplate } from './types'

export interface PackageManifest {
  name: string
  description: string
  version: string | null
  /** The parts it adds to, by id: `memory`, `wiki`, `history`. */
  extends: string[]
  /** Stable terminal command namespace, or `null` to use the normalized package name. */
  commandPrefix: string | null
  /** A prompt template name exposed only at the package namespace root. */
  defaultPrompt: string | null
  /** The hooks file, inside the package, or `null` when it has none. */
  hooks: string | null
  /** The folder of subagent profiles, inside the package. `agents` unless the manifest names another. */
  agents: string
  /** Skill folders a foreign manifest declares, relative to the package root. */
  skills: string[]
  /**
   * The manifest says it is the whole definition (`strict: false`) and lists its skills, as a marketplace
   * skill bundle does: only those skills belong to the plugin, not every folder under `skills/`.
   */
  exclusiveSkills: boolean
  /** Data-only remote connector forms. Invalid templates are ignored; none can carry credentials. */
  connectorTemplates: ConnectorTemplate[]
  /** Claude-layout paths and unsupported features, read as inert data. */
  claude: { commands: string[]; agents: string[] | null; warnings: string[] } | null
}

interface Raw {
  name?: unknown
  description?: unknown
  version?: unknown
  harness?: unknown
  skills?: unknown
}

const connectorTemplateSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1).max(120),
  description: z.string().max(500),
  url: z.string().url().startsWith('https://'),
  auth: z.enum(['none', 'headers', 'oauth']),
  oauthClient: z.enum(['dynamic', 'user']).nullable(),
  oauthScopes: z.array(z.string().max(500)).max(30),
  docsUrl: z.string().url().startsWith('https://').nullable(),
  fields: z.array(z.object({
    header: z.string().regex(/^[A-Za-z0-9_-]+$/),
    label: z.string().min(1).max(120),
    prefix: z.string().max(100),
    help: z.string().max(500)
  }).strict()).max(12),
  setup: z.array(z.string().max(1000)).max(20),
  notice: z.string().max(1000).nullable()
}).strict().superRefine((template, context) => {
  const oauth = template.auth === 'oauth'
  const headers = template.auth === 'headers'
  if (oauth !== (template.oauthClient !== null)) context.addIssue({ code: 'custom', message: 'OAuth templates must state a client type and other templates must not.', path: ['oauthClient'] })
  if (headers !== (template.fields.length > 0)) context.addIssue({ code: 'custom', message: 'Header templates must declare input fields and other templates must not.', path: ['fields'] })
})

/** A path inside the package, or `null` for one that is missing, absolute, or climbs out of it. */
function inside(path: unknown): string | null {
  if (typeof path !== 'string' || !path.trim()) return null
  try {
    return safeRelative(path.replace(/^\.\//, '').replace(/\/+$/, ''))
  } catch {
    return null
  }
}

/** The plugin manifests other agent harnesses read, in the order they are tried. */
const PLUGIN_MANIFESTS = ['plugin.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json'] as const

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)
const MAX_MANIFEST_BYTES = 256 * 1024

/** Read only a small regular manifest; reject symlinked files and parent directories. */
function readPackageJson<T>(packageRoot: string, relativePath: string, fallback: T): T {
  let fd: number | null = null
  try {
    const root = realpathSync(packageRoot)
    const segments = relativePath.split(/[\\/]/)
    let parent = root
    for (const segment of segments.slice(0, -1)) {
      parent = join(parent, segment)
      const metadata = lstatSync(parent)
      if (metadata.isSymbolicLink() || !metadata.isDirectory()) return fallback
    }
    const path = join(parent, segments[segments.length - 1]!)
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const metadata = fstatSync(fd)
    if (!metadata.isFile() || metadata.size > MAX_MANIFEST_BYTES) return fallback
    return JSON.parse(readFileSync(fd, 'utf8')) as T
  } catch {
    return fallback
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

function pluginJson(packageRoot: string): Raw {
  for (const file of PLUGIN_MANIFESTS) {
    const found = readPackageJson<unknown>(packageRoot, file, null)
    if (found && typeof found === 'object' && !Array.isArray(found)) return found as Raw
  }
  return {}
}

/**
 * The skill folders a foreign plugin manifest declares. Pi reads only a package's own `skills`
 * folder and its `package.json` manifest, so a Claude- or Codex-layout package otherwise installs
 * and contributes nothing.
 */
function declaredSkills(packageRoot: string): string[] {
  for (const file of PLUGIN_MANIFESTS) {
    const value = readPackageJson<unknown>(packageRoot, file, {})
    const found = value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : {}
    const listed = typeof found.skills === 'string' ? [found.skills] : Array.isArray(found.skills) ? found.skills : []
    const skills = listed.flatMap((entry) => {
      const path = entry === '.' || entry === './' ? '.' : inside(entry)
      return path ? [path] : []
    })
    if (skills.length) return skills
  }
  return []
}

function claudeConnectors(root: string, raw: Record<string, unknown>): ConnectorTemplate[] {
  let configured = raw.mcpServers
  if (configured === undefined) {
    configured = readPackageJson<unknown>(root, '.mcp.json', null)
  }
  if (!configured || typeof configured !== 'object' || Array.isArray(configured)) return []
  const record = configured as Record<string, unknown>
  const servers = record.mcpServers && typeof record.mcpServers === 'object' && !Array.isArray(record.mcpServers) ? record.mcpServers as Record<string, unknown> : record
  return Object.entries(servers).slice(0, 20).flatMap(([name, value]) => {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name) || !value || typeof value !== 'object' || Array.isArray(value)) return []
    const server = value as Record<string, unknown>
    if (Object.keys(server).some(key => key !== 'type' && key !== 'url') || !['http', 'sse'].includes(String(server.type)) || typeof server.url !== 'string') return []
    let url: URL
    try { url = new URL(server.url) } catch { return [] }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port || server.url.includes('${')) return []
    const template = connectorTemplateSchema.safeParse({ id: name, name, description: 'Remote MCP server from the plugin.', url: url.toString(), auth: 'none', oauthClient: null, oauthScopes: [], docsUrl: null, fields: [], setup: [], notice: 'Review this server before saving it. No connection or approval is created automatically.' })
    return template.success ? [template.data] : []
  })
}

function claudeManifest(root: string): PackageManifest['claude'] {
  const path = join(root, '.claude-plugin/plugin.json')
  const manifestExists = existsSync(path)
  const layout = ['commands', 'agents', 'skills', 'hooks/hooks.json', '.mcp.json', '.lsp.json'].some((entry) => existsSync(join(root, entry)))
  if (!manifestExists && (existsSync(join(root, 'package.json')) || !layout)) return null
  const value = readPackageJson<unknown>(root, '.claude-plugin/plugin.json', {})
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  const warnings: string[] = ['skills, commands and agents use Harness semantics; Claude-specific frontmatter, substitutions and permissions may not apply', 'agent discovery is limited to 50 files and eight nested directories; profile names are not Claude-qualified']
  const paths = (key: string, fallback: string[]): string[] => {
    if (!(key in raw)) return fallback
    const value = raw[key]
    const entries = typeof value === 'string' ? [value] : Array.isArray(value) ? value : []
    const valid = entries.flatMap((entry) => {
      const safe = key === 'skills' && (entry === '.' || entry === './') ? '.' : inside(entry)
      return safe ? [safe] : []
    })
    if (valid.length !== entries.length || (!Array.isArray(value) && typeof value !== 'string')) warnings.push(`${key}: unsupported or unsafe declaration`)
    return valid
  }
  const commands = paths('commands', ['commands'])
  const agents = 'agents' in raw ? paths('agents', []) : null
  if ('skills' in raw) paths('skills', [])
  const unsupported: [string, string][] = [
    ['hooks', 'hooks/hooks.json'], ['lspServers', '.lsp.json'],
    ['outputStyles', 'output-styles'], ['workflows', 'workflows'], ['settings', 'settings.json'],
    ['channels', ''], ['userConfig', ''], ['dependencies', ''], ['types', ''],
    ['themes', 'themes'], ['monitors', 'monitors/monitors.json'], ['evals', 'evals'], ['bin', 'bin']
  ]
  for (const [key, file] of unsupported) if (key in raw || (file && existsSync(join(root, file)))) warnings.push(`${key}: unsupported`)
  if ('mcpServers' in raw || existsSync(join(root, '.mcp.json'))) warnings.push('mcpServers: only simple HTTPS servers can be offered for separate setup; other definitions are inactive')
  if (raw.experimental && typeof raw.experimental === 'object') warnings.push('experimental components: unsupported')
  if (raw.defaultEnabled !== undefined) warnings.push('defaultEnabled: ignored; Harness attachments apply')
  return { commands, agents, warnings }
}

export function packageManifest(packageRoot: string): PackageManifest {
  const manifest = readPackageJson<Raw>(packageRoot, 'package.json', {})
  // Only a package without a name of its own is described by its plugin.json.
  const plugin = text(manifest.name) ? {} : pluginJson(packageRoot)
  const own = (manifest.harness && typeof manifest.harness === 'object' && !Array.isArray(manifest.harness) ? manifest.harness : {}) as { extends?: unknown; hooks?: unknown; agents?: unknown; connectors?: unknown; commandPrefix?: unknown; defaultPrompt?: unknown }
  const pluginName = text(plugin.name)
  const claude = claudeManifest(packageRoot)
  const claudeValue = readPackageJson<unknown>(packageRoot, '.claude-plugin/plugin.json', {})
  const claudeRaw = claudeValue && typeof claudeValue === 'object' && !Array.isArray(claudeValue) ? claudeValue as Record<string, unknown> : {}
  const declared = declaredSkills(packageRoot)
  const exclusiveSkills = claude !== null && claudeRaw.strict === false && declared.length > 0
  return {
    name: text(manifest.name) ?? (pluginName && /^[a-z0-9][a-z0-9._-]*$/i.test(pluginName) ? pluginName : basename(packageRoot)),
    description: text(manifest.description) ?? text(plugin.description) ?? '',
    version: text(manifest.version) ?? text(plugin.version),
    extends: (Array.isArray(own.extends) ? own.extends : typeof own.extends === 'string' ? [own.extends] : []).filter((id): id is string => typeof id === 'string' && !!id),
    commandPrefix: typeof own.commandPrefix === 'string' && /^[a-z][a-z0-9-]*$/i.test(own.commandPrefix) && !['plugin', 'skill'].includes(own.commandPrefix.toLowerCase()) ? own.commandPrefix.toLowerCase() : null,
    defaultPrompt: typeof own.defaultPrompt === 'string' && /^[a-z][a-z0-9-]*$/.test(own.defaultPrompt) ? own.defaultPrompt : null,
    hooks: inside(own.hooks),
    agents: inside(own.agents) ?? 'agents',
    skills: [...(claude && !exclusiveSkills ? ['skills', ...(existsSync(join(packageRoot, 'SKILL.md')) && !existsSync(join(packageRoot, 'skills')) && !('skills' in claudeRaw) ? ['.'] : [])] : []), ...declared],
    exclusiveSkills,
    claude,
    connectorTemplates: [
      ...(Array.isArray(own.connectors) ? own.connectors : []).flatMap((value) => {
        const parsed = connectorTemplateSchema.safeParse(value)
        return parsed.success ? [parsed.data] : []
      }),
      ...(claude ? claudeConnectors(packageRoot, claudeRaw) : [])
    ].filter((template, index, templates) => templates.findIndex(other => other.id === template.id) === index)
  }
}
