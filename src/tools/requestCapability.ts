// Asking the person to switch on a capability that ships dormant. The model asks; a person
// answers a question card; only then does the Harness switch the plugin on (INV-CAP-3: switching
// on grants no tool approval or code trust). A question is used because it carries choices and no
// remembered or Full Permission answer can settle it.
import { optionalDescriptors, optionalManifest } from '../plugins/optional'
import type { Availability, PluginDescriptor } from '../plugins/types'
import type { ActiveRun } from '../sessions/registry'
import type { ConnectionRequestPort } from './requestConnection'
import type { ToolSpec } from './types'

export const REQUEST_CAPABILITY = 'request_capability'

const REASON_MAX = 240
export const ENABLE = 'Enable'
export const NOT_NOW = 'Not now'
export const DONT_ASK_AGAIN = 'Don\'t ask again'

/** What the Harness knows about one optional plugin for the caller of this run. */
export type CapabilityState =
  | { kind: 'unknown' }
  | { kind: 'on' }
  | { kind: 'scoped-off'; scope: 'agent' | 'project' }
  | { kind: 'declined' }
  | { kind: 'ask'; unmet: string[]; availability: Availability }

/** Everything the tool needs from the Harness; the tool itself reads and writes nothing else. */
export interface CapabilityRequestPort {
  /** The optional plugins this host exposes; the description lists these and no others. */
  descriptors: readonly PluginDescriptor[]
  state(id: string): CapabilityState
  enable(id: string): Promise<void>
  decline(id: string): void
  /** Asks for one visible follow-up when this reply ends. False when none can be sent. */
  continueAfterReply(title: string): boolean
  /** The connected-apps side, for `request_connection`; absent when this host adds no connections. */
  connection?: ConnectionRequestPort
}

/** The model's own words, shown to the person as the agent's: one line, bounded, no control characters. */
export function cleanReason(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : ''
  return text.length > REASON_MAX ? `${text.slice(0, REASON_MAX - 1)}…` : text
}

export function requestCapabilityTool(options: {
  run: Pick<ActiveRun, 'requestAnswer'>
  descriptors: readonly PluginDescriptor[]
  port: CapabilityRequestPort
}): ToolSpec {
  const { run, port } = options
  const known = new Map(optionalDescriptors(options.descriptors).map((descriptor) => [descriptor.id, descriptor]))
  const titleOf = (id: string): string => known.get(id)?.title ?? id
  /** What a person answered in this reply, so the same question is never asked twice. */
  const asked = new Map<string, string>()

  return {
    name: REQUEST_CAPABILITY,
    label: 'Request a capability',
    description:
      'Ask the person to switch on a capability that is off, when the work needs one of those below and the tools you have cannot do it; never ask in prose. ' +
      'The person answers a card. A capability they enable loads from the next message, and the harness continues for you. ' +
      'Respect Not now and Don\'t ask again, and carry on without it. Give a short reason in the person\'s terms.\n' +
      `Capabilities that can be requested:\n${optionalManifest(options.descriptors)}`,
    parameters: (Type) =>
      Type.Object({
        id: Type.String({ description: 'The id of the capability, as listed in the description.' }),
        reason: Type.String({ description: 'One sentence for the person: what you need it for. At most 240 characters.' })
      }),
    execute: async (input) => {
      const id = typeof input.id === 'string' ? input.id.trim() : ''
      const descriptor = known.get(id)
      if (!descriptor?.optional) return `There is no capability "${id}" to request. Valid ids: ${[...known.keys()].join(', ') || 'none'}.`
      const title = descriptor.title
      const previous = asked.get(id)
      if (previous) return `You already asked about ${title} in this reply and the person chose "${previous}". Do not ask again; carry on without it.`

      const state = port.state(id)
      if (state.kind === 'unknown') return `There is no capability "${id}" to request.`
      if (state.kind === 'on') return `${title} is already switched on. It loads from the next message, so carry on without it in this reply.`
      if (state.kind === 'scoped-off') return `${title} is switched off for this ${state.scope} by the person. Do not ask to turn it on; carry on without it.`
      if (state.kind === 'declined') return `The person asked not to be asked about ${title} again. Do not request it; carry on without it.`
      if (state.unmet.length) return `${title} needs ${state.unmet.map(titleOf).join(', ')} first. Request ${state.unmet.length > 1 ? 'those' : 'that'} first, one at a time.`
      const enable = descriptor.optional.enable
      if (enable.kind === 'setup') return `${title} cannot be switched on from here. The person sets it up themselves: ${enable.page}. Tell them, then carry on without it.`
      if (state.availability.state === 'unavailable') return `${title} cannot work on this machine: ${state.availability.reason ?? 'it is unavailable'}. Do not request it; carry on without it.`

      const note = state.availability.state === 'needs-setup'
        ? ` It needs setup first: ${state.availability.reason ?? 'setup is not finished'}${state.availability.action ? ` (${state.availability.action})` : ''}.`
        : ''
      const reason = cleanReason(input.reason)
      const risk = descriptor.optional.risk === 'sensitive' ? ' It can act on your computer or accounts, and each sensitive action still asks you.' : ''
      const answer = await run.requestAnswer({
        kind: 'capability',
        summary: `Enable ${title}`,
        question: `The agent asks to switch on ${title}. ${descriptor.description}${risk}${note}${reason ? ` The agent says: "${reason}"` : ''}`,
        options: [
          { label: ENABLE, description: 'Turn it on everywhere. Switch it off any time in /plugins.', recommended: true },
          { label: NOT_NOW, description: 'Leave it off. The agent may ask again later.' },
          { label: DONT_ASK_AGAIN, description: 'Leave it off and never ask about it again.' }
        ],
        multiSelect: false,
        allowText: false
      })
      const choice = answer.selected[0] ?? NOT_NOW
      asked.set(id, choice)
      if (choice === ENABLE) {
        try {
          await port.enable(id)
        } catch (error) {
          return `Could not switch on ${title}: ${error instanceof Error ? error.message : String(error)}. Carry on without it.`
        }
        const continues = port.continueAfterReply(title)
        return continues
          ? `${title} is switched on. It is not part of this reply: finish what you can without it, say plainly that you will carry on once it loads, and stop. The harness sends a short follow-up so you continue with it.`
          : `${title} is switched on. It is not part of this reply. Say plainly that the person should send a message to continue, then stop.`
      }
      if (choice === DONT_ASK_AGAIN) {
        port.decline(id)
        return `The person chose not to be asked about ${title} again. Do not request it; carry on without it.`
      }
      return `The person chose not now for ${title}. Do not ask again in this reply; carry on without it, or say what you cannot do.`
    }
  }
}
