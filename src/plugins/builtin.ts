// Built-in feature modules register their contributions here; this registry never loads Pi code.
import { CONNECTION_TOOLS, NATIVE_GROUP } from '../prompt/compile'
import { ASK_USER, askUserTool } from '../tools/askUser'
import { REQUEST_CAPABILITY, requestCapabilityTool } from '../tools/requestCapability'
import { reaLauncher, reaRuntimeSupported } from '../mcp/builtinConnections'
import { TODO_WRITE, todoTool } from '../tools/todo'
import { SPAWN_SUBAGENT, WAIT_SUBAGENTS } from '../sessions/subagents'
import { subagentTools } from '../tools/spawnSubagent'
import { SESSION_NAME } from '../tools/sessionName'
import { PLUGIN_PROPOSAL_TOOLS, RECALL_TOOLS, SKILL_TOOLS, TRAJECTORY_TOOLS, WIKI_READ_TOOLS, WIKI_WRITE_TOOLS, type HarnessToolDefinition } from '../tools/definitions'
import { FIRST_PARTY_PLUGINS } from './firstParty'
import { WEB_PLUGIN } from '../web/tools'
import { KEYLESS_SEARCH, webPart } from '../web/part'
import { BROWSER_PLUGIN, browserPluginPart } from '../browser/index'
import { ANNOTATIONS_PLUGIN } from '../annotations/part'
import { annotationsPart } from '../annotations/part'
import { DESKTOP_PLUGIN, desktopAvailability, desktopPart } from '../desktop/part'
import { desktopServerMethods } from '../desktop/serverMethods'
import { webServerMethods } from '../web/serverMethods'
import { browserServerMethods } from '../browser/serverMethods'
import { annotationServerMethods } from '../annotations/serverMethods'
import { doctorServerMethods } from '../doctor/serverMethods'
import { worktreeServerMethods } from '../worktrees/serverMethods'
import { hubServerMethods } from '../hub/serverMethods'
import { refinementServerMethods } from '../refine/serverMethods'
import { wikiServerMethods } from '../wiki/serverMethods'
import { historyServerMethods } from '../history/serverMethods'
import { subagentServerMethods } from '../sessions/subagentServerMethods'
import { sideQuestionServerMethods } from '../sessions/sideQuestionServerMethods'
import { connectedAppServerMethods } from '../mcp/serverMethods'
import { harnessTools } from '../tools/harnessTools'
import { GET_CAPABILITIES } from '../tools/getCapabilities'
import { USAGE_SETTINGS } from '../usage/settings'
import { usageServerMethods } from '../usage/serverMethods'
import type { PluginDescriptor } from './types'
import { createBuiltinPluginRegistry } from './builtinRegistry'
import { defaultSkillPath, registerBuiltinSkills } from '../tools/defaultSkills'

const tools = (definitions: readonly HarnessToolDefinition[]): PluginDescriptor['tools'] => definitions.map((tool) => ({ name: tool.name, description: tool.label }))
const toolContribution = (definitions: readonly HarnessToolDefinition[], toolOrder: number) => ({
  toolOrder,
  tools: (context: import('./builtinRegistry').BuiltinToolContext) => context.harnessTools
    ? harnessTools(context.env, context.caller, { variantDir: context.variantDir, builtinContributions: context.builtinContributions, skillPaths: context.skillPaths, definitions })
    : []
})

/** Pi itself. Its command's built-in extensions are added to it as they are found. */
export const PI_PLUGIN: PluginDescriptor = {
  id: 'pi',
  title: 'Pi',
  description: 'The engine every session runs on: its base prompt, its file and shell tools, and the extensions built into its command.',
  required: 'Pi runs every session.',
  tools: [...NATIVE_GROUP.map((name) => ({ name })), { name: SESSION_NAME }],
  toolGroups: ['Native']
}

/** The variant: the eight components that shape what an agent is told and can do. */
export const VARIANT_PLUGIN: PluginDescriptor = {
  id: 'variant',
  title: 'Variant',
  description: 'The agent\'s own variant: system prompt, guardrails, memory and tool guidance in every prompt; skills, scripts and subagents on demand; plugins in the tool loop. Versioned, and refined from evidence.',
  required: 'Every agent runs on a variant.',
  sections: [
    { id: 'harness-identity', name: 'Harness identity', description: 'Fixed foundation identity; not part of the variant.' },
    { id: 'system', name: 'System prompt', description: 'c1: role and procedure.' },
    { id: 'guardrails', name: 'Guardrails', description: 'c2: standing rules.' },
    { id: 'memory', name: 'Memory', description: 'c3: durable facts about this kind of work.' },
    { id: 'subagents', name: 'Subagents', description: 'c5: the list of this variant\'s subagents.' },
    { id: 'scripts', name: 'Scripts', description: 'c7: where this variant\'s scripts are.' },
    { id: 'required-skills', name: 'Required skills', description: 'Skills the person named as required for one request.' },
    { id: 'reporting', name: 'Reporting', description: 'Fixed foundation text, not part of the variant: how the final reply is shaped.' }
  ],
  tools: tools(SKILL_TOOLS)
}

const SUBAGENTS_PLUGIN: PluginDescriptor = { id: 'subagents', title: 'Subagents', description: 'Isolated child runs of the same caller, bounded by parent capabilities and nesting depth.', required: 'Availability is selected by the session host; child runs retain the parent permission boundary.', tools: [{ name: SPAWN_SUBAGENT, description: 'Start a subagent' }, { name: WAIT_SUBAGENTS, description: 'Wait for subagents' }] }
const WIKI_PLUGIN: PluginDescriptor = {
    id: 'wiki',
    title: 'Wiki',
    description: 'Notes about projects, linked to each other, that agents search and read.',
    required: 'Project notes are reached through it.',
    tools: tools([...WIKI_READ_TOOLS, ...WIKI_WRITE_TOOLS]),
    sections: [
      { id: 'wiki', name: 'Wiki', description: 'The current project\'s notes.' },
      { id: 'references', name: 'Selected references', description: 'Notes pinned to one request.' }
    ],
    toolGroups: ['Wiki']
  }
const HISTORY_PLUGIN: PluginDescriptor = { id: 'history', title: 'History', description: 'Search earlier conversations and inspect recorded run trajectories.', required: 'Earlier runs are how an agent picks up where work stopped.', tools: tools([...RECALL_TOOLS, ...TRAJECTORY_TOOLS]), toolGroups: ['History'] }
const ASK_USER_PLUGIN: PluginDescriptor = { id: 'ask-user', title: 'Ask the user', description: 'Lets the agent stop and ask a question with choices.', required: 'An agent must be able to stop and ask you.', tools: [{ name: ASK_USER }] }
const CAPABILITY_REQUESTS_PLUGIN: PluginDescriptor = {
  id: 'capability-requests', title: 'Capability requests', description: 'Lets an attended agent ask you to switch on a capability that is off. Nothing changes until you choose Enable.',
  required: 'An agent must be able to ask you rather than guess or work around a missing tool.',
  tools: [{ name: REQUEST_CAPABILITY, description: 'Ask the person to switch on a capability' }]
}
const TODO_PLUGIN: PluginDescriptor = { id: 'todo', title: 'Todo', description: 'Lets the agent keep a todo list of the steps of its work, recorded with the run so progress can be shown and picked up again.', required: 'Progress of longer work is kept through it.', tools: [{ name: TODO_WRITE, description: 'Write the todo list' }] }
const CONNECTED_APPS_PLUGIN: PluginDescriptor = {
    id: 'connected-apps',
    title: 'Connected apps',
    description: 'Outside services reached over MCP, behind two tools that list and call what is connected.',
    required: 'Connected apps are reached only through it. Each app is switched on its own.',
    manage: 'connections',
    tools: CONNECTION_TOOLS.map((name) => ({ name })),
    toolGroups: ['Connections']
  }
const DOCTOR_PLUGIN: PluginDescriptor = { id: 'doctor', title: 'Doctor', description: 'Local readiness checks and explicitly confirmed live probes for accounts, models and tools.', required: 'Every local terminal has readiness diagnostics.' }
const WORKTREES_PLUGIN: PluginDescriptor = { id: 'worktrees', title: 'Worktrees', description: 'Create and manage isolated git worktrees, move changes between them, and restore removed worktrees.', required: 'Managed worktrees are available to every local terminal.' }
const HUB_PLUGIN: PluginDescriptor = { id: 'hub', title: 'Hub', description: 'Browse and install reviewed skills, plugins and documents from configured registries.', required: 'Reviewed Harness resources are available to every host.' }
const PLUGIN_AUTHORING: PluginDescriptor = { id: 'plugin-authoring', title: 'Plugin authoring', description: 'Propose plugins for a person to review.', required: 'Plugin proposals are reviewed before installation.', tools: tools(PLUGIN_PROPOSAL_TOOLS) }
const TUI_INSPECTION_PLUGIN: PluginDescriptor = {
  id: 'tui-inspection', title: 'TUI inspection', description: 'Inspect and audit terminal interfaces with repeatable interactions and visual evidence.',
  switchable: { on: true }, skills: [{ name: 'tui-inspection', description: 'Inspect, audit, and test terminal interfaces.', path: defaultSkillPath('tui-inspection') }]
}
const REA_PLUGIN: PluginDescriptor = {
  id: 'rea', title: 'Reverse engineer anything', description: 'Investigate shipped artifacts and runtime evidence with REA.',
  switchable: { on: false },
  optional: { useWhen: 'Reverse engineer or analyse a shipped app, binary, firmware or web bundle from its artifact and runtime evidence.', risk: 'sensitive', enable: { kind: 'attach' } },
  settings: [{ key: 'callTimeoutSeconds', label: 'MCP call timeout (seconds)', description: 'Client deadline for each REA operation; a timeout does not prove the operation stopped.', default: 450, min: 1, max: 1800 }],
  connections: [{ name: 'builtin-rea', description: 'Version-matched local REA MCP server; follows the REA plugin switch.' }],
  skills: [{ name: 'reverse-engineer-anything', description: 'Reverse engineer artifacts and investigate runtime behavior with REA.', path: defaultSkillPath('reverse-engineer-anything') }]
}
const VARIANT_MANAGEMENT_PLUGIN: PluginDescriptor = {
  id: 'variant-management', title: 'Variant management', description: 'Inspect the eight variant components, compare saved versions, and refine this agent from evidence.',
  switchable: { on: true },
  commands: [
    { name: 'manage', description: 'Open the full-screen Variant manager: /variant:' },
    { name: 'refine', description: 'Refine this variant from the last request: /variant:refine [guidance]' }
  ]
}
const CAPABILITIES_PLUGIN: PluginDescriptor = { id: 'capabilities', title: 'Capability discovery', description: 'Inspect the callable tools of the current run, including their input schemas. Discovery never grants access.', required: 'Every interactive session can inspect its own registered capabilities.', tools: [{ name: GET_CAPABILITIES, description: 'Inspect current capabilities' }] }
const USAGE_PLUGIN: PluginDescriptor = {
  id: 'usage',
  title: 'Usage',
  description: 'Token, cost and latency totals from recorded runs, and the plan windows, balances or rate limits each provider reports.',
  settings: [...USAGE_SETTINGS]
}

const SIDE_QUESTIONS_PLUGIN: PluginDescriptor = {
  id: 'side-questions',
  title: 'Side questions',
  description: 'Separate, tool-free answers that use a redacted projection of the main conversation.',
  required: 'Every host can ask a side question without steering its main run.',
  sections: [{ id: 'side-question', name: 'Side-question role', description: 'Fixed instructions for an independent, tool-free side run.' }]
}

export const BUILTIN_PLUGIN_REGISTRY = createBuiltinPluginRegistry([
  {
    descriptor: PI_PLUGIN,
    toolOrder: 60,
    tools: context => context.harnessTools ? [context.sessionName] : []
  },
  {
    descriptor: SUBAGENTS_PLUGIN,
    toolOrder: 70,
    tools: context => context.allowedTools.includes(SPAWN_SUBAGENT)
      ? subagentTools(context.subagents, context.runId).filter(tool => context.allowedTools.includes(tool.name))
      : [],
    serverMethods: subagentServerMethods
  },
  { descriptor: VARIANT_PLUGIN, ...toolContribution(SKILL_TOOLS, 30) },
  { descriptor: WIKI_PLUGIN, ...toolContribution([...WIKI_READ_TOOLS, ...WIKI_WRITE_TOOLS], 20), serverMethods: wikiServerMethods },
  {
    descriptor: HISTORY_PLUGIN,
    ...toolContribution([...RECALL_TOOLS, ...TRAJECTORY_TOOLS], 10),
    serverMethods: historyServerMethods
  },
  { descriptor: ASK_USER_PLUGIN, toolOrder: 40, tools: context => context.harnessTools && context.allowedTools.includes(ASK_USER) ? [askUserTool(context.run)] : [] },
  {
    descriptor: CAPABILITY_REQUESTS_PLUGIN,
    toolOrder: 45,
    tools: context => context.harnessTools && context.capabilityRequests && context.allowedTools.includes(REQUEST_CAPABILITY)
      ? [requestCapabilityTool({ run: context.run, descriptors: context.capabilityRequests.descriptors, port: context.capabilityRequests })]
      : []
  },
  { descriptor: TODO_PLUGIN, toolOrder: 50, tools: context => context.harnessTools ? [todoTool(context.run)] : [] },
  {
    descriptor: CONNECTED_APPS_PLUGIN,
    toolOrder: 0,
    tools: context => context.connectionTools?.() ?? [],
    serverMethods: connectedAppServerMethods
  },
  { descriptor: HUB_PLUGIN, serverMethods: hubServerMethods },
  { descriptor: PLUGIN_AUTHORING, ...toolContribution(PLUGIN_PROPOSAL_TOOLS, 31) },
  { descriptor: TUI_INSPECTION_PLUGIN },
  {
    descriptor: REA_PLUGIN,
    availability: () => !reaRuntimeSupported()
      ? { state: 'unavailable', reason: `It needs Node 22.23.4 or later, 24.22.1 or later, or 26.12.1 or later; this is ${process.versions.node}.` }
      : reaLauncher() ? { state: 'ready' } : { state: 'unavailable', reason: 'The bundled REA package is not installed.', action: 'Reinstall the Harness with its optional dependencies.' }
  },
  { descriptor: VARIANT_MANAGEMENT_PLUGIN, commandPrefix: 'variant', defaultCommand: 'manage', commands: [
    { name: 'manage', rootOnly: true, description: 'Open the full-screen Variant manager: /variant:' },
    { name: 'refine', description: 'Refine this variant from the last request: /variant:refine [guidance]' }
  ], serverMethods: refinementServerMethods },
  { descriptor: SIDE_QUESTIONS_PLUGIN, serverMethods: sideQuestionServerMethods },
  {
    descriptor: WEB_PLUGIN,
    createWorldPart: ({ options, setting }) => webPart({ secrets: options.secrets, request: options.request, keyless: () => setting(WEB_PLUGIN.id, KEYLESS_SEARCH) === 1 }),
    serverMethods: webServerMethods
  },
  {
    descriptor: BROWSER_PLUGIN,
    createWorldPart: ({ browserEngine }) => browserEngine ? browserPluginPart(browserEngine) : null,
    serverMethods: browserServerMethods
  },
  {
    descriptor: ANNOTATIONS_PLUGIN,
    commandPrefix: 'annotate',
    defaultCommand: 'open',
    commands: [
      { name: 'open', rootOnly: true, description: 'Annotate a page or app and send it to the agent: /annotate: [url | --app <port> | --bridge]' },
      { name: 'notes', description: 'Every saved web annotation, searchable' },
      { name: 'submit', description: 'Send this session\'s unsent annotations with your request: /annotate:submit <request>' },
      { name: 'clear', description: 'Resolve this session\'s unsent annotations and stop sharing them' }
    ],
    createWorldPart: ({ options }) => annotationsPart({ root: options.root }),
    serverMethods: annotationServerMethods
  },
  {
    descriptor: DESKTOP_PLUGIN,
    commandPrefix: 'desktop',
    defaultCommand: 'manage',
    commands: [{ name: 'manage', rootOnly: true, description: 'Desktop control: its readiness and the apps it may use: /desktop:' }],
    createWorldPart: ({ options }) => desktopPart({ root: options.root, stateDir: options.stateDir }),
    serverMethods: desktopServerMethods,
    availability: ({ stateDir }) => desktopAvailability(stateDir)
  },
  { descriptor: CAPABILITIES_PLUGIN },
  {
    descriptor: USAGE_PLUGIN,
    commandPrefix: 'usage',
    defaultCommand: 'analysis',
    commands: [
      { name: 'analysis', description: 'Token, cost and latency totals: /usage:analysis [today | 7d | 30d | all]' },
      { name: 'limit', description: 'Provider plan windows, balances and rate limits: /usage:limit' },
      { name: 'accounts', description: 'Provider limits across all accounts: /usage:accounts' }
    ],
    serverMethods: usageServerMethods
  },
  { descriptor: DOCTOR_PLUGIN, serverMethods: doctorServerMethods },
  { descriptor: WORKTREES_PLUGIN, serverMethods: worktreeServerMethods },
  ...FIRST_PARTY_PLUGINS.map(descriptor => ({ descriptor }))
])

export const HARNESS_PLUGINS: readonly PluginDescriptor[] = BUILTIN_PLUGIN_REGISTRY.descriptors()
registerBuiltinSkills(HARNESS_PLUGINS)
