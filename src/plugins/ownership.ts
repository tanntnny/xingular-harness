// Who a plugin belongs to, as one of the three owners a person sees. It is derived from where the
// plugin came from, so both surfaces group and label plugins the same way without storing a second
// taxonomy or adding a switch scope.
import type { PluginOwnership, PluginSource } from './types'

const BY_SOURCE: Record<PluginSource, PluginOwnership> = {
  builtin: 'builtin',
  application: 'builtin',
  pi: 'builtin',
  package: 'third-party',
  project: 'third-party',
  yours: 'yours',
  shared: 'yours',
  home: 'yours'
}

export const ownershipOf = (source: PluginSource): PluginOwnership => BY_SOURCE[source]
