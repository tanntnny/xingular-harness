// Installing, updating and removing a package. Pi's own package manager does the work, against
// the settings every account shares, so the `pi` command and the harness agree on what is
// installed. Fetching runs none of a package's code, and what was installed is switched off and
// untrusted until a person has looked at it.
import { existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'

import { ensureSharedDir } from '../accounts/env'
import { invalid, notFound } from '../core/errors'
import { now } from '../core/fs'
import type { Harness } from '../harness'
import { receiptPackageSource } from '../hub/receipts'
import { loadPi } from '../pi/runtime'
import { ensureAdopted, list, type PluginScope } from './api'
import * as attachments from './attachments'
import { withoutInstallScripts } from './discover'
import type { Plugin } from './types'

/**
 * A code-hosting page for a folder or file inside a repository. Pi installs a repository, so a
 * pasted `tree` or `blob` address must not reach the package manager as one.
 */
function repositoryPage(source: string): string | null {
  let url: URL
  try {
    url = new URL(source)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.replace(/^www\./, '')
  const parts = url.pathname.split('/').filter(Boolean)
  const repository = (): string => `${url.protocol}//${host}/${parts[0]}/${parts[1]}`
  if (host === 'github.com' && parts.length >= 4 && (parts[2] === 'tree' || parts[2] === 'blob')) return repository()
  if (host === 'gitlab.com' && parts.length >= 5 && parts[2] === '-' && (parts[3] === 'tree' || parts[3] === 'blob')) return repository()
  return null
}

/** A folder on this machine, or a package as Pi's settings name it. A bare name is an npm package. */
export function normalizeSource(input: string): string {
  const source = input.trim()
  if (!source) throw invalid('Name a package: a folder, an npm name, or a git address.')
  const page = repositoryPage(source)
  if (page) throw invalid(`That address is a page inside a repository, not a package. Install ${page} as a package, or copy its skill folder into <project>/.agents/skills/ for one project or ~/.agents/skills/ for every project.`)
  if (source.startsWith('~/')) return join(process.env.HOME || homedir(), source.slice(2))
  if (isAbsolute(source)) return resolve(source)
  if (source.startsWith('./') || source.startsWith('../')) throw invalid('Give the whole path of the folder.')
  return /^(npm:|git:|https?:\/\/|ssh:\/\/|git@)/.test(source) ? source : `npm:${source}`
}

async function manager(harness: Harness) {
  const pi = await loadPi()
  // The shared folder is where `settings.json` really is; an account's own is a link to it.
  const agentDir = ensureSharedDir(harness.accounts.dir)
  const settings = pi.SettingsManager.create(harness.stateDir, agentDir)
  return { settings, packages: new pi.DefaultPackageManager({ cwd: harness.stateDir, agentDir, settingsManager: settings }) }
}

const changed = (harness: Harness): void => harness.bus.emit({ type: 'plugins.changed' })

/**
 * Installs a package for every account. It arrives switched off, and if it brings code, not
 * trusted: nothing of it reaches a session until a person switches it on and trusts it.
 */
export async function install(harness: Harness, params: PluginScope & { source: string }): Promise<Plugin[]> {
  const source = normalizeSource(params.source)
  if (isAbsolute(source) && !(existsSync(source) && statSync(source).isDirectory())) throw invalid('That folder does not exist.')
  // What was already there is taken over as trusted before anything new arrives, never after.
  await ensureAdopted(harness)
  const previous = await list(harness, params)
  const before = new Set(previous.map((plugin) => plugin.id))
  if (previous.some(plugin => plugin.install?.source === source)) throw invalid('This package source is already configured. Manage it in Plugins.')
  const { settings, packages } = await manager(harness)
  if (isAbsolute(source)) {
    // Pi would save a folder as a path relative to the settings file, and each account reads
    // that file through a link in its own folder, where a relative path points somewhere else.
    const named = settings.getGlobalSettings().packages ?? []
    if (!named.some((entry) => (typeof entry === 'string' ? entry : entry.source) === source)) settings.setPackages([...named, source])
    await settings.flush()
  } else {
    await withoutInstallScripts(() => packages.installAndPersist(source))
  }
  const after = await list(harness, params)
  const added = after.filter((plugin) => plugin.install?.source === source && plugin.path !== null && !before.has(plugin.id))
  if (!added.length) {
    try { await removeConfiguredSource(harness, source) } catch {
      throw invalid('The package could not be discovered or removed. Review its configured source in Plugins.')
    }
    throw invalid('The package added no discoverable plugin. Its configured source was removed.')
  }
  if (added.length) {
    const choices = attachments.load(harness.env.root)
    for (const plugin of added) attachments.set(choices, [plugin.id], {}, false, true)
    attachments.save(harness.env.root, choices)
  }
  changed(harness)
  return added.length ? list(harness, params) : after
}

function installed(plugins: readonly Plugin[], pluginId: string): Plugin & { install: NonNullable<Plugin['install']> } {
  const plugin = plugins.find((candidate) => candidate.id === pluginId)
  if (!plugin) throw notFound('Plugin')
  if (!plugin.install) throw invalid(`${plugin.title} was not installed as a package, so it cannot be removed or updated here.`)
  return plugin as Plugin & { install: NonNullable<Plugin['install']> }
}

/** Remove only the exact configured source. A missing package may no longer have a discovered id. */
export async function removeConfiguredSource(harness: Harness, source: string): Promise<void> {
  const { settings, packages } = await manager(harness)
  const entries = settings.getGlobalSettings().packages ?? []
  const matches = entries.filter(entry => (typeof entry === 'string' ? entry : entry.source) === source)
  if (matches.length > 1) throw invalid('The package source occurs more than once in settings. Resolve the duplicate before removing it.')
  if (!matches.length) return
  await packages.removeAndPersist(source)
}

/** Forgets what the harness holds about a package that is gone: its attachment choices, settings and code trust. */
export function forgetPackage(harness: Harness, plugin: Pick<Plugin, 'id' | 'code'>): void {
  const choices = attachments.load(harness.env.root)
  for (const scope of [choices.global, ...Object.values(choices.agents), ...Object.values(choices.projects)]) {
    scope.on = scope.on.filter((id) => id !== plugin.id && !id.startsWith(`${plugin.id}/`))
    scope.off = scope.off.filter((id) => id !== plugin.id && !id.startsWith(`${plugin.id}/`))
  }
  delete choices.settings[plugin.id]
  attachments.save(harness.env.root, choices)
  if (plugin.code) harness.plugins.trust.revoke(plugin.code.hash)
  changed(harness)
}

/** Registers a folder as a package source without installing anything else. Used to undo a removal. */
export async function registerConfiguredFolder(harness: Harness, source: string): Promise<void> {
  if (!isAbsolute(source)) throw invalid('Give the whole path of the folder.')
  const { settings } = await manager(harness)
  const named = settings.getGlobalSettings().packages ?? []
  if (!named.some((entry) => (typeof entry === 'string' ? entry : entry.source) === source)) settings.setPackages([...named, source])
  await settings.flush()
}

/** Removes an installed package without consulting Hub. Hub calls this while it owns the receipt transaction. */
export async function removeDirect(harness: Harness, params: PluginScope & { pluginId: string }): Promise<Plugin[]> {
  const plugin = installed(await list(harness, params), params.pluginId)
  if (plugin.install.kind === 'folder') {
    const trash = join(harness.env.root, 'trash', 'plugins')
    mkdirSync(trash, { recursive: true })
    renameSync(plugin.install.source, join(trash, `${basename(plugin.install.source)}-${now().replace(/[:.]/g, '-')}`))
  } else {
    await removeConfiguredSource(harness, plugin.install.source)
  }
  forgetPackage(harness, plugin)
  return list(harness, params)
}

async function hubReceiptForPackage(harness: Harness, source: string) {
  const receipts = (await harness.hub.list()).installed.filter((receipt) => receiptPackageSource(harness.env.root, receipt) === source)
  if (receipts.length > 1) throw invalid('More than one Hub receipt owns this package. Review the Hub receipts before changing it.')
  return receipts[0]
}

/** Removes an installed package, delegating Hub-owned packages to their receipt owner. */
export async function remove(harness: Harness, params: PluginScope & { pluginId: string }): Promise<Plugin[]> {
  const plugin = installed(await list(harness, params), params.pluginId)
  const receipt = await hubReceiptForPackage(harness, plugin.install.source)
  if (receipt) {
    await harness.hub.uninstall(receipt.entry.id, receipt.entry.version)
    return list(harness, params)
  }
  return removeDirect(harness, params)
}

/** Fetches newer versions of local packages. Hub-owned packages remain pinned to catalog versions. */
export async function update(harness: Harness, params: PluginScope & { pluginId?: string | null }): Promise<Plugin[]> {
  const plugins = await list(harness, params)
  const plugin = params.pluginId ? installed(plugins, params.pluginId) : null
  if (plugin?.install.kind === 'folder') throw invalid(`${plugin.title} is a folder on this machine. Change its files to update it.`)
  const hubOwned = new Set((await harness.hub.list()).installed.flatMap(receipt => receiptPackageSource(harness.env.root, receipt) ?? []))
  if (plugin && hubOwned.has(plugin.install.source)) throw invalid(`${plugin.title} is managed by Hub. Uninstall its receipt before installing another exact catalog version.`)
  const sources = plugin
    ? [plugin.install.source]
    : [...new Set(plugins.filter((candidate) => candidate.install && candidate.install.kind !== 'folder' && !hubOwned.has(candidate.install.source)).map((candidate) => candidate.install!.source))]
  const { packages } = await manager(harness)
  for (const source of sources) await withoutInstallScripts(() => packages.update(source))
  changed(harness)
  return list(harness, params)
}
