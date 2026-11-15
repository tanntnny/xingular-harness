import { z } from 'zod'

export const HUB_CATALOG_URL = 'https://raw.githubusercontent.com/tanntnny/xingular-hub/main/catalog.json'
export const HUB_MAX_BYTES = 16 * 1024 * 1024
export const HUB_PREVIEW_PAGE_BYTES = 16 * 1024

/** owner/name with no dot segment: the address parser would quietly turn `../x` into another repository. */
const repo = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).refine((value) => value.split('/').every((part) => part !== '.' && part !== '..'), 'Use a GitHub repository written as owner/name.')
const httpsUrl = z.string().max(2000).url().refine((value) => {
  const url = new URL(value)
  return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !url.port
}, 'Use a public HTTPS URL without credentials, queries, or fragments.')
const payload = {
  url: httpsUrl,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bundled: z.string().max(HUB_MAX_BYTES).optional()
}

export const claudeMarketplaceSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('github'), repo, ref: z.string().max(200).nullable(), path: z.string().max(500) }).strict(),
  z.object({ kind: z.literal('url'), url: httpsUrl }).strict(),
  z.object({ kind: z.literal('directory'), path: z.string().min(1).max(2000) }).strict(),
  z.object({ kind: z.literal('file'), path: z.string().min(1).max(2000) }).strict()
])

export const claudePluginSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('relative'), path: z.string().max(500), pinnedRoot: z.object({ repo, sha: z.string().regex(/^[a-f0-9]{40}$/) }).strict().optional() }).strict(),
  z.object({ kind: z.literal('github'), repo, ref: z.string().max(200).nullable(), sha: z.string().regex(/^[a-f0-9]{40}$/).nullable() }).strict(),
  z.object({ kind: z.literal('url'), url: z.string().max(2000).min(1), ref: z.string().max(200).nullable(), sha: z.string().regex(/^[a-f0-9]{40}$/).nullable() }).strict(),
  z.object({ kind: z.literal('git-subdir'), url: z.string().max(2000).min(1), path: z.string().max(500), ref: z.string().max(200).nullable(), sha: z.string().regex(/^[a-f0-9]{40}$/).nullable() }).strict(),
  z.object({ kind: z.literal('npm'), package: z.string().max(500).min(1), version: z.string().max(200).nullable(), registry: z.string().max(1000).nullable() }).strict(),
  z.object({ kind: z.literal('archive'), url: z.string().max(2000).min(1), sha256: z.string().regex(/^[a-fA-F0-9]{64}$/).nullable() }).strict(),
  z.object({ kind: z.literal('command'), command: z.string().max(500), timeout: z.number().int().min(1).max(600).nullable(), mode: z.enum(['copy', 'link']) }).strict(),
  z.object({ kind: z.literal('unsupported'), type: z.string().max(100) }).strict()
])

const declaredPaths = z.array(z.string().min(1).max(500)).max(100)
export const claudeDeclaredComponentsSchema = z.object({ skills: declaredPaths.optional(), commands: declaredPaths.optional(), agents: declaredPaths.optional() }).strict()

export const hubDeliverySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('registry'), registryKind: z.enum(['skills', 'prompts', 'rules']), ...payload }).strict(),
  z.object({ kind: z.literal('document'), ...payload }).strict(),
  z.object({ kind: z.literal('pi-package'), source: z.string().max(2000).refine((source) =>
    /^npm:(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+@\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(source)
    || /^git:https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(?:\.git)?@[a-f0-9]{40}$/.test(source),
  'Packages must use an exact npm version or a GitHub commit.') }).strict(),
  z.object({ kind: z.literal('claude-plugin'), marketplaceId: z.string().regex(/^[a-f0-9]{16,64}$/), pluginName: z.string().min(1).max(100), source: claudePluginSourceSchema, declared: claudeDeclaredComponentsSchema.optional() }).strict(),
  // An immutable copy of one folder of a GitHub commit, kept in the data root and owned by its receipt.
  z.object({ kind: z.literal('snapshot'), repo, sha: z.string().regex(/^[a-f0-9]{40}$/), path: z.string().min(1).max(500), sha256: z.string().regex(/^[a-f0-9]{64}$/), files: z.number().int().nonnegative(), bytes: z.number().int().nonnegative(), overlay: z.boolean() }).strict()
])

export const hubEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,64}\/[a-z0-9-]{1,64}$/),
  title: z.string().min(1).max(100),
  description: z.string().min(1).max(500),
  publisher: z.string().min(1).max(100),
  license: z.string().min(1).max(100),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/),
  category: z.string().regex(/^[a-z][a-z-]{0,40}$/),
  channel: z.enum(['official', 'community']),
  tags: z.array(z.string().max(60)).max(20),
  requires: z.record(z.string(), z.string().regex(/^\d+\.\d+\.\d+$/)),
  sourceUrl: httpsUrl,
  marketplace: z.object({ id: z.string().regex(/^[a-f0-9]{16,64}$/), name: z.string().min(1).max(100), format: z.literal('claude-code') }).strict().optional(),
  // Counts the publisher reports for the listing. The harness never measures them.
  stats: z.object({ installs: z.number().int().nonnegative().max(1_000_000_000).optional() }).strict().optional(),
  compatibility: z.object({ supported: z.array(z.string().max(80)).max(20), unsupported: z.array(z.string().max(120)).max(30) }).strict().optional(),
  delivery: hubDeliverySchema
}).strict()

export const hubCatalogSchema = z.object({
  schemaVersion: z.literal(1),
  entries: z.array(hubEntrySchema).max(2000)
}).strict().superRefine((catalog, ctx) => {
  const keys = new Set<string>()
  catalog.entries.forEach((entry, index) => {
    const key = `${entry.id}@${entry.version}`
    if (keys.has(key)) ctx.addIssue({ code: 'custom', path: ['entries', index, 'id'], message: 'Duplicate catalog item version.' })
    keys.add(key)
    if (entry.delivery.kind === 'claude-plugin' || entry.delivery.kind === 'snapshot') ctx.addIssue({ code: 'custom', path: ['entries', index, 'delivery'], message: 'Claude plugins must come from an imported marketplace.' })
  })
})

export const hubReceiptSchema = z.object({
  entry: hubEntrySchema,
  installedAt: z.string(),
  resourceIds: z.array(z.string()),
  document: z.string().nullable(),
  provenance: z.object({ marketplaceSource: claudeMarketplaceSourceSchema, pluginSource: claudePluginSourceSchema }).strict().optional(),
  state: z.enum(['installed', 'changed', 'incomplete']).optional(),
  /** The package source Pi's settings name for this receipt. Reported by `hub.list`, never stored. */
  packageSource: z.string().nullable().optional()
}).strict()

export const hubPreviewPageSchema = z.object({
  entry: hubEntrySchema,
  content: z.string(),
  offset: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  done: z.boolean()
}).strict()

export const claudeMarketplaceRecordSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{16,64}$/),
  name: z.string().min(1).max(100),
  owner: z.string().min(1).max(100),
  description: z.string().max(500),
  source: claudeMarketplaceSourceSchema,
  importedAt: z.string()
}).strict()

export const claudeMarketplaceCacheSchema = z.object({
  entries: z.array(hubEntrySchema).max(2000),
  refreshedAt: z.string().nullable(),
  error: z.string().nullable(),
  /** The full commit the manifest and its relative plugin paths were read from, when known. */
  commit: z.string().regex(/^[a-f0-9]{40}$/).nullable().optional(),
  name: z.string().min(1).max(100).optional(),
  owner: z.string().min(1).max(100).optional()
}).strict()

/** Built-in marketplaces the person removed. Kept apart from marketplaces.json so older builds still read that file. */
export const marketplaceDefaultsSchema = z.object({ removed: z.array(z.string().regex(/^[a-f0-9]{16,64}$/)).max(20) }).strict()

export const marketplaceSummarySchema = z.object({
  id: z.string().regex(/^[a-f0-9]{16,64}$/),
  name: z.string().min(1).max(100),
  format: z.literal('claude-code'),
  source: z.string().max(2000),
  pluginCount: z.number().int().nonnegative(),
  refreshedAt: z.string().nullable(),
  error: z.string().nullable(),
  /** A marketplace the Harness ships with. Removing it hides it; it can be restored. */
  builtin: z.boolean().optional()
}).strict()

export const hubOverviewSchema = z.object({
  entries: z.array(hubEntrySchema),
  installed: z.array(hubReceiptSchema),
  marketplaces: z.array(marketplaceSummarySchema).optional(),
  /** Names of built-in marketplaces the person hid, so a screen can offer to restore them. */
  hiddenDefaults: z.array(z.string()).optional(),
  origin: z.enum(['bundled', 'cached', 'remote']),
  refreshedAt: z.string().nullable(),
  error: z.string().nullable(),
  dataRoot: z.string().nullable(),
  stateDir: z.string()
})

export type ClaudeMarketplaceSource = z.infer<typeof claudeMarketplaceSourceSchema>
export type ClaudePluginSource = z.infer<typeof claudePluginSourceSchema>
export type ClaudeMarketplaceRecord = z.infer<typeof claudeMarketplaceRecordSchema>
export type ClaudeDeclaredComponents = z.infer<typeof claudeDeclaredComponentsSchema>
export type MarketplaceSummary = z.infer<typeof marketplaceSummarySchema>
export type HubEntry = z.infer<typeof hubEntrySchema>
export type HubCatalog = z.infer<typeof hubCatalogSchema>
export type HubReceipt = z.infer<typeof hubReceiptSchema>
export type HubPreviewPage = z.infer<typeof hubPreviewPageSchema>
export type HubOverview = z.infer<typeof hubOverviewSchema>

export function meetsMinimum(actual: string, minimum: string): boolean {
  const left = actual.split(/[.-]/).slice(0, 3).map(Number)
  const right = minimum.split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index]
  }
  return true
}
