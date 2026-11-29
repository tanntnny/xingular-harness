import { invalid } from '../../core/errors'
import type { RemoteInterfaceChoice } from '../../remote/addresses'
import { optional, text, type Params } from '../../server/params'
import type { Handler } from '../../server/rpc'
import type { ArtifactSharing } from './service'

function choice(params: Params): RemoteInterfaceChoice {
  const value = optional(params, 'interface') ?? 'auto'
  if (value !== 'auto' && value !== 'lan' && value !== 'tailscale') throw invalid('interface is auto, lan or tailscale.')
  return value
}

/** Share links are person actions only: no model tool reaches these. */
export function artifactShareMethods(sharing: () => ArtifactSharing): Record<string, Handler> {
  return {
    'artifacts.share.create': (params: Params) => sharing().create(text(params, 'id'), choice(params)),
    'artifacts.share.networks': () => ({ networks: sharing().networks() }),
    'artifacts.share.list': (params: Params) => sharing().list(optional(params, 'id')),
    'artifacts.share.stop': (params: Params) => sharing().stop(text(params, 'shareId'))
  }
}
