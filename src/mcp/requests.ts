// The connected-apps side of `request_connection`: whether a proposal can be added at all, and
// adding it for the caller's scope once the person has chosen Connect. Secrets are never part of a
// proposal: a requested server that needs one is saved without it, and the person fills it in.
import type { CallerContext } from '../core/caller'
import { findBinary } from '../core/path'
import type { ConnectionRequestPort, ConnectionProposal, ConnectionScope } from '../tools/requestConnection'
import { webUrl } from './connections'
import type { ConnectedApps } from './service'
import type { ConnectionInput } from './types'

/** The narrowest scope that still lets the conversation that asked for it use the connection. */
export function connectionScopeFor(caller: CallerContext): ConnectionScope {
  if (caller.projectId) return 'project'
  if (caller.agentId) return 'agent'
  return 'global'
}

/** The connection record a proposal asks for, switched on only where the caller works. */
export function connectionInputFor(proposal: ConnectionProposal, caller: CallerContext): ConnectionInput {
  const scope = connectionScopeFor(caller)
  const local = proposal.kind === 'local'
  return {
    id: '',
    name: proposal.name,
    kind: proposal.kind,
    command: local ? proposal.command : '',
    args: local ? proposal.args : [],
    cwd: null,
    enabled: true,
    global: scope === 'global',
    agentIds: scope === 'agent' && caller.agentId ? [caller.agentId] : [],
    projectIds: scope === 'project' && caller.projectId ? [caller.projectId] : [],
    excludedAgentIds: [],
    excludedProjectIds: [],
    readTools: [],
    callTimeoutSeconds: 60,
    expectedVaultId: null,
    url: local ? null : proposal.url,
    auth: local ? 'none' : proposal.auth,
    oauthClient: null,
    oauthScopes: [],
    catalogId: null
  }
}

export function createConnectionRequests(options: { apps: ConnectedApps; caller: CallerContext }): ConnectionRequestPort {
  const { apps, caller } = options
  return {
    scope: connectionScopeFor(caller),

    problem: (proposal) => {
      const existing = apps.connections.list().find((item) => item.name.trim().toLowerCase() === proposal.name.toLowerCase())
      if (existing) {
        return `A connection named "${existing.name}" already exists${existing.enabled ? '' : ' and is switched off'}. Use mcp_list_tools to see what it offers; ask the person to switch it on in Settings → Connections instead of adding a second one.`
      }
      if (proposal.kind === 'remote') {
        if (!webUrl(proposal.url)) return 'Server URL must be an https:// address. Plain http is only accepted for this machine.'
        return null
      }
      if (!findBinary(proposal.command)) return `The executable "${proposal.command}" is not on this computer's PATH. Install it first, or point command at its full path, then ask again.`
      return null
    },

    connect: async (proposal) => {
      const saved = await apps.save(connectionInputFor(proposal, caller))
      // One real connection decides what to report: a server that cannot start is saved but useless.
      const tested = await apps.test(saved.id)
      return { tools: tested.tools.length, error: tested.error }
    }
  }
}
