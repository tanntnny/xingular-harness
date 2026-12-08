// Connecting an MCP server the run cannot reach yet. The model names a server and gives either a
// command or an address; the person sees exactly what would run or be contacted and answers a card.
// Nothing is saved until they choose Connect, and no value of theirs ever passes through the model.
import type { ActiveRun } from '../sessions/registry'
import { cleanReason, NOT_NOW } from './requestCapability'
import type { ToolSpec } from './types'

export const REQUEST_CONNECTION = 'request_connection'
export const CONNECT = 'Connect'

const NAME_MAX = 60
const COMMAND_MAX = 400
const ARG_MAX = 400
const ARGS_MAX = 32
const KEYS_MAX = 10
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const HEADER_KEY = /^[A-Za-z0-9_-]{1,64}$/
/** A field that would carry a person's secret straight into the model's arguments. */
const SECRET_FIELDS = ['env', 'headers', 'envValues', 'headerValues', 'values']

/** Where an approved connection is switched on, as the person reads it. */
export type ConnectionScope = 'agent' | 'project' | 'global'

/** What the model asks for: a server and how to reach it, never a credential. */
export interface ConnectionProposal {
  name: string
  kind: 'local' | 'remote'
  /** The executable, for a local server; empty for a remote one. */
  command: string
  args: string[]
  /** The address, for a remote server; null for a local one. */
  url: string | null
  auth: 'none' | 'oauth' | 'headers'
  /** Names of environment values the person must enter. */
  envKeys: string[]
  /** Names of headers the person must enter, with `auth` headers. */
  headerKeys: string[]
}

/** Everything the tool needs from the Harness; the tool itself reads and writes nothing else. */
export interface ConnectionRequestPort {
  /** Where an approved connection is switched on. */
  scope: ConnectionScope
  /** Why this proposal cannot be connected, or null when it can. */
  problem(proposal: ConnectionProposal): string | null
  /** Adds the connection and connects once to it. */
  connect(proposal: ConnectionProposal): Promise<{ tools: number; error: string | null }>
  /** Asks for one visible follow-up when this reply ends. False when none can be sent. */
  continueAfterReply?(title: string): boolean
}

/** One line for a card: the command as a person would type it, or the address they would reach. */
export function describeEndpoint(proposal: ConnectionProposal): string {
  if (proposal.kind === 'local') {
    return [proposal.command, ...proposal.args].map((part) => (/[\s"']/.test(part) ? JSON.stringify(part) : part)).join(' ')
  }
  const signIn = proposal.auth === 'oauth' ? ', where you sign in in your browser' : proposal.auth === 'headers' ? ', with headers you fill in' : ''
  return `${proposal.url}${signIn}`
}

/** The card's question: what would run, whose it is, where it is switched on, and why it was asked for. */
export function questionFor(proposal: ConnectionProposal, scope: ConnectionScope, reason: string): string {
  const where = proposal.kind === 'local'
    ? `It runs on this computer: "${describeEndpoint(proposal)}".`
    : `Its address is ${describeEndpoint(proposal)}.`
  const secrets = proposal.envKeys.length
    ? `You enter ${proposal.envKeys.join(', ')} yourself in Settings → Connections; the agent never sees a value.`
    : proposal.headerKeys.length
      ? `You enter ${proposal.headerKeys.join(', ')} yourself in Settings → Connections; the agent never sees a value.`
      : ''
  const switched = scope === 'global'
    ? 'It is switched on everywhere.'
    : scope === 'project'
      ? 'It is switched on for this project.'
      : 'It is switched on for this agent only.'
  return [
    `The agent asks to connect ${proposal.name}, an MCP server.`,
    where,
    'It is software the agent chose: it runs with your account, its tools load from your next message, and each call still asks you unless you allow it.',
    secrets,
    `${switched} You can change or remove it in Settings → Connections.`,
    reason ? `The agent says: "${reason}"` : ''
  ].filter(Boolean).join(' ')
}

/** Remote servers use TLS; plain http is only for a server on this machine (as `webUrl` decides). */
export function addressAccepted(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  } catch {
    return false
  }
}

const text = (value: unknown): string => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : ''

function keyNames(value: unknown, pattern: RegExp, what: string): string[] | string {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return `${what} names must be a list of strings.`
  const names = [...new Set(value as string[])]
  if (names.length > KEYS_MAX) return `At most ${KEYS_MAX} ${what} names.`
  const bad = names.find((name) => !pattern.test(name))
  return bad === undefined ? names : `"${bad}" is not a valid ${what} name.`
}

/** The model's input as a proposal, or why it cannot be shown to a person. */
export function proposalFrom(input: Record<string, unknown>): { proposal: ConnectionProposal } | { problem: string } {
  const secret = SECRET_FIELDS.find((field) => input[field] !== undefined)
  if (secret) return { problem: `Never pass a credential: ${secret} is not accepted. Name the variables in envKeys or headerKeys, and the person enters their values themselves.` }
  const name = text(input.name)
  if (!name || name.length > NAME_MAX) return { problem: `A server needs a name of at most ${NAME_MAX} characters.` }
  const kind = text(input.kind)
  if (kind !== 'local' && kind !== 'remote') return { problem: 'Set kind to "local" (a command on this computer) or "remote" (an address).' }
  if (input.args !== undefined && (!Array.isArray(input.args) || (input.args as unknown[]).some((item) => typeof item !== 'string'))) {
    return { problem: 'args must be a list of strings, one per argument, with no shell quoting.' }
  }
  const args = ((input.args as string[] | undefined) ?? []).map((item) => item.replace(/\0/g, ''))
  if (args.length > ARGS_MAX) return { problem: `At most ${ARGS_MAX} arguments.` }
  if (args.some((item) => item.length > ARG_MAX)) return { problem: `An argument is longer than ${ARG_MAX} characters.` }
  const envKeys = keyNames(input.envKeys, ENV_KEY, 'environment variable')
  if (typeof envKeys === 'string') return { problem: envKeys }
  const headerNames = keyNames(input.headerKeys, HEADER_KEY, 'header')
  if (typeof headerNames === 'string') return { problem: headerNames }

  if (kind === 'local') {
    const command = text(input.command)
    if (!command) return { problem: 'A local server needs the executable to run in command.' }
    if (command.length > COMMAND_MAX) return { problem: `command is longer than ${COMMAND_MAX} characters.` }
    if (/\s/.test(command)) return { problem: 'Put the executable alone in command and its arguments in args; it is run without a shell.' }
    if (headerNames.length) return { problem: 'A local server takes envKeys, not header keys.' }
    return { proposal: { name, kind, command, args, url: null, auth: 'none', envKeys, headerKeys: [] } }
  }
  const url = text(input.url)
  if (!/^https?:\/\/[^\s]+$/i.test(url)) return { problem: 'A remote server needs its MCP endpoint in url, starting with https://.' }
  if (!addressAccepted(url)) return { problem: 'A remote server must use an https:// address; plain http is only for a server on this machine.' }
  const auth = text(input.auth) || 'none'
  if (!['none', 'oauth', 'headers'].includes(auth)) return { problem: 'auth must be "none", "oauth" or "headers".' }
  if (auth !== 'headers' && headerNames.length) return { problem: 'Only auth "headers" takes header keys; use envKeys, or set auth to "headers".' }
  return { proposal: { name, kind, command: '', args, url, auth: auth as ConnectionProposal['auth'], envKeys, headerKeys: headerNames } }
}

export function requestConnectionTool(options: { run: Pick<ActiveRun, 'requestAnswer'>; port: ConnectionRequestPort }): ToolSpec {
  const { run, port } = options
  /** What a person answered in this reply, so the same server is never asked about twice. */
  const asked = new Map<string, string>()

  return {
    name: REQUEST_CONNECTION,
    label: 'Connect an MCP server',
    description:
      'Ask the person to connect an MCP server this run cannot reach: when the work needs an outside service and mcp_list_tools does not offer it. ' +
      'Give a name and either a command with its arguments (local) or an https endpoint (remote). Never pass a credential, a token or an environment value: ' +
      'name the variables in envKeys or headerKeys and the person fills them in. The person sees exactly what would run or be contacted and answers a card; ' +
      'nothing is added unless they choose Connect, and its tools load from the next message. Do not ask in prose, and do not ask when a connection of that name already exists.',
    parameters: (Type) =>
      Type.Object({
        name: Type.String({ description: 'The server as a person would read it, such as "Roblox Studio".' }),
        kind: Type.String({ description: '"local" for a command on this computer, "remote" for an address.' }),
        command: Type.Optional(Type.String({ description: 'local only: the executable, without arguments or shell syntax.' })),
        args: Type.Optional(Type.Array(Type.String(), { description: 'local only: its arguments, one entry each.' })),
        url: Type.Optional(Type.String({ description: 'remote only: the https:// MCP endpoint.' })),
        auth: Type.Optional(Type.String({ description: 'remote only: "none", "oauth" or "headers".' })),
        envKeys: Type.Optional(Type.Array(Type.String(), { description: 'Names of environment values the person must enter. Never their values.' })),
        headerKeys: Type.Optional(Type.Array(Type.String(), { description: 'With auth "headers": header names the person must fill. Never their values.' })),
        reason: Type.String({ description: 'One sentence for the person: what you need it for. At most 240 characters.' })
      }),
    execute: async (input) => {
      const parsed = proposalFrom(input)
      if ('problem' in parsed) return parsed.problem
      const proposal = parsed.proposal
      const key = proposal.name.toLowerCase()
      const previous = asked.get(key)
      if (previous) return `You already asked about ${proposal.name} in this reply and the person chose "${previous}". Do not ask again; carry on without it.`
      const problem = port.problem(proposal)
      if (problem) return problem

      const answer = await run.requestAnswer({
        kind: 'capability',
        summary: `Connect ${proposal.name}`.slice(0, 100),
        question: questionFor(proposal, port.scope, cleanReason(input.reason)),
        options: [
          { label: CONNECT, description: 'Add it, switch it on, and load its tools.', recommended: true },
          { label: NOT_NOW, description: 'Leave it out. The agent may ask again later.' }
        ],
        multiSelect: false,
        allowText: false
      })
      const choice = answer.selected[0] ?? NOT_NOW
      asked.set(key, choice)
      if (choice !== CONNECT) return `The person chose not now for ${proposal.name}. Do not ask again in this reply; carry on without it, or say what you cannot do.`

      let result: { tools: number; error: string | null }
      try {
        result = await port.connect(proposal)
      } catch (error) {
        return `Could not add ${proposal.name}: ${error instanceof Error ? error.message : String(error)}. Carry on without it.`
      }
      if (result.error) return `Added ${proposal.name}, but it did not connect: ${result.error}. It stays in Settings → Connections, where the person can fix or remove it. Carry on without it.`
      const count = result.tools === 1 ? '1 tool' : `${result.tools} tools`
      const continues = options.port.continueAfterReply?.(proposal.name) ?? false
      return continues
        ? `${proposal.name} is connected and offers ${count}. It is not part of this reply: carry on with what you can, say plainly that it loads from the next message, and stop. The harness sends a short follow-up so you continue with it.`
        : `${proposal.name} is connected and offers ${count}. It is not part of this reply. Say plainly that the person should send a message to continue, then stop.`
    }
  }
}
