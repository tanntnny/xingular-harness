import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Harness, type HarnessOptions } from '../harness'
import { PROFILE_DIRECTORY } from '../core/interactiveProfile'
import { pluginSourceWarning } from './claudeSupport'
import type { HubEntry, HubOverview, MarketplaceSummary } from './schema'

export const HUB_USAGE = `Usage: xagent hub <list | show | install | marketplace> [name] [options]

  list [--marketplace <name>] [--search <text>] [--limit <n>] [--offset <n>] [--refresh]
                               Browse the catalog and the Claude Code marketplaces
  show <name>                  Show publisher, license, source, and delivery details
  install <name>               Install the exact reviewed version, disabled and untrusted

  marketplace list             Show the marketplaces, the built-in ones included
  marketplace add <source>     Add a Claude Code marketplace: owner/repo, a GitHub URL, or a folder
  marketplace refresh [name]   Read one marketplace again, or all of them
  marketplace remove <name>    Remove a marketplace you added, or hide a built-in one
  marketplace restore-defaults Bring the built-in marketplaces back

  <name> is marketplace/plugin (add @version to pin one) or the exact id@version.

  --data <dir>                 Target data library (default: ~/.xagent/data)
  --state <dir>                Target device state (default: ~/.xagent/state)
  --refresh                    Refresh every marketplace; cached items remain usable offline
`

const VALUE_OPTIONS = ['--data', '--state', '--marketplace', '--search', '--limit', '--offset']

/** How an item is named on the command line: marketplace/plugin for a Claude plugin, else id@version. */
export function referenceOf(entry: HubEntry): string {
  return entry.delivery.kind === 'claude-plugin' && entry.marketplace ? `${entry.marketplace.name}/${entry.delivery.pluginName}` : `${entry.id}@${entry.version}`
}

function findMarketplace(overview: HubOverview, name: string): MarketplaceSummary {
  const wanted = name.toLowerCase()
  const found = (overview.marketplaces ?? []).filter(item => item.id === name || item.name.toLowerCase() === wanted)
  if (found.length === 1) return found[0]!
  throw new Error(found.length ? `${name} matches more than one marketplace. Use its id.` : `No marketplace is named ${name}. Run hub marketplace list.`)
}

function describeMarketplace(item: MarketplaceSummary): string {
  const state = item.error ? `needs attention: ${item.error}` : item.refreshedAt ? `${item.pluginCount} plugins, refreshed ${item.refreshedAt}` : 'not refreshed yet'
  return `${item.name}${item.builtin ? ' (built-in)' : ''}  ${item.source}  ${state}`
}

export async function runHubCli(argv: string[], dependencies: { home?: string; write?: (text: string) => void; createHarness?: (options: HarnessOptions) => Harness } = {}): Promise<number> {
  const write = dependencies.write ?? ((text: string) => void process.stdout.write(text))
  const args: string[] = []
  const values: Record<string, string> = {}
  let refresh = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--refresh') refresh = true
    else if (VALUE_OPTIONS.includes(arg)) {
      const value = argv[++index]
      if (!value || value.startsWith('--')) { write(`${arg} needs a value.\n`); return 2 }
      values[arg.slice(2)] = arg === '--data' || arg === '--state' ? resolve(value) : value
    } else if (arg.startsWith('--')) { write(`Unknown option ${arg}.\n`); return 2 }
    else args.push(arg)
  }
  const [command, target, ...rest] = args
  if (!command || command === 'help') { write(HUB_USAGE); return 0 }
  if (!['list', 'show', 'install', 'marketplace'].includes(command)) { write(HUB_USAGE); return 2 }
  const limit = values.limit === undefined ? 50 : Number(values.limit)
  const offset = values.offset === undefined ? 0 : Number(values.offset)
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0) { write('--limit must be a positive number and --offset a non-negative number.\n'); return 2 }
  const root = join(dependencies.home ?? homedir(), PROFILE_DIRECTORY)
  const options: HarnessOptions = { dataRoot: values.data ?? join(root, 'data'), stateDir: values.state ?? join(root, 'state') }
  const harness = dependencies.createHarness?.(options) ?? new Harness(options)
  try {
    if (command === 'marketplace') {
      const action = target ?? 'list'
      const name = rest[0]
      if (action === 'list') {
        const overview = await harness.hub.list(refresh)
        write(`${(overview.marketplaces ?? []).map(describeMarketplace).join('\n') || 'No marketplaces.'}\n`)
      } else if (action === 'add') {
        if (!name) throw new Error('Name a marketplace: owner/repo, a GitHub URL, or a folder.')
        const overview = await harness.hub.addMarketplace(name)
        write(`Added. ${(overview.marketplaces ?? []).map(describeMarketplace).join('\n')}\n`)
      } else if (action === 'refresh') {
        const overview = name ? await harness.hub.refreshMarketplace(findMarketplace(await harness.hub.list(), name).id) : await harness.hub.list(true)
        write(`${(overview.marketplaces ?? []).map(describeMarketplace).join('\n')}\n`)
      } else if (action === 'remove') {
        if (!name) throw new Error('Name the marketplace to remove. Run hub marketplace list.')
        const item = findMarketplace(await harness.hub.list(), name)
        await harness.hub.removeMarketplace(item.id)
        write(`${item.builtin ? 'Hidden' : 'Removed'} ${item.name}. Installed plugins remain.${item.builtin ? ' Run hub marketplace restore-defaults to bring it back.' : ''}\n`)
      } else if (action === 'restore-defaults') {
        const overview = await harness.hub.restoreDefaultMarketplaces()
        write(`${(overview.marketplaces ?? []).map(describeMarketplace).join('\n')}\n`)
      } else { write(HUB_USAGE); return 2 }
      return 0
    }
    const overview = await harness.hub.list(refresh)
    if (overview.error) write(`Catalog refresh failed: ${overview.error} Using ${overview.origin} content.\n`)
    if (command === 'list') {
      const search = values.search?.toLowerCase()
      const matches = overview.entries.filter(entry => (!values.marketplace || entry.marketplace?.name.toLowerCase() === values.marketplace.toLowerCase())
        && (!search || `${referenceOf(entry)} ${entry.title} ${entry.description} ${entry.category} ${entry.tags.join(' ')}`.toLowerCase().includes(search)))
      const page = matches.slice(offset, offset + limit)
      const lines = page.map(entry => `${referenceOf(entry)}  ${entry.version}  ${entry.category}  ${entry.title}${overview.installed.some(receipt => receipt.entry.id === entry.id && receipt.entry.version === entry.version) ? ' · installed' : ''}`)
      const more = matches.length > offset + page.length ? `\nShowing ${offset + 1}-${offset + page.length} of ${matches.length}. Use --offset ${offset + page.length} for more.` : ''
      write(`Library: ${options.dataRoot}\n${lines.join('\n')}${lines.length ? '' : 'Nothing matches.'}${more}\n`)
      return 0
    }
    if (!target) throw new Error('Name an item as marketplace/plugin or id@version. Run hub list to see names.')
    const { id, version } = harness.hub.resolveRef(target)
    const entry = await harness.hub.get(id, version)
    const label = `${id}@${version}`
    if (command === 'show') {
      const { bundled: _bundled, ...delivery } = entry.delivery.kind === 'registry' || entry.delivery.kind === 'document'
        ? entry.delivery
        : { ...entry.delivery, bundled: undefined }
      const warning = pluginSourceWarning(entry)
      write(`${entry.title} (${referenceOf(entry)})\n${entry.description}\nPublisher: ${entry.publisher}\nLicense: ${entry.license}\nSource: ${entry.sourceUrl}\nDelivery: ${JSON.stringify(delivery)}\n${warning ? `Note: ${warning}\n` : ''}`)
    } else {
      const receipt = await harness.hub.install(id, version)
      const delivery = receipt.entry.delivery
      const code = delivery.kind === 'pi-package' || delivery.kind === 'snapshot'
      write(receipt.document ? `Saved ${label} in ${options.dataRoot}/hub/documents/${receipt.document}. Open this library in a compatible application to apply it.\n` : `Installed ${label}${delivery.kind === 'snapshot' ? ` from ${delivery.repo}@${delivery.sha.slice(0, 7)}` : ''}, switched off. Attach it separately${code ? ' and review/trust any code' : ''} before using it.\n`)
    }
    return 0
  } catch (error) { write(`${error instanceof Error ? error.message : String(error)}\n`); return 1 }
  finally { await harness.close() }
}
