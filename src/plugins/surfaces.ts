// How a plugin that works better in a host is described to a person, in the terminal and in a
// host alike (PROP-0039, INV-PAR-3).
import type { Plugin, PluginSurfaces } from './types'

/** A short badge for a list row: `better in the app`, or nothing. */
export function surfaceBadge(surfaces: PluginSurfaces | null | undefined): string {
  if (!surfaces) return ''
  return surfaces.terminal === 'unavailable' ? 'app only' : 'better in the app'
}

/** The plugin's description, followed by what the host adds and what the terminal does instead. */
export function describePlugin(plugin: Pick<Plugin, 'description' | 'surfaces'> & { optional?: Plugin['optional'] }): string {
  const description = plugin.description || 'No description.'
  const hosted = plugin.surfaces ? `${description} ${plugin.surfaces.note}` : description
  const availability = plugin.optional?.availability
  if (!availability || availability.state === 'ready') return hosted
  const problem = availability.state === 'unavailable' ? 'Unavailable here' : 'Needs setup'
  return `${hosted} ${problem}${availability.reason ? `: ${availability.reason}` : '.'}${availability.action ? ` ${availability.action}` : ''}`
}

/** A short badge for a plugin that ships dormant: what blocks it, else that it acts on the person's machine; or nothing. */
export function optionalBadge(optional: Plugin['optional'] | undefined): string {
  if (!optional) return ''
  if (optional.availability.state === 'unavailable') return 'unavailable'
  if (optional.availability.state === 'needs-setup') return 'needs setup'
  return optional.risk === 'sensitive' ? 'sensitive' : ''
}
