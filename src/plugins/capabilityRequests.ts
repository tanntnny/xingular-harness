// What the Harness knows when an agent asks for a capability that is off, and what it does with
// the answer. The tool (tools/requestCapability.ts) reads and writes nothing else.
import type { CallerContext } from '../core/caller'
import type { Harness } from '../harness'
import { createConnectionRequests } from '../mcp/requests'
import type { CapabilityState } from '../tools/requestCapability'
import type { ConnectionRequestPort } from '../tools/requestConnection'
import * as attachments from './attachments'
import * as pluginApi from './api'
import type { BuiltinPluginRegistry } from './builtinRegistry'
import { availabilityOf } from './optional'
import type { PluginDescriptor } from './types'

/** The Harness side of `request_capability`, as Sessions sees it. */
export interface CapabilityRequests {
  /** The optional plugins this host exposes (an application may remove one, such as the browser). */
  descriptors(): readonly PluginDescriptor[]
  state(id: string, caller: CallerContext): CapabilityState
  enable(id: string): Promise<void>
  decline(id: string): void
  /** `request_connection` for one caller, or null when this host adds no connected apps. */
  connection(caller: CallerContext): ConnectionRequestPort | null
}

/** Whether a plugin counts as on for a caller: what was chosen, else what it ships as. */
function isOn(root: string, descriptor: PluginDescriptor | undefined, caller: CallerContext): boolean {
  return attachments.attached(attachments.load(root), [descriptor?.id ?? ''], caller, descriptor?.switchable?.on ?? true)
}

export function capabilityState(options: { root: string; stateDir: string; registry: Pick<BuiltinPluginRegistry, 'modules'> }, id: string, caller: CallerContext): CapabilityState {
  const module = options.registry.modules.find((candidate) => candidate.descriptor.id === id && candidate.descriptor.optional)
  if (!module) return { kind: 'unknown' }
  const { descriptor } = module
  const choices = attachments.load(options.root)
  const decision = attachments.decidedAt(choices, [id], caller)
  const fallback = descriptor.switchable?.on ?? false
  if (decision ? decision.value : fallback) return { kind: 'on' }
  if (decision && decision.scope !== 'global') return { kind: 'scoped-off', scope: decision.scope }
  // For a plugin that ships off, only a decline writes an explicit global off; switching it off again later leaves no entry.
  if (decision) return { kind: 'declined' }
  const unmet = (descriptor.optional!.requires ?? []).filter((required) => !isOn(options.root, options.registry.modules.find((candidate) => candidate.descriptor.id === required)?.descriptor, caller))
  return { kind: 'ask', unmet, availability: availabilityOf(options.registry.modules, id, { root: options.root, stateDir: options.stateDir }) }
}

/** "Don't ask again": an explicit global off, which differs from the default only because it is written down. */
export function declineCapability(root: string, id: string): void {
  const choices = attachments.load(root)
  attachments.set(choices, [id], {}, false, true)
  attachments.save(root, choices)
}

export function createCapabilityRequests(harness: Harness, registry: Pick<BuiltinPluginRegistry, 'modules'>): CapabilityRequests {
  const exposed = (): Pick<BuiltinPluginRegistry, 'modules'> => ({ modules: registry.modules.filter((module) => harness.descriptors.some((descriptor) => descriptor.id === module.descriptor.id)) })
  return {
    descriptors: () => exposed().modules.map((module) => module.descriptor).filter((descriptor) => descriptor.optional),
    state: (id, caller) => capabilityState({ root: harness.env.root, stateDir: harness.stateDir, registry: exposed() }, id, caller),
    enable: async (id) => { await pluginApi.attach(harness, { id }, true) },
    decline: (id) => declineCapability(harness.env.root, id),
    connection: (caller) => createConnectionRequests({ apps: harness.apps, caller })
  }
}
