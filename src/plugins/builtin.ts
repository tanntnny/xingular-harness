// Built-in feature modules register their contributions here; this registry never loads Pi code.
import { CONNECTION_TOOLS, NATIVE_GROUP } from '../prompt/compile'
import { ASK_USER, askUserTool } from '../tools/askUser'
import { REQUEST_CAPABILITY, requestCapabilityTool } from '../tools/requestCapability'
import { REQUEST_CONNECTION, requestConnectionTool } from '../tools/requestConnection'
import { reaLauncher, reaRuntimeSupported, tldrawLauncher } from '../mcp/builtinConnections'
import { googleWorkspaceAvailability } from '../google/auth'
import { googleServerMethods } from '../google/serverMethods'
import { GOOGLE_WORKSPACE_CONNECTION_ID, GOOGLE_WORKSPACE_PLUGIN_ID } from '../google/types'
import { TODO_WRITE, todoTool } from '../tools/todo'
import { SPAWN_SUBAGENT, WAIT_SUBAGENTS } from '../sessions/subagents'
import { subagentTools } from '../tools/spawnSubagent'
import { MONITOR, MONITOR_STOP, MONITOR_WAIT, monitorTools } from '../tools/monitor'
import { SESSION_NAME } from '../tools/sessionName'
import { CASE_TOOLS, PLUGIN_PROPOSAL_TOOLS, RECALL_TOOLS, SKILL_TOOLS, TRAJECTORY_TOOLS, WIKI_READ_TOOLS, WIKI_WRITE_TOOLS, type HarnessToolDefinition } from '../tools/definitions'
import { caseServerMethods } from '../cases/serverMethods'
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
import { changesServerMethods } from '../changes/methods'
import { NEXT_STEPS, nextStepsTool } from '../tools/nextSteps'
import { hubServerMethods } from '../hub/serverMethods'
import { refinementServerMethods } from '../refine/serverMethods'
import { wikiServerMethods } from '../wiki/serverMethods'
import { historyServerMethods } from '../history/serverMethods'
import { subagentServerMethods } from '../sessions/subagentServerMethods'
import { monitorServerMethods } from '../monitor/serverMethods'
import { sideQuestionServerMethods } from '../sessions/sideQuestionServerMethods'
import { connectedAppServerMethods } from '../mcp/serverMethods'
import { harnessTools } from '../tools/harnessTools'
import { GET_CAPABILITIES } from '../tools/getCapabilities'
import { RENDER_UI, renderUiTool } from '../tools/openui'
import { RENDER_WIDGET, renderWidgetTool } from '../tools/widget'
import { OFFICE_READ, OFFICE_TOOL_NAMES, OFFICE_WRITE_DOCX, OFFICE_WRITE_PPTX, OFFICE_WRITE_XLSX, officeTools } from '../office/tools'
import { artifactServerMethods } from '../artifacts/serverMethods'
import { ARTIFACT_COMMENT, ARTIFACT_CREATE, ARTIFACT_IMPORT_WEB, ARTIFACT_LIST, ARTIFACT_READ, ARTIFACT_TOOL_NAMES, ARTIFACT_UPDATE, artifactTools, DESIGN_IMPORT_HTML, DESIGN_RENDER, DESIGN_RUN } from '../artifacts/tools'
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
const MONITOR_PLUGIN: PluginDescriptor = {
  id: 'monitor', title: 'Monitor', description: 'Run a long-horizon background command (such as multi-hour model training) or persistent daemon/dev server and either stream matching output while the agent works or pause until it ends.',
  required: 'Long-running commands are watched through it, under the same sandbox and approvals as bash.',
  tools: [{ name: MONITOR, description: 'Watch a multi-hour job or persistent background daemon' }, { name: MONITOR_WAIT, description: 'Pause until a monitor ends or matches' }, { name: MONITOR_STOP, description: 'Stop a monitor' }]
}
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
  id: 'capability-requests', title: 'Capability requests', description: 'Lets an attended agent ask you to switch on a capability that is off, or to connect an MCP server the work needs. Nothing changes until you choose Enable or Connect.',
  required: 'An agent must be able to ask you rather than guess or work around a missing tool.',
  tools: [
    { name: REQUEST_CAPABILITY, description: 'Ask the person to switch on a capability' },
    { name: REQUEST_CONNECTION, description: 'Ask the person to connect an MCP server' }
  ]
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
const NEXT_STEPS_PLUGIN: PluginDescriptor = { id: 'next-steps', title: 'Next steps', description: 'Lets the agent offer one or two contextual actions under its reply: send a message, open a file or Changes, or decline the offer.', required: 'Decisions are ordinary messages; Next steps only offer them.', tools: [{ name: NEXT_STEPS, description: 'Offer next steps' }] }
const CHANGES_PLUGIN: PluginDescriptor = { id: 'changes', title: 'Changes', description: 'Read what changed in a git folder: the uncommitted work, one turn, or the branch, with diffs and board frames.', required: 'Every host reviews changes the same way.' }
const WORKTREES_PLUGIN: PluginDescriptor = { id: 'worktrees', title: 'Worktrees', description: 'Create and manage isolated git worktrees, move changes between them, and restore removed worktrees.', required: 'Managed worktrees are available to every local terminal.' }
const HUB_PLUGIN: PluginDescriptor = { id: 'hub', title: 'Hub', description: 'Browse and install reviewed skills, plugins and documents from configured registries.', required: 'Reviewed Harness resources are available to every host.' }
const PLUGIN_AUTHORING: PluginDescriptor = { id: 'plugin-authoring', title: 'Authoring', description: 'Propose a plugin or a skill for a person to review.', required: 'Proposals are reviewed before anything is installed or saved.', tools: tools(PLUGIN_PROPOSAL_TOOLS) }
const BUILTIN_SKILLS_PLUGIN: PluginDescriptor = {
  id: 'builtin-skills', title: 'Built-in skills',
  description: 'The skills every session starts with: authoring a plugin, and building a Web artifact.',
  required: 'Every session starts with these skills.',
  skills: [
    { name: 'plugin-authoring', description: 'Use when designing, building, testing, packaging, or installing a Harness or Pi plugin, extension, skill, or terminal interaction, including from a pasted folder or repository address.', path: defaultSkillPath('plugin-authoring') },
    { name: 'web-artifacts-builder', description: 'Default workflow for creating Web artifacts, including interactive single-file HTML and complex React, Tailwind CSS and shadcn/ui artifacts.', path: defaultSkillPath('web-artifacts-builder') }
  ]
}
const VISUAL_SPEC_PLUGIN: PluginDescriptor = {
  id: 'visual-spec', title: 'Visual Spec', description: 'Plan product behavior with living specs and two Excalidraw boards, reviewed in Changes and approved in the chat as a Spec-Approved commit.',
  required: 'The built-in planning workflow is available on demand.',
  skills: [
    { name: 'plan-spec', description: 'Plan a meaningful behavior change with a spec and two product-wide Excalidraw boards.', path: defaultSkillPath('plan-spec') },
    { name: 'to-ticket', description: 'Turn an approved spec commit into workable local tickets.', path: defaultSkillPath('to-ticket') }
  ]
}
const TUI_INSPECTION_PLUGIN: PluginDescriptor = {
  id: 'tui-inspection', title: 'TUI inspection', description: 'Inspect and audit terminal interfaces with repeatable interactions and visual evidence.',
  switchable: { on: true }, skills: [{ name: 'tui-inspection', description: 'Inspect, audit, and test terminal interfaces.', path: defaultSkillPath('tui-inspection') }]
}
const SESSION_META_PLUGIN: PluginDescriptor = {
  id: 'session-meta',
  title: 'Session meta',
  description: 'Save a conversation as a case with a note, browse the saved cases, and sweep them for repeating failures with a source-fix report and proposal per pattern.',
  switchable: { on: false },
  optional: { useWhen: 'The person asks to save this conversation as a case, or to sweep saved cases for repeating Harness failures.', risk: 'low', enable: { kind: 'attach' } },
  tools: tools(CASE_TOOLS),
  commands: [
    { name: 'save', description: 'Save this conversation as a case with a note: /session-meta:save <note>' },
    { name: 'list', description: 'Browse saved cases: /session-meta:list [query]' },
    { name: 'remove', description: 'Remove a saved case: /session-meta:remove <id>' },
    { name: 'sweep', description: 'Sweep saved cases and propose fixes: /session-meta:sweep [focus]' }
  ],
  skills: [{ name: 'case-sweep', description: 'Sweep saved session cases for repeating failures and propose source fixes.', path: defaultSkillPath('case-sweep') }]
}
const REA_PLUGIN: PluginDescriptor = {
  id: 'rea', title: 'Reverse engineer anything', description: 'Investigate shipped artifacts and runtime evidence with REA.',
  switchable: { on: false },
  optional: { useWhen: 'Reverse engineer or analyse a shipped app, binary, firmware or web bundle from its artifact and runtime evidence.', risk: 'sensitive', enable: { kind: 'attach' } },
  settings: [{ key: 'callTimeoutSeconds', label: 'MCP call timeout (seconds)', description: 'Client deadline for each REA operation; a timeout does not prove the operation stopped.', default: 450, min: 1, max: 1800 }],
  connections: [{ name: 'builtin-rea', description: 'Version-matched local REA MCP server; follows the REA plugin switch.' }],
  skills: [{ name: 'reverse-engineer-anything', description: 'Reverse engineer artifacts and investigate runtime behavior with REA.', path: defaultSkillPath('reverse-engineer-anything') }]
}
const TLDRAW_PLUGIN: PluginDescriptor = {
  id: 'tldraw', title: 'tldraw', description: 'Read saved tldraw drawings using a bundled local MCP server and export them as images.',
  switchable: { on: false },
  optional: { useWhen: 'Read a saved tldraw drawing, export it, or implement a design from one.', risk: 'sensitive', enable: { kind: 'attach' } },
  connections: [{ name: 'builtin-tldraw', description: 'Local tldraw MCP server; follows the tldraw plugin switch.' }],
  skills: [{ name: 'tldraw-skill', description: 'Work with saved tldraw drawings.', path: defaultSkillPath('tldraw-skill') }]
}
export const GOOGLE_WORKSPACE_PLUGIN: PluginDescriptor = {
  id: GOOGLE_WORKSPACE_PLUGIN_ID,
  title: 'Google Workspace',
  description: 'Read, create, and edit Google Docs, Sheets, Slides, and Forms—and search Google Drive—natively through a bundled MCP server. Reads run automatically; every write asks for approval.',
  switchable: { on: false },
  optional: {
    useWhen: 'Read, create, or edit Google Docs, Sheets, Slides, or Forms, or search Google Drive natively via Google APIs.',
    risk: 'sensitive',
    enable: { kind: 'attach' }
  },
  commands: [{ name: 'manage', description: 'Google Workspace: sign in, configure OAuth client, and check status: /google:' }],
  connections: [{ name: GOOGLE_WORKSPACE_CONNECTION_ID, description: 'Bundled Google Workspace MCP server (Drive, Docs, Sheets, Slides, Forms); follows the plugin switch.' }],
  skills: [{ name: 'google-workspace', description: 'Read, create, and edit Google Docs, Sheets, Slides, and Forms natively.', path: defaultSkillPath('google-workspace') }]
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

export const OPENUI_PLUGIN: PluginDescriptor = {
  id: 'openui',
  title: 'Generative UI',
  description: 'Show interactive cards (metrics, charts, tables, tabs, timelines, callouts, forms and action buttons) and custom visuals (diagrams, simulations and small tools written as HTML) inline in the conversation. Cards are saved as Data artifacts and visuals as Web artifacts.',
  switchable: { on: true },
  tools: [{ name: RENDER_UI, description: 'Render interactive UI card' }, { name: RENDER_WIDGET, description: 'Render interactive visual' }]
}

export const ARTIFACTS_PLUGIN: PluginDescriptor = {
  id: 'artifacts',
  title: 'Artifacts',
  description: 'Documents, decks, sheets, designs, data cards, whiteboards and web pages kept in one shared store, which a person and an agent both edit, comment on and export.',
  switchable: { on: true },
  skills: [
    { name: 'slide-authoring', description: 'Create and review structured slide artifacts.', path: defaultSkillPath('slide-authoring') },
    { name: 'excalidraw-authoring', description: 'Draw and edit whiteboards with labelled shapes and bound arrows.', path: defaultSkillPath('excalidraw-authoring') }
  ],
  tools: [
    { name: ARTIFACT_LIST, description: 'List artifacts' },
    { name: ARTIFACT_READ, description: 'Read an artifact' },
    { name: ARTIFACT_CREATE, description: 'Create an artifact' },
    { name: ARTIFACT_UPDATE, description: 'Update an artifact' },
    { name: ARTIFACT_IMPORT_WEB, description: 'Import a generated HTML file as a web artifact' },
    { name: ARTIFACT_COMMENT, description: 'Comment on an artifact' },
    { name: DESIGN_RUN, description: 'Run a Figma Plugin API script on a design' },
    { name: DESIGN_IMPORT_HTML, description: 'Add a screen to a design from HTML' },
    { name: DESIGN_RENDER, description: 'Render a design as a PNG' }
  ]
}

export const OFFICE_SUITE_PLUGIN: PluginDescriptor = {
  id: 'office-suite',
  title: 'Office Suite',
  description: 'Read and generate Word (.docx), Excel (.xlsx), and PowerPoint (.pptx) deliverables saved in the working folder and the shared files vault.',
  switchable: { on: true },
  tools: [
    { name: OFFICE_READ, description: 'Read Office document (.docx, .xlsx, .pptx)' },
    { name: OFFICE_WRITE_DOCX, description: 'Create Word document (.docx)' },
    { name: OFFICE_WRITE_XLSX, description: 'Create Excel workbook (.xlsx)' },
    { name: OFFICE_WRITE_PPTX, description: 'Create PowerPoint presentation (.pptx)' }
  ]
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
  { descriptor: ASK_USER_PLUGIN, toolOrder: 40, tools: context => context.harnessTools && context.allowedTools.includes(ASK_USER) ? [askUserTool(context.run, context.cwd ? { cwd: context.cwd } : {})] : [] },
  {
    descriptor: CAPABILITY_REQUESTS_PLUGIN,
    toolOrder: 45,
    tools: context => {
      const requests = context.capabilityRequests
      if (!context.harnessTools || !requests) return []
      return [
        ...(context.allowedTools.includes(REQUEST_CAPABILITY)
          ? [requestCapabilityTool({ run: context.run, descriptors: requests.descriptors, port: requests })]
          : []),
        ...(requests.connection && context.allowedTools.includes(REQUEST_CONNECTION)
          ? [requestConnectionTool({ run: context.run, port: requests.connection })]
          : [])
      ]
    }
  },
  {
    descriptor: MONITOR_PLUGIN,
    toolOrder: 55,
    tools: context => context.harnessTools && context.monitors && context.monitorHost && context.allowedTools.includes(MONITOR)
      ? monitorTools(context.monitors, context.monitorHost).filter(tool => context.allowedTools.includes(tool.name))
      : [],
    serverMethods: monitorServerMethods
  },
  { descriptor: TODO_PLUGIN, toolOrder: 50, tools: context => context.harnessTools ? [todoTool(context.run)] : [] },
  {
    descriptor: NEXT_STEPS_PLUGIN,
    toolOrder: 50.5,
    tools: context => context.harnessTools && context.allowedTools.includes(NEXT_STEPS)
      ? [nextStepsTool({ runId: context.runId, cwd: context.cwd ?? process.cwd(), emit: (type, payload) => context.run.emit(type, payload) })]
      : []
  },
  {
    descriptor: ARTIFACTS_PLUGIN,
    toolOrder: 49,
    tools: context => context.harnessTools && context.artifacts && context.allowedTools.some((name) => (ARTIFACT_TOOL_NAMES as readonly string[]).includes(name))
      ? artifactTools({ store: context.artifacts, caller: context.caller, run: context.run, runId: context.runId, ...(context.cwd ? { cwd: context.cwd } : {}), planMode: context.planMode === true, ...(context.onFileWritten ? { onFileSaved: (path, created) => context.onFileWritten!(path, !created) } : {}) })
          .filter((tool) => context.allowedTools.includes(tool.name))
      : [],
    commandPrefix: 'artifacts',
    defaultCommand: 'open',
    commands: [
      { name: 'open', rootOnly: true, description: 'Browse, read, edit and export the shared artifacts: /artifacts: [search]' },
      { name: 'new', description: 'Make an artifact: /artifacts:new <doc|slides|sheet|design|data|whiteboard|web> <title>' },
      { name: 'share', description: 'Share an artifact with a phone or iPad on your network: /artifacts:share [search]' }
    ],
    serverMethods: artifactServerMethods
  },
  {
    descriptor: OPENUI_PLUGIN,
    toolOrder: 51,
    tools: context => [
      ...(context.harnessTools && context.allowedTools.includes(RENDER_UI)
        ? [renderUiTool(context.run, context.artifacts
            // A rendered card is a Data artifact in the shared store, not a file.
            ? async (spec) => {
                const record = await context.artifacts!.create({
                  type: 'data',
                  title: spec.title,
                  files: [{ path: 'card.json', text: `${JSON.stringify(spec, null, 2)}\n` }],
                  author: { kind: 'agent', runId: context.runId, name: context.caller.agentName ?? null },
                  origin: { sessionId: context.caller.sessionId ?? null, runId: context.runId, agentId: context.caller.agentId ?? null, projectId: context.caller.projectId ?? null }
                })
                return record
              }
            : undefined)]
        : []),
      ...(context.harnessTools && context.allowedTools.includes(RENDER_WIDGET)
        ? [renderWidgetTool(context.run, context.artifacts
          // A visual is a Web artifact in the shared store, so it can be opened, edited and exported.
          ? (spec, document) => context.artifacts!.create({
              type: 'web',
              title: spec.title,
              files: [{ path: 'index.html', text: document }],
              author: { kind: 'agent', runId: context.runId, name: context.caller.agentName ?? null },
              origin: { sessionId: context.caller.sessionId ?? null, runId: context.runId, agentId: context.caller.agentId ?? null, projectId: context.caller.projectId ?? null }
            })
          : undefined)]
        : [])
    ]
  },
  {
    descriptor: OFFICE_SUITE_PLUGIN,
    toolOrder: 52,
    tools: context => context.harnessTools && context.allowedTools.some((name) => (OFFICE_TOOL_NAMES as readonly string[]).includes(name))
      ? officeTools({
          dataRoot: context.env.root,
          caller: context.caller,
          run: context.run,
          runId: context.runId
        }).filter((tool) => context.allowedTools.includes(tool.name))
      : []
  },
  {
    descriptor: CONNECTED_APPS_PLUGIN,
    toolOrder: 0,
    tools: context => context.connectionTools?.() ?? [],
    serverMethods: connectedAppServerMethods
  },
  { descriptor: HUB_PLUGIN, serverMethods: hubServerMethods },
  { descriptor: PLUGIN_AUTHORING, ...toolContribution(PLUGIN_PROPOSAL_TOOLS, 31) },
  { descriptor: BUILTIN_SKILLS_PLUGIN },
  { descriptor: VISUAL_SPEC_PLUGIN },
  { descriptor: TUI_INSPECTION_PLUGIN },
  {
    descriptor: SESSION_META_PLUGIN,
    commandPrefix: 'session-meta',
    defaultCommand: 'list',
    commands: [
      { name: 'save', description: 'Save this conversation as a case with a note: /session-meta:save <note>' },
      { name: 'list', description: 'Browse saved cases: /session-meta:list [query]' },
      { name: 'remove', description: 'Remove a saved case: /session-meta:remove <id>' },
      { name: 'sweep', description: 'Sweep saved cases and propose fixes: /session-meta:sweep [focus]' }
    ],
    ...toolContribution(CASE_TOOLS, 15),
    serverMethods: caseServerMethods
  },
  {
    descriptor: REA_PLUGIN,
    availability: () => !reaRuntimeSupported()
      ? { state: 'unavailable', reason: `It needs Node 22.23.4 or later, 24.22.1 or later, or 26.12.1 or later; this is ${process.versions.node}.` }
      : reaLauncher() ? { state: 'ready' } : { state: 'unavailable', reason: 'The bundled REA package is not installed.', action: 'Reinstall the Harness with its optional dependencies.' }
  },
  {
    descriptor: TLDRAW_PLUGIN,
    availability: () => tldrawLauncher() ? { state: 'ready' } : { state: 'unavailable', reason: 'The bundled tldraw MCP package is not installed.', action: 'Reinstall the Harness with its optional dependencies.' }
  },
  {
    descriptor: GOOGLE_WORKSPACE_PLUGIN,
    commandPrefix: 'google',
    defaultCommand: 'manage',
    commands: [{ name: 'manage', rootOnly: true, description: 'Google Workspace: sign in, configure OAuth client, and check status: /google:' }],
    serverMethods: googleServerMethods,
    availability: ({ stateDir }) => googleWorkspaceAvailability(stateDir)
  },
  { descriptor: VARIANT_MANAGEMENT_PLUGIN, commandPrefix: 'variant', defaultCommand: 'manage', commands: [
    { name: 'manage', rootOnly: true, description: 'Open the full-screen Variant manager: /variant:' },
    { name: 'refine', description: 'Refine this variant from the last request: /variant:refine [guidance]' }
  ], serverMethods: refinementServerMethods },
  { descriptor: SIDE_QUESTIONS_PLUGIN, serverMethods: sideQuestionServerMethods },
  {
    descriptor: WEB_PLUGIN,
    createWorldPart: ({ options, setting, headlessEngine }) => webPart({ secrets: options.secrets, request: options.request, keyless: () => setting(WEB_PLUGIN.id, KEYLESS_SEARCH) === 1, headless: headlessEngine }),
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
      { name: 'open', rootOnly: true, description: 'Annotate your running app live with the floating toolbar, in this conversation: /annotate: [what to change]' }
    ],
    createWorldPart: ({ options }) => annotationsPart({ stateDir: options.stateDir, ...(options.annotations ? { live: options.annotations.live, bridge: options.annotations.bridge } : {}) }),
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
  { descriptor: CHANGES_PLUGIN, serverMethods: changesServerMethods },
  ...FIRST_PARTY_PLUGINS.map(descriptor => ({ descriptor }))
])

export const HARNESS_PLUGINS: readonly PluginDescriptor[] = BUILTIN_PLUGIN_REGISTRY.descriptors()
registerBuiltinSkills(HARNESS_PLUGINS)
