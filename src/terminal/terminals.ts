import { runDetails } from '../context/runDetails'
import { caseMethods } from '../cases/serverMethods'
import { filesMethods } from '../files/methods'
// A host owns the PTY and process supervision; Harness owns the terminal application inside it.
// This service prepares the isolated account, compiled context, trusted resource selection and
// socket bridge. The default launch runs our frontend with Pi's persistent SDK runtime.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Type } from 'typebox'

import type { Monitors } from '../monitor/monitors'
import type { ArtifactStore } from '../artifacts/store'
import { ARTIFACT_TOOL_NAMES, artifactTools } from '../artifacts/tools'
import { artifactMethods } from '../artifacts/serverMethods'
import { artifactShareMethods } from '../artifacts/share/methods'
import type { ArtifactSharing } from '../artifacts/share/service'
import type { CapabilitySet } from '../capabilities/types'
import { freezeRun } from '../capabilities/runSnapshot'
import { WorkSliceSettingsStore } from '../sessions/workSliceSettings'
import { endSession, pauseSession } from '../sessions/sessionControl'
import { sessionStatuses } from '../sessions/sessionStatus'
import { pinsAmong, setPin, terminalPinCatalog } from '../sessions/pins'
import type { Subagents } from '../sessions/subagentService'
import type { SideQuestions, SideQuestionContext } from '../sessions/sideQuestions'
import { SPAWN_SUBAGENT, WAIT_SUBAGENTS, type SubagentOptions } from '../sessions/subagents'
import { subagentTools } from '../tools/spawnSubagent'
import type { Effort } from '../sessions/runner'
import type { Accounts } from '../accounts/accounts'
import type { Approvals } from '../sessions/approvals'
import { configDir, launchEnv } from '../accounts/env'
import { readAudit, type Account } from '../accounts/store'
import type { Bus } from '../core/bus'
import { log } from '../core/bus'
import type { HarnessEnv } from '../core/env'
import { HarnessError, invalid } from '../core/errors'
import { newId, now } from '../core/fs'
import { formatBashCommandForApproval } from '../core/workspaceBashTool'
import { resolveWorkspaceRoot } from '../core/workspace'
import { prependSearchPath, searchPath } from '../core/path'
import type { BrokerSession, ConnectedApps } from '../mcp/service'
import type { CallerContext } from '../core/caller'
import { LiveTerminal, registeredCommands } from './liveTerminal'
import { followUpContext } from '../sessions/live'
import { loadResources } from '../sessions/runner'
import { loadPi } from '../pi/runtime'

/** A client terminal's decision and stop calls, and the live-session routes that answer them. */
const LIVE_DECISION_CALLS: Record<string, string> = {
  'terminal.pending': 'terminal.live.pending',
  'terminal.pending.wait': 'terminal.live.pending.wait',
  'terminal.approve': 'terminal.live.approve',
  'terminal.answer': 'terminal.live.answer',
  'terminal.answers': 'terminal.live.answers',
  'terminal.interrupt': 'terminal.live.interrupt'
}
import { dispatch } from '../tools/dispatch'
import { defaultSkillPaths } from '../tools/defaultSkills'
import { materialise, resolve as resolveVariant, type Materialised, type VariantChoice } from '../variant/materialise'
import * as componentLibrary from '../variant/components'
import * as variantStore from '../variant/store'
import type { VariantTrust } from '../variant/trust'
import type { AttachParams, PluginScope } from '../plugins/api'
import type { Proposal } from '../plugins/proposals'
import type { Loading, Plugins } from '../plugins/plugins'
import type { Plugin } from '../plugins/types'
import type { Hub } from '../hub/hub'
import { attribution, rowText } from '../context/attribution'
import { compile, copyToRun, record, render, saveForSession, type Launch } from '../prompt/compile'
import type { RunRecord } from '../sessions/contracts'
import { isActiveStatus } from '../sessions/contracts'
import type { ToolPolicy } from '../sessions/policy'
import type { ActiveRun, RunRegistry } from '../sessions/registry'
import { findRun, listRuns, loadRun, readEvents, recordedSubagents, saveRun, updateRun } from '../sessions/runStore'
import { combineWorkspaceScope, inspectRunWorkspaceWrite } from '../sessions/workspaceBoundary'
import type { ToolSpec } from '../tools/types'
import { TODO_WRITE } from '../tools/todo'
import { NEXT_STEPS } from '../tools/nextSteps'
import { currentNextSteps } from '../sessions/nextSteps'
import { GOAL_TOOLS } from '../sessions/goal'
import { DEFAULT_TOOL_NAMES } from '../tools/definitions'
import { harnessTools } from '../tools/harnessTools'
import { HARNESS_PLUGINS } from '../plugins/builtin'
import * as attachments from '../plugins/attachments'
import { FIRST_PARTY_PLUGINS } from '../plugins/firstParty'
import { createProfile, listProfiles, profileDirs, profileSection, removeProfile, resolveProfile, type ProfileScope } from '../agents/profiles'
import type { TerminalSubagentProfile } from './subagentMonitor'
import type { MonitorEntry } from './controller'
import { SESSION_NAME } from '../tools/sessionName'
import { contributionId } from '../plugins/identity'
import type { World } from '../world/world'
import { neverAllowed } from '../desktop/apps'
import { approveApp, isBundleId, revokeApp, setAlwaysAllow } from '../desktop/config'
import { desktopStatus } from '../desktop/part'
import { PACKAGE_VERSION } from '../core/version'
import { checkForUpdate, findPackageRoot } from '../update/check'
import type { Worktrees } from '../worktrees/service'
import { setupScript } from '../worktrees/setup'
import type { AnnotationCapture } from '../annotations/capture'
import type { LiveAnnotate } from '../annotations/live/service'
import type { Usage } from '../usage/service'
import type { UsageLimits } from '../usage/limits/service'
import { APPS_COMMAND, WIKI_COMMAND } from './cli'
import { SOCKET_ENV, TOKEN_ENV } from './client'
import { TerminalController, type PolicyReply } from './controller'
import { terminalCommandFiles } from './launch'
import { SessionSocket, socketPath } from './socket'
import { harnessLogInfo, readHarnessLogChunk } from './logs'
import { listTerminalTrajectoryRuns, readTerminalTrajectory, latestTerminalTodo } from './trajectory'
import { BrowserControl } from './browserControl'
import type { RemoteControl, RemoteSessionPort } from '../remote/service'
import type { RemoteSessions } from '../remote/sessionRemotes'
import type { RemoteInterfaceChoice } from '../remote/addresses'
import { recordTurnEnd } from '../changes/turn'
import { changesDiff, changesStatus, parseScope } from '../changes/service'
import { planTitle } from '../sessions/planOutcome'
import { designFileTarget } from '../artifacts/design/fileTarget'
import { recordPlanOutcome } from '../sessions/planOutcome'
import { forbiddenPlanningRoots, planningFileOf } from '../sessions/planningFolder'
import { snapshotWorkingTree } from '../worktrees/snapshot'
import { refineCall, variantCall, type VariantControlContext } from './variantControl'
import type { Refinements } from '../refine/service'
import { DEFAULT_TUI_PRESET, isPresetId, parseSelectablePresetId, PRESET_IDS, PRESETS, type PresetId } from '../presets/presets'
import { officeTools } from '../office/tools'
import type { InspectInput, PresetInspection } from '../presets/inspect'
import { presetTools, usesOfficeTools, usesWidgets } from '../presets/tools'
import { renderUiTool } from '../tools/openui'
import { renderWidgetTool } from '../tools/widget'
import { seedVariant } from '../variant/seed'
import { foundationId, normalizeSpaceId, SPACE_IDS } from '../spaces/foundation'
import { choicesOf, type AgentChoices } from '../spaces/choices'

/** Identity of the exact resource decision that this terminal was prepared with. */
function resourceIdentity(loading: Loading | null): string {
  if (!loading) return 'null'
  return JSON.stringify({
    extensions: loading.extensionPaths, builtins: loading.builtins, skills: loading.skillPaths,
    prompts: loading.promptPaths, resourceOwners: loading.found.filter(item => (item.kind === 'prompt' || item.kind === 'extension') && item.packageRoot), themes: loading.themePaths, profiles: loading.profilePaths, detached: loading.detached,
    project: loading.projectCode, packages: loading.packageCode
  })
}

/** The files a terminal session needs on disk, outside this process. */
export interface TerminalAssets {
  /** The Node binary that runs the commands. */
  node: string
  /** The built `xagent` command (`dist/cli.js`). */
  cli: string
  /** The built Pi extension (`dist/terminal-pi.js`). */
  piExtension: string
  /** The built OpenTUI frontend (`dist/terminal-opentui.js`). */
  openTui: string
}

/** Where the package's own build puts them. An application that bundles the harness passes its own. */
export function defaultAssets(): TerminalAssets {
  const here = dirname(fileURLToPath(import.meta.url))
  const dist = [here, join(here, '..', '..'), join(here, '..', '..', 'dist'), join(here, '..', 'dist')].find((folder) => existsSync(join(folder, 'terminal-pi.js'))) ?? here
  return {
    node: process.execPath,
    cli: join(dist, 'cli.js'),
    piExtension: join(dist, 'terminal-pi.js'),
    openTui: join(dist, 'terminal-opentui.js')
  }
}

export interface TerminalPrepareInput {
  subagents?: SubagentOptions | null
  sessionId: string
  /** The account the session is pinned to. Omitted only for a session that has none yet; it then takes the default and keeps it. */
  accountId?: string | null
  projectId?: string | null
  cwd: string
  /** The session's own folder. Its compiled instructions and native history are kept under it. */
  sessionFolder: string
  nativeSessionId?: string | null
  model?: string | null
  readOnly?: boolean
  /** What the application adds to the instructions, and which of its tools it describes. */
  launch?: Launch
  /** The variant the session runs; its version is pinned for the session. */
  variant?: VariantChoice | null
  /** Give the session the connected-apps broker. Defaults to yes. */
  connections?: boolean
  /** Fields copied onto each run this session records. */
  run?: Partial<Pick<RunRecord, 'mode' | 'preset' | 'worktreeId'>>
  /** Reattach to this session id's detached client terminal, whose reply kept running (ADR-0083). */
  attach?: boolean
}

/** A client terminal whose window closed while its reply was running (ADR-0083, phase 3). */
export interface DetachedTerminal {
  sessionId: string
  cwd: string
  sessionFolder: string
  accountId: string
  activeRunId: string | null
  sessionFile: string | null
  detachedAt: string
}

/** What a session asked to restart as: another account, another preset, or another folder (a worktree or the main checkout). */
export interface TerminalRelaunch {
  accountId: string
  nativeSessionId: string | null
  /** Restart in this folder, as a new conversation there. */
  cwd?: string
  /** The managed worktree the new folder belongs to; null for the main checkout. */
  worktreeId?: string | null
  /** Resume the conversation on this version of the session's variant scope (PROP-0052). */
  variantVersion?: string
  /** Restart on this domain preset (`chat`, `office`, `code`). */
  preset?: PresetId
}

export interface TerminalLaunch {
  program: string
  args: string[]
  /** Variables to set; `null` removes an inherited one. */
  env: Record<string, string | null>
  accountId: string
  nativeSessionId: string | null
}

interface Live {
  input: TerminalPrepareInput
  account: Account
  controller: TerminalController
  token: string
  broker: BrokerSession | null
  caller: CallerContext
  variant: Materialised | null
}

/** A presence cue older than this says nothing about now. */
const PRESENCE_CUE_TTL_MS = 10_000

export interface TerminalsOptions {
  doctor?: import('../doctor/service').Doctor
  /** What the agent does in a browser or on the desktop, for the window's presence line, and its switches. */
  presence?: import('../presence/presence').Presence
  monitors?: Monitors
  /** The shared artifact store behind the `artifact_*` tools. */
  artifacts?: ArtifactStore
  /** Share links for artifacts on the network. */
  artifactSharing?: ArtifactSharing
  /** Which plugin code in variants a person trusted. */
  trust?: VariantTrust | null
  subagents?: Subagents
  /** Shared tool-free side-question runs. */
  sideQuestions?: SideQuestions
  resolveCapabilities?: (caller: CallerContext, tools: readonly string[], cwd: string, choices?: AgentChoices | null) => Promise<CapabilitySet>
  env: HarnessEnv
  stateDir: string
  workSliceSettings?: WorkSliceSettingsStore
  accounts: Accounts
  runs: RunRegistry
  approvals: Approvals
  apps: ConnectedApps
  policy: ToolPolicy
  bus: Bus
  /** Chooses what a terminal loads. Without it Pi discovers extensions and skills on its own. */
  plugins?: Plugins
  /** Lists plugins and applies a person's choices, for the session's `/plugins` command. */
  pluginControl?: PluginControl
  /** What a preset tells the model, as `presets.inspect` returns it. */
  presetInspect?: (params: InspectInput) => Promise<PresetInspection>
  hub?: Hub
  assets?: TerminalAssets
  /** Web, browser and computer tools, offered when their plugins are on. */
  world?: World
  /** Managed worktrees: a session naming one works in it and holds it while it lives. */
  worktrees?: Worktrees
  /** The visible browser a person annotates pages in. */
  noteCapture?: AnnotationCapture
  /** Annotate live: ended with the session that owns it. */
  liveAnnotate?: LiveAnnotate
  /** Usage analytics over the derived ledger (`/usage:analysis`). */
  usage?: Usage
  /** Provider plan windows, balances and rate limits (`/usage:limit`). */
  usageLimits?: UsageLimits
  /** The harness's remote-control pairings: a terminal's `/remote-control` is one of them (page 15). */
  remotes: RemoteSessions
  sessionSharing?: import('../server/sessionSharing').SessionSharing
  /** Refinements, for `/refine` (PROP-0052). */
  refine?: Refinements
  /** The harness's sessions: a terminal frontend that is a client of the harness runs its turns here (ADR-0083). */
  sessionService?: import('../sessions/sessions').Sessions
}

/** What `/plugins` in a terminal can do. Each takes the session's folder, account and project. */
export interface PluginControl {
  list(scope: PluginScope): Promise<Plugin[]>
  attach(params: AttachParams, on: boolean): Promise<Plugin[]>
  trust(scope: PluginScope & { hash: string }): Promise<Plugin[]>
  untrust(scope: PluginScope & { hash: string }): Promise<Plugin[]>
  /** Saves numbers a person set on a plugin; each is checked against the plugin's settings. */
  configure(params: PluginScope & { pluginId: string; settings: Record<string, unknown> }): Promise<Plugin[]>
  install?(params: PluginScope & { source: string }): Promise<Plugin[]>
  remove?(params: PluginScope & { pluginId: string }): Promise<Plugin[]>
  /** Forgets the switches saved for one of a person's own skills, after it was removed. */
  forgetSkill?(name: string): Promise<void> | void
  proposals?: {
    list(): Proposal[] | Promise<Proposal[]>
    preview(id: string): Proposal | Promise<Proposal>
    accept(id: string, hash: string): Proposal | Promise<Proposal>
    reject(id: string, hash: string): Proposal | Promise<Proposal>
  }
}

const READ_ONLY_TOOLS = new Set(['read', 'grep', 'find', 'ls'])

/** The history folder a session-list call names, checked once for the calls that need it. */
function sessionDirParam(params: Record<string, unknown>): string {
  if (typeof params.sessionDir !== 'string' || !params.sessionDir) throw invalid('A session directory is required.')
  return params.sessionDir
}

export class Terminals {
  private readonly sessions = new Map<string, Live>()
  private readonly diagnosticOwners = new Map<string, string>()
  /** The variant each live session runs, for loading its skills. */
  private readonly variantDirs = new Map<string, string>()
  private readonly builtinContributions = new Map<string, string[]>()
  /** The skills each live session's plugins loaded, so `skill_load` finds what the prompt lists. */
  private readonly discoveredSkills = new Map<string, string[]>()
  /** The subagent profile files each live session's packages bring, chosen when it started. */
  private readonly packageProfiles = new Map<string, string[]>()
  /** The world tools each session was given, so a call can only reach one of them. */
  private readonly worldNames = new Map<string, Set<string>>()
  private readonly worldReadOnly = new Set<string>()
  private readonly socket: SessionSocket
  private readonly assets: TerminalAssets
  private readonly workSliceSettings: WorkSliceSettingsStore
  /** A session's `/accounts` or `/worktree` switch, taken once its Pi process has ended. */
  private readonly relaunches = new Map<string, TerminalRelaunch>()
  /** Refinements each session started with `/refine`. */
  private readonly refinements = new Map<string, string[]>()
  /** The managed worktree each live session holds. */
  private readonly worktreeLeases = new Map<string, string>()
  /** Terminals whose frontend is a client of the harness (ADR-0083). */
  private readonly clients = new Map<string, LiveTerminal>()
  /** Client terminals whose window closed while a reply ran; they end when it settles. */
  private readonly detachedClients = new Map<string, { client: LiveTerminal; info: DetachedTerminal; stop: () => void }>()

  /** Each child's profile name and colour, looked up once per child run. */
  private readonly childProfiles = new Map<string, TerminalSubagentProfile | null>()

  private subagentProfile(record: RunRecord): TerminalSubagentProfile | null {
    if (!record.profile) return null
    if (!this.childProfiles.has(record.id)) {
      if (this.childProfiles.size > 500) this.childProfiles.clear()
      let color = 'blue'
      try { color = resolveProfile(this.options.env.root, record.workingDirectory, record.profile)?.color ?? color } catch {}
      this.childProfiles.set(record.id, { name: record.profile, color })
    }
    return this.childProfiles.get(record.id) ?? null
  }

  /** Account, model and effort for a monitor row, from the run record. */
  private monitorRuntime(live: Live, record: RunRecord): MonitorEntry['runtime'] {
    let accountLabel: string | null = record.accountId === live.account.id ? live.account.label : null
    if (accountLabel === null && record.accountId) {
      try { accountLabel = this.options.accounts.find(record.accountId).label } catch {}
    }
    return { accountLabel, model: record.model ?? null, effort: (record.effort as Effort | null | undefined) ?? null }
  }

  /**
   * Shows the reopened conversation's latest parent run again: the last owner on its native branch
   * that ran in this folder, with every descendant flat, as each ended.
   */
  private hydrateMonitor(live: Live, owners: readonly string[]): void {
    const { root } = this.options.env
    const native = this.nativeOf(live)
    if (!native) return
    for (const id of [...owners].reverse()) {
      const record = findRun(root, id)
      if (!record || record.relation || record.nativeSessionId !== native || record.workingDirectory !== live.input.cwd) continue
      const children: RunRecord[] = []
      const seen = new Set([record.id])
      const visit = (parentId: string): void => {
        for (const childId of recordedSubagents(root, parentId)) {
          if (seen.has(childId)) continue
          seen.add(childId)
          const child = findRun(root, childId)
          if (child?.relation !== 'subagent') continue
          children.push(child)
          visit(child.id)
        }
      }
      visit(record.id)
      const entry = (run: RunRecord, profile: TerminalSubagentProfile | null = null): MonitorEntry => ({ record: run, events: readEvents(root, run.id), profile, runtime: this.monitorRuntime(live, run) })
      live.controller.restoreMonitor(entry(record), children.map(child => entry(child, this.subagentProfile(child))))
      return
    }
  }

  /** The latest presence cue of each terminal session, kept only while it is fresh. */
  private readonly cues = new Map<string, { cue: Record<string, unknown>; at: number }>()

  private latestCue(sessionId: string): Record<string, unknown> | null {
    const entry = this.cues.get(sessionId)
    if (!entry) return null
    if (Date.now() - entry.at > PRESENCE_CUE_TTL_MS) {
      this.cues.delete(sessionId)
      return null
    }
    return entry.cue
  }

  constructor(private readonly options: TerminalsOptions) {
    options.bus.on((notice) => {
      if (notice.type !== 'presence.cue' || typeof notice.sessionId !== 'string' || !this.sessions.has(notice.sessionId)) return
      this.cues.set(notice.sessionId, { cue: { ...notice }, at: Date.now() })
    })
    this.assets = options.assets ?? defaultAssets()
    this.workSliceSettings = options.workSliceSettings ?? new WorkSliceSettingsStore(options.stateDir)
    options.runs.listen(event => {
      const session = this.sessions.get(event.sessionId)
      session?.controller.observe(event)
      const record = findRun(options.env.root, event.runId)
      if (record && !record.relation && session) {
        // A reply the harness runs for a client terminal starts the roster; a native terminal's turn does it itself.
        if (this.clients.get(event.sessionId)?.activeRun === event.runId) session.controller.trackLiveRun(event.runId)
        session.controller.observeMain(record, event, this.monitorRuntime(session, record))
        return
      }
      if (record?.relation !== 'subagent') return
      let parentId = record.parentRunId
      const seen = new Set<string>()
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId)
        const parent = findRun(options.env.root, parentId)
        if (!parent) break
        const owner = this.sessions.get(parent.sessionId)
        if (owner?.controller.tracksRun(parent.id)) {
          owner.controller.observe(event, true)
          const settings = options.subagents?.runtimeSettings(record.id)
          owner.controller.observeSubagent(parent.id, record, event, this.subagentProfile(record), {
            accountLabel: owner.account.label,
            model: settings?.model ?? record.model ?? null,
            effort: settings?.effort ?? (record.effort as Effort | null | undefined) ?? null
          })
          break
        }
        parentId = parent.parentRunId
      }
    })
    this.socket = new SessionSocket(socketPath(options.stateDir), {
      memory: (caller, call, params) => dispatch(options.env, caller, call, params, { variantDir: (caller.sessionId && this.variantDirs.get(caller.sessionId)) || null, builtinContributions: caller.sessionId ? this.builtinContributions.get(caller.sessionId) : [], skillPaths: caller.sessionId ? this.discoveredSkills.get(caller.sessionId) : [] }),
      apps: (session, call, params) => this.appsCall(session, call, params),
      plugins: (grant, call, params, control) => this.pluginsCall(grant.sessionId, call, params, control),
      accounts: (grant, call, params, control) => this.accountsCall(grant.sessionId, call, params, control)
    })
  }

  /** The commands a terminal session finds on PATH. Rewritten only when they change. */
  private ensureCommands(): string {
    const bin = join(this.options.stateDir, 'run', 'bin')
    mkdirSync(bin, { recursive: true })
    for (const name of ['agentx-wiki', 'agentx-mcp', 'agentx-wiki.cmd', 'agentx-mcp.cmd']) {
      const path = join(bin, name)
      try {
        if (lstatSync(path).isFile()) unlinkSync(path)
      } catch {
        // These names belonged to the previous generated wrappers.
      }
    }
    for (const [name, mode] of [[WIKI_COMMAND, 'wiki'], [APPS_COMMAND, 'mcp']] as const) {
      for (const file of terminalCommandFiles(process.platform, this.assets.node, this.assets.cli, name, mode)) {
        const path = join(bin, file.name)
        let current: string | null = null
        try {
          current = readFileSync(path, 'utf8')
        } catch {
          current = null
        }
        if (current !== file.content) {
          writeFileSync(path, file.content)
          chmodSync(path, 0o755)
        }
      }
    }
    return bin
  }

  /**
   * The harness's own History, Wiki and skill tools, then the broker's, then the world tools whose
   * plugins are on for this session: the same tools a structured session has (INV-PAR-1).
   */
  private async tools(session: BrokerSession, listing: boolean): Promise<ToolSpec[]> {
    const brokered = this.options.apps.brokerTools(session)
    const live = this.sessions.get(session.sessionId)
    if (!live) return brokered
    const own = await this.ownTools(live, listing)
    const { world } = this.options
    if (!world) return [...own, ...brokered]
    const context = { run: live.controller.activeRun, caller: live.caller, attended: true, subagent: false, sessionKey: session.sessionId, cwd: live.input.cwd }
    if (!listing) return [...own, ...brokered, ...world.tools(context, (_plugin, tool) => this.worldNames.get(session.sessionId)?.has(tool) ?? false)]
    const on = await this.worldOn(live)
    const tools = world.tools(context, (plugin, tool) => on(plugin, tool))
    this.worldNames.set(session.sessionId, new Set(tools.map((tool) => tool.name)))
    for (const tool of tools) if (tool.readOnly) this.worldReadOnly.add(tool.name)
    return [...own, ...brokered, ...tools]
  }

  private readonly ownNames = new Map<string, Set<string>>()
  // Only a trusted native begin event sets this. Listing tools, tool inputs, and subagent
  // registration cannot turn an ordinary or inactive run into a planning run.
  private readonly nativePlanTurns = new WeakMap<ActiveRun, { historyId: string }>()

  /**
   * Why a stored-object tool may not run in this turn, or null. In a plan turn, artifacts may only be
   * read: plans, sketches and designs are files in the planning folder.
   */
  private planTurnRefusal(_live: Live, run: ActiveRun, name: string, args?: unknown): string | null {
    if (!this.nativePlanTurns.has(run)) return null
    if (!(ARTIFACT_TOOL_NAMES as readonly string[]).includes(name) || name === 'artifact_list' || name === 'artifact_read') return null
    if (designFileTarget(name, args)) return null
    return 'Plan Mode only reads artifacts. Write plans, sketches and designs as files under .xagent/plan/.'
  }

  private async ownTools(live: Live, listing: boolean): Promise<ToolSpec[]> {
    const sessionId = live.caller.sessionId!
    const caller = { ...live.caller, runId: live.controller.activeRun?.runId ?? null }
    const run = live.controller.activeRun
    const all = [
      ...harnessTools(this.options.env, caller, { variantDir: this.variantDirs.get(sessionId) ?? null, builtinContributions: this.builtinContributions.get(sessionId) ?? [], skillPaths: this.discoveredSkills.get(sessionId) ?? [] })
        .filter((tool) => DEFAULT_TOOL_NAMES.includes(tool.name)),
      ...(this.options.artifacts
        ? artifactTools({
            store: this.options.artifacts, caller, run, runId: caller.runId, cwd: live.input.cwd, planMode: Boolean(run && this.nativePlanTurns.has(run)),
            // A design file written in a plan turn is a planning file (specs/planning, plan-02).
            onFileSaved: (path, created) => {
              if (!run || !this.nativePlanTurns.has(run)) return
              const file = planningFileOf({ cwd: live.input.cwd, forbidden: forbiddenPlanningRoots([this.options.env.root]) }, path)
              if (file) run.emit('planning.file.saved', { ...file, created })
            }
          })
        : []),
      ...(usesOfficeTools(live.input.run?.preset)
        ? [...officeTools({ dataRoot: this.options.env.root, caller, run: live.controller.activeRun, runId: caller.runId }), renderUiTool(live.controller.activeRun)]
        : []),
      // The terminal cannot run a visual: it saves it as a Web artifact and prints the text fallback.
      ...(usesWidgets(live.input.run?.preset)
        ? [renderWidgetTool(live.controller.activeRun, this.options.artifacts
          ? (spec, document) => this.options.artifacts!.create({
              type: 'web',
              title: spec.title,
              files: [{ path: 'index.html', text: document }],
              author: { kind: 'agent', runId: caller.runId, name: caller.agentName ?? null },
              origin: { sessionId: caller.sessionId ?? null, runId: caller.runId, agentId: caller.agentId ?? null, projectId: caller.projectId ?? null }
            })
          : undefined)]
        : [])
    ]
    if (!listing) return all.filter((tool) => this.ownNames.get(sessionId)?.has(tool.name) ?? false)
    const on = await this.worldOn(live)
    const owner = (tool: string): string | null => HARNESS_PLUGINS.find((plugin) => plugin.tools?.some((entry) => entry.name === tool))?.id ?? null
    const tools = all.filter((tool) => {
      const plugin = owner(tool.name)
      return !plugin || on(plugin, tool.name)
    })
    this.ownNames.set(sessionId, new Set(tools.map((tool) => tool.name)))
    for (const tool of tools) if (tool.readOnly) this.worldReadOnly.add(tool.name)
    return tools
  }

  /** The world tools a new session will have, named in its instructions. */
  private async worldToolNames(input: TerminalPrepareInput, account: Account): Promise<string[]> {
    const { world } = this.options
    if (!world || input.connections === false) return []
    const list = this.options.pluginControl?.list
    const plugins = list ? await list({ cwd: input.cwd, accountId: account.id, projectId: input.projectId ?? null }) : null
    const on = plugins ? new Set(plugins.flatMap((plugin) => plugin.contributions.filter((item) => item.state === 'on').map((item) => item.id))) : null
    return world.plugins.flatMap((plugin) => (plugin.tools ?? []).map((tool) => tool.name).filter((name) => !on || on.has(contributionId(plugin.id, 'tool', name))))
  }

  /** The harness's own History, Wiki and skill tools a new session will have. */
  private async ownToolNames(input: TerminalPrepareInput, account: Account): Promise<string[]> {
    const list = this.options.pluginControl?.list
    const plugins = list ? await list({ cwd: input.cwd, accountId: account.id, projectId: input.projectId ?? null }) : null
    const on = plugins ? new Set(plugins.flatMap((plugin) => plugin.contributions.filter((item) => item.state === 'on').map((item) => item.id))) : null
    return [...DEFAULT_TOOL_NAMES, ...(this.options.artifacts ? ARTIFACT_TOOL_NAMES : []), ...presetTools(input.run?.preset)].filter((name) => {
      const plugin = HARNESS_PLUGINS.find((entry) => entry.tools?.some((tool) => tool.name === name))
      return !on || !plugin || on.has(contributionId(plugin.id, 'tool', name))
    })
  }

  /** Whether a world tool's plugin is switched on for a session's folder, account and project. */
  private async worldOn(live: Live): Promise<(plugin: string, tool: string) => boolean> {
    const list = this.options.pluginControl?.list
    if (!list) return () => true
    const plugins = await list({ cwd: live.input.cwd, accountId: live.account.id, projectId: live.input.projectId ?? null })
    const on = new Set(plugins.flatMap((plugin) => plugin.contributions.filter((item) => item.state === 'on').map((item) => item.id)))
    return (plugin, tool) => on.has(contributionId(plugin, 'tool', tool))
  }

  private async appsCall(session: BrokerSession, call: string, params: Record<string, unknown>): Promise<unknown> {
    const { apps } = this.options
    switch (call) {
      case 'mcp.list':
        return apps.list(session)
      case 'mcp.call':
        return apps.invoke(session, String(params.name ?? ''), (params.args && typeof params.args === 'object' ? params.args : {}) as Record<string, unknown>)
      case 'mcp.revision':
        return apps.revision(session)
      case 'tools.list': {
        const { Type } = await import('typebox')
        return { tools: (await this.tools(session, true)).map((tool) => ({ name: tool.name, label: tool.label, description: tool.description, parameters: tool.parameters(Type) })) }
      }
      case 'firstParty.list': {
        // The harness's own extensions switched on for this session, with their settings.
        const live = this.sessions.get(session.sessionId)
        const list = this.options.pluginControl?.list
        if (!live || !list) return { plugins: [] }
        const plugins = await list({ cwd: live.input.cwd, accountId: live.account.id, projectId: live.input.projectId ?? null })
        const on = new Set(plugins.flatMap((plugin) => plugin.contributions.filter((item) => item.state === 'on').map((item) => item.id)))
        const settings = attachments.load(this.options.env.root).settings
        return { plugins: FIRST_PARTY_PLUGINS.filter((plugin) => plugin.code?.some((code) => on.has(`${plugin.id}/code/${code.name}`))).map((plugin) => ({ id: plugin.id, settings: settings[plugin.id] ?? {} })) }
      }
      case 'tools.call': {
        const live = this.sessions.get(session.sessionId)
        const run = live?.controller.activeRun
        const name = String(params.name)
        const stored = (ARTIFACT_TOOL_NAMES as readonly string[]).includes(name)
        const tools = await this.tools(session, false)
        if (stored && (!live || !run || live.controller.activeRun !== run || this.planTurnRefusal(live, run, name, params.input))) {
          throw new HarnessError('tool_denied', 'The artifact call has no permitted active turn, or Plan Mode only reads artifacts.')
        }
        const tool = tools.find((candidate) => candidate.name === name)
        if (!tool) throw new HarnessError('unknown_method', `Unknown tool ${String(params.name)}.`)
        const result = await tool.execute((params.input && typeof params.input === 'object' ? params.input : {}) as Record<string, unknown>)
        if (typeof result === 'string') return { text: result }
        const images = [...(result.image ? [result.image] : []), ...(result.images ?? [])]
        return { text: result.text, ...(images.length ? { images } : {}), ...(result.details ? { details: result.details } : {}) }
      }
      default:
        throw new HarnessError('unknown_method', `Unknown call ${call}.`)
    }
  }

  /**
   * `/plugins` in a terminal. Listing is open to the session. A change is taken only from the
   * session's own extension, which asks the person in the terminal first: the model can reach
   * this socket from a shell command, and must not be able to trust code or switch it on.
   */
  private async pluginsCall(sessionId: string, call: string, params: Record<string, unknown>, control: boolean): Promise<unknown> {
    const api = this.options.pluginControl
    const live = this.sessions.get(sessionId)
    if (!api || !live) throw new HarnessError('unknown_method', `Unknown call ${call}.`)
    const projectId = live.input.projectId ?? null
    const scope = { cwd: live.input.cwd, accountId: live.account.id, projectId }
    if (call === 'hub.list' && this.options.hub) return this.options.hub.list(params.refresh === true)
    if (call === 'hub.install' && this.options.hub) {
      if (!control) throw new HarnessError('unauthorized', 'Only a person at this terminal can install items. Type /marketplace.')
      if (typeof params.id !== 'string' || typeof params.version !== 'string') throw invalid('An item id and version are required.')
      return this.options.hub.install(params.id, params.version)
    }
    if (call === 'plugins.list') return api.list(scope)
    if (call === 'plugins.session') return { projectId }
    if (!control) throw new HarnessError('unauthorized', 'Only a person at this terminal can change plugins. Type /plugins.')
    const text = (name: string): string => {
      if (typeof params[name] !== 'string' || !params[name]) throw invalid(`${name} is required.`)
      return params[name] as string
    }
    switch (call) {
      case 'hub.uninstall':
        if (!this.options.hub) throw invalid('Marketplaces are unavailable in this host.')
        return this.options.hub.uninstall(text('id'), text('version'))
      case 'hub.marketplaces.add':
        if (!this.options.hub) throw invalid('Marketplaces are unavailable in this host.')
        return this.options.hub.addMarketplace(text('source'))
      case 'hub.marketplaces.refresh':
        if (!this.options.hub) throw invalid('Marketplaces are unavailable in this host.')
        return this.options.hub.refreshMarketplace(text('id'))
      case 'hub.marketplaces.remove':
        if (!this.options.hub) throw invalid('Marketplaces are unavailable in this host.')
        return this.options.hub.removeMarketplace(text('id'))
      case 'hub.marketplaces.restoreDefaults':
        if (!this.options.hub) throw invalid('Marketplaces are unavailable in this host.')
        return this.options.hub.restoreDefaultMarketplaces()
      case 'plugins.proposals.list':
        if (!api.proposals) throw invalid('Proposal review is unavailable in this host.')
        return api.proposals.list()
      case 'plugins.proposals.preview':
        if (!api.proposals) throw invalid('Proposal review is unavailable in this host.')
        return api.proposals.preview(text('id'))
      case 'plugins.proposals.accept':
      case 'plugins.proposals.reject':
        if (!api.proposals) throw invalid('Proposal review is unavailable in this host.')
        return api.proposals[call === 'plugins.proposals.accept' ? 'accept' : 'reject'](text('id'), text('hash'))
      case 'plugins.attach':
      case 'plugins.detach':
        return api.attach({ ...scope, id: text('id'), scope: params.everywhere === true || !projectId ? {} : { projectId } }, call === 'plugins.attach')
      case 'plugins.trust':
        return api.trust({ ...scope, hash: text('hash') })
      case 'plugins.untrust':
        return api.untrust({ ...scope, hash: text('hash') })
      case 'plugins.configure': {
        const settings = params.settings && typeof params.settings === 'object' && !Array.isArray(params.settings) ? params.settings as Record<string, unknown> : {}
        return api.configure({ ...scope, pluginId: text('pluginId'), settings })
      }
      case 'plugins.install':
        if (!api.install) throw invalid('Package installation is unavailable in this host.')
        return api.install({ ...scope, source: text('source') })
      case 'plugins.remove':
        if (!api.remove) throw invalid('Package removal is unavailable in this host.')
        return api.remove({ ...scope, pluginId: text('pluginId') })
      default:
        throw new HarnessError('unknown_method', `Unknown call ${call}.`)
    }
  }

  /**
   * `/accounts` in a terminal. Every call needs the session's control key: adding, signing in,
   * or removing an account is a person's choice, never the model's shell command.
   */
  private async accountsCall(sessionId: string, call: string, params: Record<string, unknown>, control: boolean): Promise<unknown> {
    const { accounts } = this.options
    const live = this.sessions.get(sessionId)
    if (!live) throw new HarnessError('unknown_method', `Unknown call ${call}.`)
    if (!control) throw new HarnessError('unauthorized', 'Only a person at this terminal can manage accounts. Type /accounts.')
    const text = (name: string): string => {
      if (typeof params[name] !== 'string' || !params[name]) throw invalid(`${name} is required.`)
      return params[name] as string
    }
    const optional = (name: string): string | null => (typeof params[name] === 'string' ? (params[name] as string) : null)
    switch (call) {
      case 'accounts.deviceId':
        return accounts.installationDeviceId()
      case 'accounts.list':
        return accounts.overview()
      case 'accounts.session':
        return { accountId: live.account.id, label: live.account.label }
      // The terminal's Pi keeps no credential file: it reads and writes its own account's credentials
      // here, under the store's cross-process lock, never an account the caller names.
      case 'accounts.credentials.read':
        return { credential: (await accounts.readCredential(live.account.id, text('provider'))) ?? null }
      case 'accounts.credentials.list':
        return { credentials: await accounts.listCredentials(live.account.id) }
      case 'accounts.credentials.lease': {
        const lease = await accounts.leaseCredential(live.account.id, text('provider'))
        return { leaseId: lease.leaseId, current: lease.current ?? null }
      }
      case 'accounts.credentials.commit': {
        const credential = params.credential && typeof params.credential === 'object' ? params.credential as Parameters<typeof accounts.commitCredentialLease>[2] : undefined
        return { credential: (await accounts.commitCredentialLease(live.account.id, text('leaseId'), credential)) ?? null }
      }
      case 'accounts.credentials.delete':
        await accounts.writeCredential(live.account.id, text('provider'), null)
        accounts.invalidate(live.account.id)
        return {}
      case 'accounts.create':
        return accounts.create(text('label'), optional('authKind') ?? 'subscription')
      case 'accounts.rename':
        return accounts.rename(text('accountId'), text('label'))
      case 'accounts.setDefault':
        return accounts.setDefault(text('accountId'))
      case 'accounts.remove': {
        const accountId = text('accountId')
        // Every terminal in this process counts, this session's own included. Another process's terminals are not visible here.
        if (accounts.terminalCount(accountId) > 0) throw new HarnessError('account_in_use', 'A running terminal is using this account, this one included.', 'Switch this session to another account first, then remove it.')
        return accounts.remove(accountId)
      }
      case 'accounts.refresh':
        return accounts.refresh(optional('accountId'))
      case 'accounts.providers':
        return accounts.providers()
      // A terminal reads and writes only its own account's selection, never the id a caller names.
      case 'accounts.selection.get':
        return accounts.selection(live.account.id)
      case 'accounts.selection.set':
        return accounts.select(live.account.id, {
          ...(typeof params.model === 'string' ? { model: params.model } : {}),
          ...(typeof params.effort === 'string' ? { effort: params.effort as Effort } : {})
        })
      case 'accounts.loginStart':
        return accounts.loginStart(text('accountId'), text('provider'), optional('method'))
      case 'accounts.loginStatus':
        return accounts.loginStatus(text('accountId'))
      case 'accounts.loginRespond':
        accounts.loginRespond(text('loginId'), text('promptId'), optional('value'))
        return {}
      case 'accounts.loginCancel':
        accounts.loginCancel(text('accountId'), optional('loginId'))
        return {}
      case 'accounts.setApiKey':
        return accounts.setApiKey(text('accountId'), text('key'), text('provider'))
      case 'accounts.removeProvider':
        return accounts.removeProvider(text('accountId'), text('provider'))
      case 'accounts.signOut':
        return accounts.signOut(text('accountId'))
      case 'accounts.savePool': {
        const pool = params.pool as { id?: unknown; label?: unknown; accountIds?: unknown } | undefined
        if (!pool || typeof pool.label !== 'string' || !Array.isArray(pool.accountIds) || !pool.accountIds.every((id) => typeof id === 'string')) throw invalid('A pool needs a label and its account ids.')
        return accounts.savePool({ id: typeof pool.id === 'string' ? pool.id : undefined, label: pool.label, accountIds: pool.accountIds as string[] })
      }
      case 'accounts.removePool':
        return accounts.removePool(text('poolId'))
      case 'accounts.audit':
        return readAudit(accounts.dir, optional('accountId'), typeof params.limit === 'number' ? params.limit : 100)
      case 'accounts.relaunch': {
        // Checked here so a bad choice is refused before the session is asked to end.
        const target = accounts.resolve(text('accountId'))
        this.relaunches.set(sessionId, { accountId: target.id, nativeSessionId: this.historyFileOf(live) })
        return { accountId: target.id, label: target.label }
      }
      default:
        throw new HarnessError('unknown_method', `Unknown call ${call}.`)
    }
  }

  /** `/agents`: the agent profiles this session's folder can use (PROP-0029). */
  private agentsCall(live: Live, call: string, params: Record<string, unknown>): unknown {
    const root = this.options.env.root
    const cwd = live.input.cwd
    const name = (): string => {
      if (typeof params.name !== 'string' || !params.name.trim()) throw invalid('A profile name is required.')
      return params.name.trim()
    }
    const scope = (): ProfileScope => {
      if (params.scope !== 'global' && params.scope !== 'project') throw invalid('scope must be global or project.')
      return params.scope
    }
    switch (call.slice('terminal.agents.'.length)) {
      case 'list': return { ...listProfiles(root, cwd, this.variantDirs.get(live.input.sessionId) ?? null, this.packageProfiles.get(live.input.sessionId)), dirs: profileDirs(root, cwd) }
      case 'create': return createProfile(root, cwd, { name: name(), scope: scope(), from: typeof params.from === 'string' && params.from ? params.from : null })
      case 'remove': removeProfile(root, cwd, { name: name(), scope: scope() }); return {}
      default: throw invalid('Unknown profile operation.')
    }
  }

  /** `/worktree`: the managed worktrees of the repository this session works in. */
  private async worktreesCall(live: Live, call: string, params: Record<string, unknown>): Promise<unknown> {
    const worktrees = this.options.worktrees
    if (!worktrees) throw invalid('Worktrees are unavailable in this host.')
    const sessionId = live.input.sessionId
    const cwd = live.input.cwd
    const current = this.worktreeLeases.get(sessionId) ?? null
    const id = (): string => {
      if (typeof params.id !== 'string' || !params.id) throw invalid('A worktree id is required.')
      return params.id
    }
    const action = call.slice('terminal.worktrees.'.length)
    switch (action) {
      case 'list': {
        let repo: string
        try {
          repo = await worktrees.repositoryOf(cwd)
        } catch (error) {
          return { repo: null, current, worktrees: [], removed: [], reason: error instanceof Error ? error.message : String(error) }
        }
        const statuses = await Promise.all((await worktrees.list(repo)).map((record) => worktrees.status(record.id)))
        return { repo, current, worktrees: statuses, removed: worktrees.removed(repo), reason: null }
      }
      case 'status': return worktrees.status(id())
      case 'create': return worktrees.create({
        repo: cwd,
        ...(typeof params.name === 'string' && params.name ? { name: params.name } : {}),
        ...(typeof params.branch === 'string' && params.branch ? { branch: params.branch } : {}),
        kind: params.kind === 'permanent' ? 'permanent' : 'managed'
      })
      case 'branch':
        if (typeof params.name !== 'string' || !params.name) throw invalid('A branch name is required.')
        return worktrees.branch(id(), params.name)
      case 'handoff': {
        const direction = params.direction === 'toSource' || params.direction === 'toWorktree' ? params.direction : null
        if (!direction) throw invalid('direction is toSource or toWorktree.')
        return worktrees.handoff(id(), direction, { move: params.move !== false })
      }
      case 'remove':
        if (id() === current) throw new HarnessError('worktree_in_use', 'This session works in that worktree. Switch to another folder first.')
        return worktrees.remove(id(), { force: params.force === true })
      case 'restore': return worktrees.restore(id())
      case 'prune': return worktrees.prune({ repo: cwd, ...(typeof params.keep === 'number' ? { keep: params.keep } : {}) })
      case 'trustSetup': {
        const repo = await worktrees.repositoryOf(cwd)
        const script = setupScript(repo)
        if (!script) throw invalid('This repository has no .xharness/worktree-setup.')
        await worktrees.trustSetup(repo, script.hash)
        return { hash: script.hash }
      }
      case 'switch': {
        // A new conversation in the chosen folder: Pi keeps one history per working folder.
        const target = params.main === true ? null : id()
        const folder = target ? worktrees.pathOf(target) : await worktrees.repositoryOf(cwd)
        if (!folder) throw new HarnessError('worktree_missing', 'That worktree has no folder.')
        this.relaunches.set(sessionId, { accountId: live.account.id, nativeSessionId: null, cwd: folder, worktreeId: target })
        return { cwd: folder, worktreeId: target }
      }
      default:
        throw new HarnessError('unknown_method', `Unknown call ${call}.`)
    }
  }

  /** `/context`: the selected run's request, and one row's text on request. */
  private contextCall(live: Live, params: Record<string, unknown>): unknown {
    if (params.runId !== undefined && (typeof params.runId !== 'string' || !params.runId)) throw invalid('A valid run id is required.')
    const runId = typeof params.runId === 'string' ? params.runId : live.controller.lastRun
    if (!runId) return { attribution: null, text: null }
    if (params.runId !== undefined) readTerminalTrajectory(this.options.env.root, live.input.sessionId, this.nativeOf(live), runId)
    const text = typeof params.section === 'string' && params.section ? rowText(this.options.env, runId, params.section) : null
    return { attribution: attribution(this.options.env, runId), text }
  }

  /** `/session` and `/resume`: where each saved history stands, and pausing, ending or pinning a session from that list. */
  private async sessionsCall(call: string, params: Record<string, unknown>): Promise<unknown> {
    const service = this.options.sessionService
    if (!service) throw invalid('Sessions are unavailable in this host.')
    const deps = { runs: this.options.runs, sessions: service, terminals: this }
    const id = (): string => {
      if (typeof params.sessionId !== 'string' || !params.sessionId) throw invalid('A session id is required.')
      return params.sessionId
    }
    switch (call) {
      case 'terminal.sessions.status': {
        const ids = params.nativeSessionIds
        if (!Array.isArray(ids) || !ids.every((item): item is string => typeof item === 'string')) throw invalid('nativeSessionIds must be an array of strings.')
        return { sessions: sessionStatuses({ root: this.options.env.root, nativeSessionIds: ids, live: service.liveSessions(), sessionDir: typeof params.sessionDir === 'string' ? params.sessionDir : null }) }
      }
      case 'terminal.sessions.pause': return pauseSession(deps, id())
      case 'terminal.sessions.end': return endSession(deps, id())
      // Pins of one history folder (specs/session-pins). The folder is hashed into a catalog id, so the store
      // keeps no path, and a pin is only accepted for a session the picker lists now.
      case 'terminal.sessions.pins.list': {
        const ids = params.nativeSessionIds
        if (!Array.isArray(ids) || !ids.every((item): item is string => typeof item === 'string')) throw invalid('nativeSessionIds must be an array of strings.')
        return { pins: pinsAmong({ root: this.options.env.root }, terminalPinCatalog(sessionDirParam(params)), ids) }
      }
      case 'terminal.sessions.pins.set': {
        const pin = await setPin({ root: this.options.env.root }, {
          catalogId: terminalPinCatalog(sessionDirParam(params)), sessionId: params.sessionId, pinned: params.pinned, catalog: params.catalog
        })
        return { sessionId: typeof params.sessionId === 'string' ? params.sessionId : '', pinned: Boolean(pin), pinnedAt: pin?.pinnedAt ?? null }
      }
      default: throw invalid(`Unknown sessions operation ${call}.`)
    }
  }

  /** `/usage:analysis` and `/usage:limit`: usage for this session's own account, project or session. */
  private async usageCall(live: Live, call: string, params: Record<string, unknown>): Promise<unknown> {
    const usage = this.options.usage
    const limits = this.options.usageLimits
    if (!usage || !limits) throw invalid('Usage is unavailable in this host.')
    if (call === 'terminal.usage.summary') {
      const scope = params.scope === 'session' || params.scope === 'project' || params.scope === 'all' ? params.scope : 'account'
      if (scope === 'project' && !live.input.projectId) throw invalid('This session has no project to report usage for.')
      const period = params.period === 'today' || params.period === '30d' || params.period === 'all' ? params.period : '7d'
      return usage.summary({
        scope,
        sessionId: live.input.sessionId,
        accountId: live.account.id,
        projectId: live.input.projectId ?? null,
        period,
        timezoneOffsetMinutes: typeof params.timezoneOffsetMinutes === 'number' ? params.timezoneOffsetMinutes : 0
      })
    }
    if (call === 'terminal.usage.limits') {
      return params.refresh === true ? limits.refresh(live.account.id, { force: true }) : limits.read(live.account.id)
    }
    if (call === 'terminal.usage.allLimits') {
      return params.refresh === true ? limits.refresh() : limits.read()
    }
    if (call === 'terminal.usage.headers') {
      if (typeof params.provider !== 'string' || !params.provider) throw invalid('A provider is required.')
      if (typeof params.status !== 'number' || !Number.isFinite(params.status)) throw invalid('A response status is required.')
      const headers = params.headers && typeof params.headers === 'object' && !Array.isArray(params.headers)
        ? Object.fromEntries(Object.entries(params.headers as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
        : {}
      if (!Object.keys(headers).length) return {}
      limits.recordHeaders(live.account.id, params.provider, { status: params.status, headers })
      return {}
    }
    throw invalid('Unknown usage operation.')
  }

  /** The account a session asked to switch to. Taken once, after its Pi process has ended and before `dispose`. */
  takeRelaunch(sessionId: string): TerminalRelaunch | null {
    const request = this.relaunches.get(sessionId) ?? null
    this.relaunches.delete(sessionId)
    return request
  }

  private live(sessionId: string): Live {
    const live = this.sessions.get(sessionId)
    if (!live) throw new HarnessError('terminal_not_ready', 'The terminal controller is unavailable. Reopen this session.')
    return live
  }

  private historyDir(input: TerminalPrepareInput): string {
    return join(input.sessionFolder, 'pi')
  }

  private runRecord(live: Live, runId: string, text: string | null): RunRecord {
    const { input } = live
    return {
      resumedFromRunId: null,
      parentRunId: null,
      relation: null,
      terminalReason: null,
      agentId: null,
      trigger: null,
      id: runId,
      projectId: input.projectId ?? null,
      mode: input.run?.mode ?? 'code',
      harness: 'pi',
      sessionType: 'terminal',
      sessionId: input.sessionId,
      nativeSessionId: live.controller.nativeSessionId,
      workingDirectory: input.cwd,
      workspaceRoot: resolveWorkspaceRoot(input.cwd),
      worktreeId: input.run?.worktreeId ?? null,
      goal: text,
      attachmentCount: 0,
      startedAt: now(),
      endedAt: null,
      status: 'queued',
      loadedSkills: [],
      exitCode: null,
      handoffId: null,
      accountId: live.account.id,
      variantScope: live.variant?.scope ?? null,
      variantVersion: live.variant?.fingerprint ?? null,
      preset: live.variant?.space ?? input.run?.preset ?? null,
      ...(live.variant?.build ? { foundationRelease: live.variant.build.foundationRelease, foundationDefaults: live.variant.build.foundationDefaults } : {})
    }
  }

  /** The run a native turn reports into: the one reserved by `send`, or a new one for what the person typed. */
  private begin(live: Live, reservedRunId: string | null, text: string, launch: { model?: string | null; effort?: string | null; plan?: boolean; historyId?: string } = {}): ActiveRun {
    const { root } = this.options.env
    const { sessionId } = live.input
    if (this.options.runs.activeForSession(sessionId)) throw new HarnessError('session_busy', 'A native turn already owns this session.')
    let runId = reservedRunId
    if (runId) {
      const reserved = loadRun(root, runId)
      if (reserved.sessionId !== sessionId || reserved.status !== 'queued') throw invalid('Delivery does not own this queued run.')
    } else {
      runId = newId()
      saveRun(root, this.runRecord(live, runId, text || null))
      copyToRun(root, live.input.sessionFolder, runId)
    }
    if (launch.model || launch.effort) {
      updateRun(root, runId, (record) => {
        if (launch.model) record.model = launch.model
        if (launch.effort) record.effort = launch.effort
      })
    }
    if (launch.plan) updateRun(root, runId, (record) => { record.effectiveMode = 'plan' })
    const run = this.options.runs.start(sessionId, runId)
    if (launch.plan) this.nativePlanTurns.set(run, { historyId: launch.historyId ?? '' })
    return run
  }

  /** Records the working tree as a typed turn found it, before the agent acts (refinement replays from it). */
  private async snapshotTurn(live: Live, run: ActiveRun, text: string): Promise<void> {
    if (!text.trim() || live.input.readOnly) return
    const snapshot = await snapshotWorkingTree(live.input.cwd)
    if (snapshot) updateRun(this.options.env.root, run.runId, (record) => { record.workspaceSnapshot = snapshot })
  }

  private async decide(live: Live, run: ActiveRun, tool: string, args: unknown): Promise<PolicyReply> {
    const record = loadRun(this.options.env.root, run.runId)
    if (!isActiveStatus(record.status)) throw invalid(`The run is no longer active (its status is ${record.status}).`)
    const name = tool.toLowerCase()
    const workspaceRoot = record.workspaceRoot ?? resolveWorkspaceRoot(record.workingDirectory ?? live.input.cwd)
    const planRefusal = this.planTurnRefusal(live, run, name, args)
    if (planRefusal) return { allowed: false, reason: planRefusal, workspaceRoot }
    if (live.input.readOnly && ['bash', 'edit', 'write'].includes(name)) return { allowed: false, reason: 'This session is read-only.', workspaceRoot }

    let inspection: ReturnType<typeof inspectRunWorkspaceWrite>
    try {
      inspection = inspectRunWorkspaceWrite(record, tool, args)
    } catch (error) {
      return { allowed: false, reason: error instanceof Error ? error.message : 'The active project workspace could not be verified.', workspaceRoot }
    }
    const call = { run: record, caller: { ...live.caller, runId: run.runId }, tool, args: inspection.input }
    const { policy } = this.options
    if (policy.scope) {
      const hostScope = await policy.scope(call)
      const scope = combineWorkspaceScope(hostScope, inspection)
      if (!scope.allowed && (scope.automatic || !scope.requiresApproval)) return { allowed: false, reason: scope.reason ?? 'Outside what this session may do.', workspaceRoot }
      try {
        await policy.authorize?.(call)
      } catch (error) {
        return { allowed: false, reason: error instanceof Error ? error.message : 'Tool unavailable in the settings.', workspaceRoot }
      }
      const requiresApproval = !!scope.requiresApproval || (scope.allowed && !!scope.humanOnly)
      return {
        allowed: scope.allowed,
        requiresApproval,
        reason: scope.reason ?? null,
        workspaceRoot,
        rememberable: scope.allowed && !scope.humanOnly,
        rememberOutside: inspection.outside && hostScope.allowed && scope.allowGlobalApproval === true,
        ...(scope.humanOnly ? { standing: scope.allowGlobalApproval ? (inspection.outside ? (hostScope.allowed ? 'workspace' as const : 'none' as const) : 'switch' as const) : 'none' as const } : {})
      }
    }
    if (inspection.outside) return { allowed: false, requiresApproval: true, rememberable: false, rememberOutside: true, standing: 'workspace', reason: inspection.reason, workspaceRoot }
    if (name === SESSION_NAME || name === TODO_WRITE || name === NEXT_STEPS || (GOAL_TOOLS as readonly string[]).includes(name) || name === SPAWN_SUBAGENT || name === WAIT_SUBAGENTS || READ_ONLY_TOOLS.has(name) || this.worldReadOnly.has(name) || this.options.apps.toolNames.includes(name as never) || ['bash', 'edit', 'write'].includes(name)) {
      return { allowed: true, workspaceRoot }
    }
    return { allowed: false, requiresApproval: true, rememberable: true, reason: 'This native action requires approval.', workspaceRoot }
  }

  private async workspaceEscape(live: Live, run: ActiveRun, tool: string, args: unknown, reason: string): Promise<boolean> {
    if (tool !== 'bash' || live.input.readOnly) return false
    const record = loadRun(this.options.env.root, run.runId)
    if (!isActiveStatus(record.status) || (record.trigger != null && record.trigger !== 'user')) return false
    const call = { run: record, caller: { ...live.caller, runId: run.runId }, tool, args }
    const scope = (await this.options.policy.scope?.(call)) ?? { allowed: true }
    if (scope.automatic || (!scope.allowed && !scope.requiresApproval)) return false
    try {
      await this.options.policy.authorize?.(call)
    } catch {
      return false
    }
    const operationArgs = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>
    const command = typeof operationArgs.command === 'string' ? operationArgs.command : ''
    if (operationArgs.workspaceWriteScope !== 'outside' || !command) return false
    const workspaceRoot = record.workspaceRoot ?? resolveWorkspaceRoot(record.workingDirectory ?? live.input.cwd)
    const decision = await run.requestApproval({
      target: 'workspace-write',
      action: `${reason} Workspace: ${workspaceRoot}. This exact command will run once with broader filesystem access.\n\nCommand:\n${formatBashCommandForApproval(command)}`,
      operation: { tool, args: operationArgs },
      rememberable: false,
      rememberOutside: scope.allowed && (!scope.humanOnly || scope.allowGlobalApproval === true),
      standing: scope.allowed && (!scope.humanOnly || scope.allowGlobalApproval === true) ? 'workspace' : 'none'
    })
    if (decision !== 'approved') return false
    const currentRecord = loadRun(this.options.env.root, run.runId)
    if (!isActiveStatus(currentRecord.status) || (currentRecord.trigger != null && currentRecord.trigger !== 'user')) return false
    const currentCall = { run: currentRecord, caller: { ...live.caller, runId: run.runId }, tool, args: operationArgs }
    const currentScope = (await this.options.policy.scope?.(currentCall)) ?? { allowed: true }
    if (currentScope.automatic || (!currentScope.allowed && !currentScope.requiresApproval)) return false
    try {
      await this.options.policy.authorize?.(currentCall)
      return true
    } catch {
      return false
    }
  }

  private async workspaceBoundaryBypass(live: Live, run: ActiveRun, tool: string, args: unknown): Promise<boolean> {
    if (tool !== 'bash' || live.input.readOnly || !this.options.approvals.isAuto('pi')) return false
    const record = loadRun(this.options.env.root, run.runId)
    if (!isActiveStatus(record.status) || (record.trigger != null && record.trigger !== 'user')) return false
    const operationArgs = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>
    if (typeof operationArgs.command !== 'string' || !operationArgs.command) return false
    const call = { run: record, caller: { ...live.caller, runId: run.runId }, tool, args: operationArgs }
    try {
      const scope = (await this.options.policy.scope?.(call)) ?? { allowed: true }
      if (scope.automatic || (!scope.allowed && !scope.requiresApproval) || (scope.humanOnly && !scope.allowGlobalApproval)) return false
      await this.options.policy.authorize?.(call)
      return true
    } catch {
      return false
    }
  }

  private getTerminalRunId(live: Live): string | null {
    const client = this.clients.get(live.input.sessionId)
    // A client terminal runs its replies on a live session: its active or latest run is the client's.
    return live.controller.activeRun?.runId ?? client?.lastRun ?? live.controller.lastRun ?? null
  }

  private async monitorsCall(live: Live, call: string, params: Record<string, any>): Promise<unknown> {
    const service = this.options.monitors
    const runId = this.getTerminalRunId(live)
    if (call === 'terminal.monitors.list') {
      if (!service || !runId) return { monitors: [] }
      return { monitors: service.list(runId) }
    }
    if (call === 'terminal.monitors.stop') {
      if (!service || !runId) throw invalid('This terminal has no active parent run.')
      const monitorId = typeof params.monitorId === 'string' ? params.monitorId : ''
      return service.stop(runId, monitorId)
    }
    throw invalid(`Unknown monitor call: ${call}`)
  }

  private async subagentsCall(live: Live, call: string, params: Record<string, any>): Promise<unknown> {
    if (call === 'terminal.subagents.monitor') return { children: live.controller.subagentSnapshot() }
    const service = this.options.subagents
    if ((!service || live.input.subagents === null) && call !== 'terminal.subagents.register') {
      if (call === 'terminal.subagents.tools') return { tools: [] }
      throw invalid('Subagents are disabled for this terminal.')
    }
    if (call === 'terminal.subagents.tools') {
      const variantDir = this.variantDirs.get(live.input.sessionId) ?? null
      const packaged = this.packageProfiles.get(live.input.sessionId) ?? []
      return {
        tools: subagentTools(service!, '').map(tool => ({ name: tool.name, label: tool.label, description: tool.description, parameters: tool.parameters(Type) })),
        profiles: {
          normal: profileSection(this.options.env.root, live.input.cwd, variantDir, false, undefined, packaged).body,
          plan: profileSection(this.options.env.root, live.input.cwd, variantDir, true, undefined, packaged).body
        }
      }
    }
    const run = live.controller.activeRun
    if (!run) throw new HarnessError('run_not_active', 'This terminal has no active parent run.')
    if (call === 'terminal.subagents.planSafe') {
      const reason = service!.planSpawnRefusal(run.runId, params.input)
      return { allowed: reason === null, ...(reason ? { reason } : {}) }
    }
    if (call === 'terminal.subagents.register') {
      if (!Array.isArray(params.tools) || params.tools.some((name: unknown) => typeof name !== 'string')) throw invalid('Native tool names are required.')
      if (params.plan !== undefined && typeof params.plan !== 'boolean') throw invalid('plan must be a boolean.')
      const readOnly = live.input.readOnly === true
      const readTools = new Set([...READ_ONLY_TOOLS, SESSION_NAME, TODO_WRITE, NEXT_STEPS, SPAWN_SUBAGENT, WAIT_SUBAGENTS, 'ask_user', 'mcp_list_tools', 'mcp_call_tool', 'history_search', 'history_read', 'wiki_search', 'wiki_read', 'wiki_list', 'memory_facts', 'skill_load'])
      const tools = [...new Set(params.tools as string[])].filter(name =>
        (!readOnly || readTools.has(name)) && (params.plan === true || (name !== 'ask_user' && name !== 'ask_user_question')))
      const caller = { ...live.caller, runId: run.runId }
      const variantDir = this.variantDirs.get(live.input.sessionId) ?? null
      let choices: AgentChoices | null = null
      try {
        const resolved = live.input.variant ? resolveVariant(this.options.env.root, live.input.variant) : null
        if (resolved) choices = choicesOf(resolved.space, resolved.variant)
      } catch {
        // An unreadable variant keeps the stored choices only.
      }
      const capabilities = this.options.resolveCapabilities ? await this.options.resolveCapabilities(caller, tools, live.input.cwd, choices) : { version: 1 as const, tools, connectors: [], contributions: [], unfiltered: true }
      const packaged = this.packageProfiles.get(live.input.sessionId) ?? []
      const subagentProfiles = {
        normal: profileSection(this.options.env.root, live.input.cwd, variantDir, false, undefined, packaged, choices?.allow).body,
        plan: profileSection(this.options.env.root, live.input.cwd, variantDir, true, {
          frozenTools: capabilities.tools,
          contributions: capabilities.contributions,
          descriptors: HARNESS_PLUGINS
        }, packaged, choices?.allow).body
      }
      freezeRun(this.options.env.root, run.runId, caller, capabilities, live.variant?.fingerprint ?? null)
      updateRun(this.options.env.root, run.runId, (record) => { record.effectiveMode = params.plan === true ? 'plan' : 'normal' })
      if (!service || live.input.subagents === null) return { runId: run.runId, connectors: capabilities.connectors, subagentProfiles }
      service.register({
        run: { id: run.runId, sessionId: live.input.sessionId, mode: live.input.run?.mode ?? 'code', projectId: live.input.projectId, worktreeId: live.input.run?.worktreeId },
        cwd: live.input.cwd, sessionDir: this.historyDir(live.input), text: '', caller: live.caller,
        model: typeof params.model === 'string' ? params.model : live.input.model,
        effort: typeof params.effort === 'string' ? params.effort as Effort : null,
        launch: live.input.launch, tools: { allow: capabilities.tools, gated: capabilities.tools.filter(name => !readTools.has(name)) },
        connections: live.input.connections === false ? false : { readOnly }, subagents: live.input.subagents,
        plan: params.plan === true,
        variant: live.variant ? { dir: live.variant.dir, scope: live.variant.scope } : null,
        packageProfiles: packaged,
        subagentProfileAllow: choices?.allow,
        capabilities
      }, live.account.id, capabilities)
      const history = params.history ?? { owners: [], receipts: [] }
      service.restore(run.runId, history)
      // Children an earlier reply left stopped, reported before the model answers.
      const notice = await service.delivery(run.runId, history, false)
      return { runId: run.runId, connectors: capabilities.connectors, subagentProfiles, notice }
    }
    if (call === 'terminal.subagents.verify') { await service!.verify(run.runId, params.history); return {} }
    if (call === 'terminal.subagents.delivery') {
      // Waiting for children to settle ends when the parent is interrupted, a stall included.
      const stop = new AbortController()
      run.onInterrupt(() => stop.abort())
      return service!.delivery(run.runId, params.history, params.settle === true, stop.signal)
    }
    if (call === 'terminal.subagents.call') {
      const tool = subagentTools(service!, run.runId).find(tool => tool.name === params.name)
      if (!tool) throw invalid('Unknown subagent tool.')
      const reason = await this.decide(live, run, tool.name, params.input ?? {})
      if (!reason.allowed) throw new HarnessError('tool_denied', reason.reason ?? 'Subagents are unavailable.')
      const result = await tool.execute(params.input ?? {})
      return typeof result === 'string' ? { text: result } : result
    }
    throw invalid('Unknown subagent operation.')
  }

  private componentsCall(live: Live, call: string, params: Record<string, unknown>): unknown {
    const root = this.options.env.root
    const choice = live.input.variant
    const scope = choice && 'scope' in choice ? choice.scope ?? null : null
    const head = scope ? variantStore.headVariant(root, scope) : null
    const items = componentLibrary.list(root)

    if (call === 'terminal.components.list') {
      return {
        items,
        addedIds: head ? items.filter(item => componentLibrary.isInVariant(root, head.variant, item.id)).map(item => item.id) : [],
        writable: Boolean(scope && head),
        fingerprint: head?.fingerprint ?? null
      }
    }
    if (call === 'terminal.components.add') {
      if (typeof params.id !== 'string' || !params.id) throw invalid('A component id is required.')
      if (!scope || !head) throw invalid('This terminal has no writable Harness scope.')
      const item = items.find(candidate => candidate.id === params.id)
      if (!item) throw invalid('That component is no longer in the library.')
      if (item.kind === 'prompts') throw invalid('Prompts stay in the library and cannot be added to a Variant.')
      if (componentLibrary.isInVariant(root, head.variant, item.id)) {
        return { fingerprint: head.fingerprint, alreadyPresent: true }
      }
      const variant = componentLibrary.addToVariant(root, head.variant, item.id)
      const record = variantStore.commit(root, scope, variant, {
        kind: 'edit', note: 'Added library component ' + item.id, components: [item.id]
      })
      this.options.bus.emit({ type: 'variants.changed', scope })
      return { fingerprint: record.fingerprint, alreadyPresent: false }
    }
    throw new HarnessError('unknown_method', 'Unknown terminal component operation.')
  }

  private variantContext(live: Live): VariantControlContext {
    const sessionId = live.input.sessionId
    const choice = live.input.variant
    const scope = choice && !('dir' in choice) ? choice.scope : null
    let started = this.refinements.get(sessionId)
    if (!started) this.refinements.set(sessionId, started = [])
    return {
      root: this.options.env.root,
      bus: this.options.bus,
      sessionId,
      nativeSessionId: this.nativeOf(live),
      scope,
      pinned: live.variant?.fingerprint ?? null,
      active: () => Boolean(this.options.runs.activeForSession(sessionId)) || live.controller.state().active,
      relaunchOn: (version) => this.relaunches.set(sessionId, { accountId: live.account.id, nativeSessionId: this.historyFileOf(live), variantVersion: version }),
      refine: this.options.refine ?? null,
      started
    }
  }

  private trajectoryCall(live: Live, call: string, params: Record<string, unknown>): unknown {
    if (call === 'terminal.trajectory.list') {
      return { runs: listTerminalTrajectoryRuns(this.options.env.root, live.input.sessionId, this.nativeOf(live)) }
    }
    if (call === 'terminal.trajectory.details') {
      if (typeof params.runId !== 'string' || !params.runId) throw invalid('A run id is required.')
      readTerminalTrajectory(this.options.env.root, live.input.sessionId, this.nativeOf(live), params.runId)
      return runDetails(this.options.env.root, params.runId)
    }
    if (call === 'terminal.trajectory.events') {
      if (typeof params.runId !== 'string' || !params.runId) throw invalid('A run id is required.')
      const afterSequence = params.afterSequence
      if (afterSequence !== undefined && typeof afterSequence !== 'number') throw invalid('The event sequence must be a number.')
      return readTerminalTrajectory(this.options.env.root, live.input.sessionId, this.nativeOf(live), params.runId, afterSequence as number | undefined)
    }
    throw new HarnessError('unknown_method', `Unknown call ${call}.`)
  }

  private async sideQuestionCall(live: Live, call: string, params: Record<string, unknown>): Promise<unknown> {
    const service = this.options.sideQuestions
    if (!service) throw new HarnessError('unknown_method', `Unknown call ${call}.`)
    if (call === 'terminal.sideQuestions.start') {
      if (typeof params.question !== 'string') throw invalid('A side question is required.')
      const context = params.context && typeof params.context === 'object' && !Array.isArray(params.context)
        ? params.context as SideQuestionContext
        : undefined
      const latest = listTerminalTrajectoryRuns(this.options.env.root, live.input.sessionId, this.nativeOf(live))
        .find(run => findRun(this.options.env.root, run.id)?.trigger !== 'side-question')
      return service.start({
        sessionId: live.input.sessionId,
        parentRunId: live.controller.activeRun?.runId ?? latest?.id ?? null,
        parentSessionId: live.input.sessionId,
        accountId: live.account.id,
        model: typeof params.model === 'string' ? params.model : live.input.model ?? null,
        effort: typeof params.effort === 'string' ? params.effort as Effort : undefined,
        cwd: live.input.cwd,
        caller: live.caller,
        question: params.question,
        context
      })
    }
    if (typeof params.runId !== 'string') throw invalid('A side-question run id is required.')
    if (call === 'terminal.sideQuestions.read') {
      const afterSequence = params.afterSequence === undefined ? -1 : params.afterSequence
      if (typeof afterSequence !== 'number') throw invalid('A side-question event sequence is required.')
      return service.read(params.runId, live.input.sessionId, afterSequence)
    }
    if (call === 'terminal.sideQuestions.interrupt') return service.interrupt(params.runId, live.input.sessionId)
    throw new HarnessError('unknown_method', `Unknown call ${call}.`)
  }

  /** The only terminal frontend: the Bun-run OpenTUI application. */
  private frontendCommand(): { program: string; argsPrefix: string[] } {
    return {
      program: process.env.XINGULAR_HARNESS_BUN || 'bun',
      // Solid must resolve to its client build for OpenTUI's effects, wherever it is imported.
      argsPrefix: ['--conditions=browser', this.assets.openTui]
    }
  }

  /**
   * Prepares an OpenTUI terminal session and returns what to spawn. The caller must report the
   * process's end with `dispose`, also when it never starts.
   */
  async prepare(input: TerminalPrepareInput): Promise<TerminalLaunch> {
    input = structuredClone(input)
    const { env, accounts, apps, bus } = this.options
    const { root } = env
    if (!input?.sessionId || !input.cwd || !input.sessionFolder) throw invalid('A terminal session needs an id, a working folder, and its own folder.')
    const carried = input.attach ? this.detachedClients.get(input.sessionId) ?? null : null
    if (input.attach) {
      if (!carried) throw new HarnessError('not_found', 'There is no detached terminal session with this id.')
      if (carried.info.cwd !== input.cwd || carried.info.sessionFolder !== input.sessionFolder || (input.accountId && input.accountId !== carried.info.accountId)) {
        throw invalid('Reattach a terminal session in its own folder, on its own account.')
      }
      this.detachedClients.delete(input.sessionId)
      carried.stop()
      input.accountId = carried.info.accountId
      input.nativeSessionId = carried.client.sessionFile ?? input.nativeSessionId ?? null
    }
    await this.dispose(input.sessionId)
    const sessionId = input.sessionId
    let acquiredWorktreeId: string | null = null
    let account: Account | null = null
    let accountStarted = false
    let token: string | null = null
    try {
      const worktreeId = input.run?.worktreeId ?? null
      const worktreePath = worktreeId ? this.options.worktrees?.pathOf(worktreeId) ?? null : null
      if (worktreeId && worktreePath) {
        await this.options.worktrees!.acquire(worktreeId, sessionId)
        acquiredWorktreeId = worktreeId
        this.worktreeLeases.set(sessionId, worktreeId)
        input.cwd = worktreePath
      }
      const command = this.frontendCommand()
      // A pinned account is used as it is; it is never exchanged for another one.
      const preparedAccount = input.accountId ? accounts.find(input.accountId) : accounts.resolve(null, null)
      account = preparedAccount
      const launch = launchEnv(accounts.dir, preparedAccount)
      const loading = (await this.options.plugins?.loading({ cwd: input.cwd, agentDir: configDir(accounts.dir, preparedAccount), install: true, caller: { projectId: input.projectId ?? null } })) ?? null
      await this.socket.listen()
      await accounts.terminalBegin(preparedAccount)
      accountStarted = true

      const caller: CallerContext = { sessionId, projectId: input.projectId ?? null, actor: 'Code', surface: 'cli' }
      const broker = input.connections === false ? null : apps.grant({ sessionId, runId: null, caller, readOnly: !!input.readOnly, depth: 0 })
      // The session keeps these instructions; each of its runs records a copy, and a memory
      // block that changes later is sent along as a note.
      const variant = input.variant ? materialise(root, input.variant, { trust: this.options.trust ?? null }) : null
      const browser = new BrowserControl({ root, cwd: input.cwd, pinned: variant,
        writable: Boolean(input.variant && !('dir' in input.variant)), apps, hub: this.options.hub,
        plugins: () => this.options.pluginControl?.list({ cwd: input.cwd, accountId: preparedAccount.id, projectId: input.projectId ?? null }) ?? Promise.resolve([]) })
      if (variant) this.variantDirs.set(sessionId, variant.dir)
      this.packageProfiles.set(sessionId, loading?.profilePaths ?? [])
      const worldTools = await this.worldToolNames(input, preparedAccount)
      const ownTools = await this.ownToolNames(input, preparedAccount)
      const listed = await this.options.pluginControl?.list({ cwd: input.cwd, accountId: preparedAccount.id, projectId: input.projectId ?? null }) ?? []
      const builtinContributions = listed.flatMap(plugin => plugin.contributions.filter(item => item.state === 'on').map(item => item.id))
      this.builtinContributions.set(sessionId, builtinContributions)
      this.discoveredSkills.set(sessionId, loading?.skillPaths ?? [])
      const launchTools = [...new Set([...(input.launch?.tools ?? []), TODO_WRITE, NEXT_STEPS, SESSION_NAME, ...ownTools, ...(broker ? apps.toolNames : []), ...worldTools])]
      // The profiles replace the variant's own subagent list, which they include.
      const profiles = this.options.subagents && input.subagents !== null ? profileSection(root, input.cwd, variant?.dir ?? null, false, undefined, loading?.profilePaths ?? []) : null
      const launchSections = profiles ? [...(input.launch?.sections ?? []).filter((section) => section.id !== profiles.id), profiles] : input.launch?.sections
      // A terminal is a person's own session: the same standard sections a host's session has.
      const standard = input.launch?.standard === null ? null : input.launch?.standard ?? { cwd: input.cwd }
      const pack = compile(env, caller, { ...input.launch, builtinContributions, model: input.model ?? input.launch?.model ?? null, standard, sections: launchSections, tools: launchTools }, variant && profiles ? { ...variant, sections: variant.sections.filter((section) => section.id !== profiles.id) } : variant)
      record(root, pack)
      mkdirSync(this.historyDir(input), { recursive: true })
      saveForSession(input.sessionFolder, pack)

      const live: Live = {
        input,
        variant,
        account: preparedAccount,
        broker,
        caller,
        token: '',
        controller: new TerminalController({
          sessionId,
          nativeSessionId: input.nativeSessionId ?? null,
          begin: ({ reservedRunId, text, model, effort, plan, historyId }) => this.begin(live, reservedRunId, text, { model, effort, plan, historyId }),
          afterBegin: (run, text) => this.snapshotTurn(live, run, text),
          beforeSettle: async run => {
            if (this.nativePlanTurns.has(run)) recordPlanOutcome(this.options.env.root, run.runId)
            await recordTurnEnd(this.options.env.root, run.runId)
          },
          hydrate: (owners) => this.hydrateMonitor(live, owners),
          policy: (run, tool, args) => this.decide(live, run, tool, args),
          workspaceRoot: run => {
            const record = loadRun(this.options.env.root, run.runId)
            return record.workspaceRoot ?? resolveWorkspaceRoot(record.workingDirectory ?? live.input.cwd)
          },
          workspaceEscape: (run, tool, args, reason) => this.workspaceEscape(live, run, tool, args, reason),
          workspaceBoundaryBypass: (run, tool, args) => this.workspaceBoundaryBypass(live, run, tool, args),
          allowToolGlobally: target => { this.options.approvals.allowTool('pi', target) },
          allowOutside: () => { this.options.approvals.setOutsideWorkspace(true) },
          native: (nativeSessionId) => bus.emit({ type: 'terminal.native', sessionId, nativeSessionId }),
          telemetry: (event) => bus.emit({ type: 'terminal.telemetry', sessionId, event }),
          interrupt: (runId, stop) => this.options.runs.interrupt(runId, stop),
          resolveApproval: (runId, id, decision) => this.options.runs.resolveApproval(runId, id, decision),
          answerQuestion: (runId, id, answer) => this.options.runs.answerQuestion(runId, id, answer),
          answerQuestions: (runId, batchId, answers) => this.options.runs.answerQuestions(runId, batchId, answers)
        })
      }
      if (carried) this.clients.set(sessionId, carried.client)
      token = this.socket.issue({
        sessionId,
        caller: () => ({ ...caller, runId: live.controller.activeRun?.runId ?? null }),
        broker,
        terminal: { accept: (event, data) => live.controller.accept(event, data), disconnected: () => live.controller.disconnected(), control: async (call, params) => {
          // A library skill cannot take a name another plugin already offers, or its switch would name the wrong copy.
          const assertSkillNameFree = async (name: string): Promise<void> => {
            if (!this.options.pluginControl) return
            const current = await this.options.pluginControl.list({ cwd: input.cwd, accountId: preparedAccount.id, projectId: input.projectId ?? null })
            const owner = current.find(plugin => plugin.contributions.some(entry => entry.kind === 'skill' && entry.name === name))?.title
            if (owner) throw invalid(`A skill named “${name}” already comes from ${owner}. Choose another name.`)
          }
          if (call === 'terminal.workSlice.settings.get') return this.workSliceSettings.read()
          if (call === 'terminal.workSlice.settings.update') return this.workSliceSettings.update(params.maxCompactions)
          if (call === 'terminal.presence') {
            const presence = this.options.presence
            if (!presence) throw invalid('Agent effects are unavailable in this host.')
            return { config: presence.config(), cue: this.latestCue(sessionId) }
          }
          if (call === 'terminal.presence.configure') return this.options.presence?.configure(params) ?? Promise.reject(invalid('Agent effects are unavailable in this host.'))
          if (call === 'terminal.browser.config') {
            const world = this.options.world
            if (!world) throw invalid('Browser settings are unavailable in this host.')
            const config = world.browserConfig()
            return { backend: config.backend, allowPrivate: config.allowPrivate }
          }
          if (call === 'terminal.browser.configure') {
            const world = this.options.world
            if (!world) throw invalid('Browser settings are unavailable in this host.')
            const change: { backend?: 'isolated' | 'brave'; allowPrivate?: boolean } = {}
            if ('allowPrivate' in params) {
              if (typeof params.allowPrivate !== 'boolean') throw invalid('allowPrivate must be a boolean.')
              change.allowPrivate = params.allowPrivate
            }
            if ('backend' in params) {
              if (params.backend !== 'isolated' && params.backend !== 'brave') throw invalid('backend must be isolated or brave.')
              change.backend = params.backend
            }
            if (!Object.keys(change).length) throw invalid('Set a browser backend or allowPrivate value.')
            const config = await world.configureBrowser(change)
            return { backend: config.backend, allowPrivate: config.allowPrivate }
          }
          if (call === 'terminal.update.status') return checkForUpdate({ version: PACKAGE_VERSION, stateDir: this.options.stateDir, packageRoot: findPackageRoot(), fresh: params.fresh === true })
          if (call === 'terminal.desktop.status') return desktopStatus({ stateDir: this.options.stateDir })
          if (call === 'terminal.desktop.approve') {
            if (!isBundleId(params.bundleId)) throw invalid('An app is named by its bundle id.')
            const never = neverAllowed(params.bundleId)
            if (never) throw invalid(`That app cannot be approved: ${never}.`)
            return { approvedApps: approveApp(this.options.stateDir, { bundleId: params.bundleId, name: typeof params.name === 'string' && params.name.trim() ? params.name.trim() : params.bundleId }).approvedApps }
          }
          if (call === 'terminal.desktop.setAlwaysAllow') {
            if (typeof params.enabled !== 'boolean') throw invalid('enabled must be a boolean.')
            const config = setAlwaysAllow(this.options.stateDir, params.enabled)
            return { approvedApps: config.approvedApps, alwaysAllow: config.alwaysAllow }
          }
          if (call === 'terminal.desktop.revoke') {
            if (!isBundleId(params.bundleId)) throw invalid('An app is named by its bundle id.')
            return { approvedApps: revokeApp(this.options.stateDir, params.bundleId).approvedApps }
          }
          if (call === 'terminal.google.status') return this.options.apps.google.status()
          if (call === 'terminal.google.saveClient') {
            return this.options.apps.google.saveUserClient({
              clientId: typeof params.clientId === 'string' ? params.clientId : undefined,
              clientSecret: typeof params.clientSecret === 'string' ? params.clientSecret : undefined,
              json: typeof params.json === 'string' ? params.json : undefined
            })
          }
          if (call === 'terminal.google.clearClient') return this.options.apps.google.clearUserClient()
          if (call === 'terminal.google.signIn') return this.options.apps.google.signIn()
          if (call === 'terminal.google.signOut') return this.options.apps.google.signOut()
          if (call === 'terminal.google.test') return this.options.apps.google.test()
          if (call === 'terminal.browser.extension.status') {
            const world = this.options.world
            if (!world) throw invalid('Browser settings are unavailable in this host.')
            return world.browserExtensionStatus()
          }
          if (call === 'terminal.browser.extension.start') {
            const world = this.options.world
            if (!world) throw invalid('Browser settings are unavailable in this host.')
            return world.browserExtensionStart()
          }
          if (call === 'terminal.browser.extension.stop') {
            const world = this.options.world
            if (!world) throw invalid('Browser settings are unavailable in this host.')
            return world.browserExtensionStop()
          }
          if (call === 'terminal.browser.snapshot') return browser.snapshot(params.refresh === true)
          if (call === 'terminal.browser.read') {
            if (typeof params.id !== 'string') throw invalid('A resource id is required.')
            return browser.read(params.id, params.latest === true)
          }
          if (call === 'terminal.browser.createComponent') {
            if (typeof params.kind !== 'string' || typeof params.name !== 'string') throw invalid('A component kind and name are required.')
            if (params.kind === 'skills') await assertSkillNameFree(componentLibrary.componentSlug(params.name))
            componentLibrary.create(this.options.env.root, params.kind as componentLibrary.ComponentKind, params.name)
            bus.emit({ type: 'plugins.changed' })
            return {}
          }
          if (call === 'terminal.browser.importDocument') {
            if (typeof params.path !== 'string' || (params.kind !== 'prompts' && params.kind !== 'rules')) throw invalid('A Markdown file and component kind are required.')
            browser.importDocument(params.path, params.kind)
            bus.emit({ type: 'plugins.changed' })
            return {}
          }
          if (call === 'terminal.browser.importSkill') {
            if (typeof params.path !== 'string' || !params.path.trim()) throw invalid('A skill folder is required.')
            await assertSkillNameFree(componentLibrary.skillFolderOf(resolve(input.cwd, params.path)).name)
            browser.importSkill(params.path)
            bus.emit({ type: 'plugins.changed' })
            return {}
          }
          if (call === 'terminal.browser.removeComponent') {
            if (typeof params.id !== 'string') throw invalid('A library item is required.')
            const id = params.id
            browser.removeComponent(id, typeof params.hash === 'string' ? params.hash : null)
            if (id.startsWith('skills/')) await this.options.pluginControl?.forgetSkill?.(id.slice('skills/'.length))
            bus.emit({ type: 'plugins.changed' })
            return {}
          }
          if (call === 'terminal.browser.validateComponent') {
            if (typeof params.id !== 'string') throw invalid('A library item is required.')
            return browser.validateComponent(params.id)
          }
          if (call.startsWith('terminal.browser.connections.')) return browser.connection(call.slice('terminal.browser.connections.'.length), params)
          if (call === 'terminal.browser.hubPreview') {
            if (!this.options.hub || typeof params.id !== 'string' || typeof params.version !== 'string') throw invalid('A catalog entry and version are required.')
            return this.options.hub.preview(params.id, params.version, typeof params.offset === 'number' ? params.offset : 0)
          }
          if (call === 'terminal.browser.hubDocument') {
            if (!this.options.hub || typeof params.id !== 'string' || typeof params.version !== 'string') throw invalid('An installed document and version are required.')
            return this.options.hub.readDocument(params.id, params.version)
          }
          if (call.startsWith('terminal.doctor.')) {
            const doctor = this.options.doctor
            if (!doctor) throw invalid('Diagnostics are unavailable in this host.')
            if (call === 'terminal.doctor.start') {
              const model = typeof params.model === 'string' ? params.model : live.input.model ?? null
              const tools = [...new Set([
                ...(Array.isArray(params.tools) ? params.tools.filter((name): name is string => typeof name === 'string') : []),
                ...await this.worldToolNames(live.input, live.account)
              ])]
              const variantDir = this.variantDirs.get(sessionId)
              const report = doctor.start({
                context: { caller: live.caller, cwd: live.input.cwd, accountId: live.account.id, model, tools,
                  variant: variantDir ? { dir: variantDir, scope: live.input.variant?.scope } : null },
                mode: params.mode === 'live' ? 'live' : 'local',
                checks: Array.isArray(params.checks) ? params.checks.filter((id): id is string => typeof id === 'string') : [],
                confirmed: params.confirmed === true
              })
              this.diagnosticOwners.set(report.id, sessionId)
              return report
            }
            const id = typeof params.id === 'string' ? params.id : ''
            if (this.diagnosticOwners.get(id) !== sessionId) throw invalid('This diagnostic job belongs to another terminal.')
            if (call === 'terminal.doctor.read') return doctor.read(id)
            if (call === 'terminal.doctor.cancel') return doctor.cancel(id)
            throw invalid('Unknown diagnostic operation.')
          }
          if (call.startsWith('terminal.live.')) return this.liveTerminal(live).call(call, params)
          if (call.startsWith('terminal.agents.')) return this.agentsCall(live, call, params)
          if (call.startsWith('terminal.subagents.')) return this.subagentsCall(live, call, params)
          if (call.startsWith('terminal.monitors.')) return this.monitorsCall(live, call, params)
          if (call.startsWith('terminal.sideQuestions.')) return this.sideQuestionCall(live, call, params)
          if (call.startsWith('terminal.worktrees.')) return this.worktreesCall(live, call, params)
          if (call === 'terminal.logs.info') return harnessLogInfo(this.options.stateDir)
          if (call === 'terminal.logs.read') {
            const { snapshotSize, offset } = params
            if (typeof snapshotSize !== 'number' || !Number.isSafeInteger(snapshotSize) || snapshotSize < 0 || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset >= snapshotSize) {
              throw invalid('A valid diagnostics snapshot size and byte offset are required.')
            }
            const current = harnessLogInfo(this.options.stateDir).size
            if (current === null || snapshotSize > current) throw invalid('The diagnostics snapshot is no longer available.')
            return readHarnessLogChunk(this.options.stateDir, snapshotSize, offset)
          }
          if (['terminal.variant.switch', 'terminal.variant.reset', 'terminal.space.fork', 'terminal.variant.restore', 'terminal.variant.tag', 'terminal.variant.untag', 'terminal.variant.revert', 'terminal.refine.prepare', 'terminal.refine.start', 'terminal.refine.adopt', 'terminal.refine.recoverLegacy'].includes(call)) {
            const plugins = await this.pluginsCall(live.input.sessionId, 'plugins.list', {}, true) as { id: string; contributions: { kind: string; name: string; state: string }[] }[]
            const management = plugins.find(plugin => plugin.id === 'variant-management')
            if (!management?.contributions.some(item => item.kind === 'command' && item.name === 'manage' && item.state === 'on')) {
              throw invalid('Variant management is disabled or unavailable; enable its plugin before making changes.')
            }
          }
          if (call === 'terminal.space.agents' || call === 'terminal.space.fork') {
            const space = normalizeSpaceId(live.input.run?.preset ?? live.input.variant?.scope) ?? variantStore.spaceOf(root, live.input.variant?.scope)
            if (!space) throw invalid('This terminal is not in a space.')
            if (call === 'terminal.space.agents') return variantStore.agentsOf(root, space, PRESETS[space].defaultAgent)
            const agent = variantStore.fork(root, space, live.input.variant?.scope ?? space, typeof params.name === 'string' ? params.name : '')
            this.options.bus?.emit({ type: 'variants.changed', scope: agent.scope })
            return agent
          }
          if (call === 'terminal.space.state' || call === 'terminal.space.switch') {
            const current: string = live.input.run?.preset ?? normalizeSpaceId(live.input.variant?.scope) ?? DEFAULT_TUI_PRESET
            const space = call === 'terminal.space.switch' ? normalizeSpaceId(typeof params.space === 'string' ? params.space : null) : normalizeSpaceId(current)
            if (!space) throw invalid('Use chat, code or bench.')
            if (!variantStore.head(root, space)) variantStore.seed(root, space, seedVariant(root, { agentId: space }), `Initial ${space} agent`)
            const id = foundationId(space)
            const build = `${id.release} · ${id.defaults.slice(0, 8)} · ${variantStore.head(root, space)!.fingerprint.slice(0, 8)}`
            const label = PRESETS[space].label
            if (call === 'terminal.space.state') return { preset: space, label, build, spaces: SPACE_IDS.map((sid) => PRESETS[sid]) }
            if (normalizeSpaceId(current) === space && live.input.variant?.scope === space) return { preset: space, label, build, switching: false }
            this.relaunches.set(sessionId, { accountId: live.account.id, nativeSessionId: this.historyFileOf(live), preset: space })
            return { preset: space, label, build, switching: true }
          }
          if (call === 'terminal.preset.state') {
            const currentPreset: PresetId = live.input.run?.preset ?? (isPresetId(live.input.variant?.scope) ? live.input.variant.scope : DEFAULT_TUI_PRESET)
            return { preset: currentPreset, presets: PRESET_IDS.map((id) => PRESETS[id]) }
          }
          if (call === 'terminal.preset.inspect') {
            const inspect = this.options.presetInspect
            if (!inspect) throw new HarnessError('unknown_method', `Unknown call ${call}.`)
            const current: PresetId = live.input.run?.preset ?? (isPresetId(live.input.variant?.scope) ? live.input.variant.scope : DEFAULT_TUI_PRESET)
            return inspect({ preset: typeof params.preset === 'string' ? params.preset : current, cwd: live.input.cwd, accountId: live.account.id, projectId: live.input.projectId ?? null, model: live.input.model ?? null })
          }
          if (call === 'terminal.preset.switch') {
            const target = parseSelectablePresetId(params.preset)
            if (!variantStore.head(root, target)) {
              variantStore.seed(root, target, seedVariant(root, { agentId: target }), `Initial ${target} preset variant`)
            }
            const currentPreset: PresetId = live.input.run?.preset ?? (isPresetId(live.input.variant?.scope) ? live.input.variant.scope : DEFAULT_TUI_PRESET)
            if (currentPreset === target && live.input.variant?.scope === target) return { preset: target, switching: false }
            this.relaunches.set(sessionId, { accountId: live.account.id, nativeSessionId: this.historyFileOf(live), preset: target })
            return { preset: target, switching: true }
          }
          if (call.startsWith('terminal.variant.')) return variantCall(this.variantContext(live), call, params)
          if (call.startsWith('terminal.refine.')) return refineCall(this.variantContext(live), call, params)
          if (call.startsWith('terminal.components.')) return this.componentsCall(live, call, params)
          if (call.startsWith('terminal.trajectory.')) return this.trajectoryCall(live, call, params)
          if (call === 'terminal.nextSteps.dismiss') {
            if (typeof params.runId !== 'string' || typeof params.offerId !== 'string') throw invalid('A run and offer id are required.')
            return this.options.runs.dismissNextSteps({ sessionId, runId: params.runId, offerId: params.offerId })
          }
          if (call === 'terminal.turn.footer') {
            // The plan and changes belong to the last reply; an unsuperseded offer can be older.
            if (live.controller.state().active || this.options.runs.activeForSession(sessionId)) return { runId: null }
            const runId = live.controller.lastRun
            const record = runId ? findRun(root, runId) : null
            if (record && isActiveStatus(record.status)) return { runId: null }
            const offerRun = currentNextSteps(root, sessionId)
            const title = record?.planFile ? planTitle(join(record.workingDirectory ?? live.input.cwd, record.planFile.path)) : null
            return {
              runId: record?.id ?? offerRun?.id ?? null,
              ...(record?.planOutcome ? { planOutcome: record.planOutcome } : {}),
              ...(record?.planFile ? { planFile: { ...record.planFile, absolutePath: join(record.workingDirectory ?? live.input.cwd, record.planFile.path), title } } : {}),
              ...(record?.changeSummary ? { changeSummary: record.changeSummary } : {}),
              ...(offerRun?.nextSteps?.length ? { nextSteps: offerRun.nextSteps } : {}),
              ...(offerRun?.nextStepsOffer ? { nextStepsOffer: offerRun.nextStepsOffer, offerRunId: offerRun.id } : {})
            }
          }
          if (call === 'terminal.changes.status' || call === 'terminal.changes.diff') {
            const context = { root: this.options.env.root, baseRefOf: async (repo: string) => (await this.options.worktrees?.list().catch(() => []) ?? []).find(entry => entry.path === repo)?.baseRef ?? null }
            const scope = params.scope === 'turn' ? (live.controller.lastRun ? { turn: live.controller.lastRun } : 'uncommitted') : parseScope(params.scope)
            if (call === 'terminal.changes.status') return changesStatus(context, live.input.cwd, scope, Array.isArray(params.paths) ? params.paths as string[] : undefined)
            return changesDiff(context, live.input.cwd, scope, String(params.path ?? ''))
          }
          if (call.startsWith('terminal.files.')) {
            const method = filesMethods(() => this.options.env.root)[call.slice('terminal.'.length)]
            if (!method) throw invalid(`Unknown files method ${call}.`)
            return method(params)
          }
          if (call.startsWith('terminal.cases.')) {
            const method = caseMethods(() => this.options.env.root)[call.slice('terminal.'.length)]
            if (!method) throw invalid(`Unknown case method ${call}.`)
            return method(params)
          }
          if (call.startsWith('terminal.artifacts.share.')) {
            const sharing = this.options.artifactSharing
            const method = sharing ? artifactShareMethods(() => sharing)[call.slice('terminal.'.length)] : undefined
            if (!method) throw invalid('Sharing is not available here.')
            return method(params)
          }
          if (call.startsWith('terminal.artifacts.')) {
            const store = this.options.artifacts
            const method = store ? artifactMethods(() => store)[call.slice('terminal.'.length)] : undefined
            if (!method) throw invalid(`Unknown artifact method ${call}.`)
            return method(params)
          }
          if (call === 'terminal.todo') return latestTerminalTodo(this.options.env.root, live.input.sessionId, this.nativeOf(live))
          if (call === 'terminal.permissions.get') {
            const policy = this.options.approvals.read()
            return { full: this.options.approvals.isAuto('pi'), globalTools: policy.globalTools.pi ?? [], ...(policy.outsideWorkspace ? { outsideWorkspace: true } : {}) }
          }
          if (call === 'terminal.permissions.setFull') {
            if (typeof params.enabled !== 'boolean') throw invalid('A boolean permission state is required.')
            return { full: this.options.approvals.setAuto('pi', params.enabled).auto.pi === true }
          }
          if (call === 'terminal.permissions.setTool') {
            if (typeof params.tool !== 'string' || !params.tool.trim() || typeof params.allowed !== 'boolean') throw invalid('A tool name and boolean permission state are required.')
            if (params.tool === 'permission:outside-workspace') {
              this.options.approvals.setOutsideWorkspace(params.allowed)
              return { globalTools: this.options.approvals.read().globalTools.pi ?? [] }
            }
            const policy = params.allowed
              ? this.options.approvals.allowTool('pi', params.tool)
              : this.options.approvals.revokeTool('pi', params.tool)
            return { globalTools: policy.globalTools.pi ?? [] }
          }
          if (call.startsWith('terminal.sessions.')) return this.sessionsCall(call, params)
          if (call.startsWith('terminal.usage.')) return this.usageCall(live, call, params)
          if (call === 'terminal.context') return this.contextCall(live, params)
          if (call === 'terminal.sessionShare.grant') {
            if (!this.options.sessionSharing) throw new HarnessError('host_unavailable', 'Local session sharing is unavailable.')
            return this.options.sessionSharing.grant(live.input.sessionId)
          }
          if (call === 'terminal.sessionShare.stop') {
            if (!this.options.sessionSharing) throw new HarnessError('host_unavailable', 'Local session sharing is unavailable.')
            if (typeof params.id !== 'string') throw invalid('A grant id is required.')
            return this.options.sessionSharing.stopForSession(params.id, live.input.sessionId)
          }
          if (call.startsWith('terminal.remoteControl.')) return this.remoteCall(live, call, params)
          if (call !== 'terminal.resources') return this.controlFor(live)(call, params)
          const current = await this.options.plugins?.loading({ cwd: input.cwd, agentDir: configDir(accounts.dir, preparedAccount), install: false, caller: { projectId: input.projectId ?? null } }) ?? null
          const currentVariant = variant ? materialise(root, { dir: variant.dir, scope: variant.scope }, { trust: this.options.trust ?? null }) : null
          const currentPlugins = await this.options.pluginControl?.list({ cwd: input.cwd, accountId: preparedAccount.id, projectId: input.projectId ?? null }) ?? []
          const currentBuiltins = currentPlugins.flatMap(plugin => plugin.contributions.filter(item => item.state === 'on').map(item => item.id))
          if (JSON.stringify(defaultSkillPaths(variant?.dir, currentBuiltins)) !== JSON.stringify(defaultSkillPaths(variant?.dir, builtinContributions)) || resourceIdentity(current) !== resourceIdentity(loading) || (variant && (currentVariant?.fingerprint !== variant.fingerprint || JSON.stringify(currentVariant.extensionPaths) !== JSON.stringify(variant.extensionPaths)))) {
            throw new HarnessError('terminal_resources_changed', 'Trusted resources changed since this terminal was prepared. Review /plugins and reopen the terminal to load the new selection.')
          }
          const resourceOwners = (current?.found ?? []).filter(item => item.packageRoot && (item.kind === 'prompt' && current?.promptPaths.includes(item.path) || item.kind === 'extension' && current?.extensionPaths.includes(item.path)))
          return resourceOwners.length ? { resourceOwners } : {}
        } }
      })
      live.token = token
      this.sessions.set(sessionId, live)

      const args = [...command.argsPrefix, '--append-system-prompt', render(env, pack)]
      if (input.model) args.push('--model', input.model)
      {
        // Pi's own discovery is off: the terminal loads what the harness found and nothing else.
        args.push('--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes')
        // The pi command's own extensions are not loaded: a host's session cannot have them (PROP-0039).
        for (const path of [...(loading?.extensionPaths ?? []), ...(variant?.extensionPaths ?? [])]) args.push('--extension', path)
        for (const path of [...(variant?.skillPaths ?? []), ...defaultSkillPaths(variant?.dir, builtinContributions), ...(loading?.skillPaths ?? [])]) args.push('--skill', path)
        for (const path of loading?.promptPaths ?? []) args.push('--prompt-template', path)
        for (const path of loading?.themePaths ?? []) args.push('--theme', path)
      }
      // Last, so its gate sees a tool call as every other extension left it.
      args.push('--extension', this.assets.piExtension, '--session-dir', this.historyDir(input))
      if (input.nativeSessionId) args.push('--session', input.nativeSessionId)
      return {
        program: command.program,
        args,
        env: {
          ...launch,
          // On macOS ⌘+click is the terminal's own gesture on an OSC 8 link, so the renderer must
          // emit them even when it cannot detect support. Elsewhere the Harness opens on Ctrl+click.
          ...(process.platform === 'darwin' ? { FORCE_HYPERLINK: '1' } : {}),
          XINGULAR_HARNESS_NAME: env.productName,
          ...(process.platform === 'win32' ? { XINGULAR_HARNESS_NODE: this.assets.node, XINGULAR_HARNESS_CLI: this.assets.cli } : {}),
          ...prependSearchPath(this.ensureCommands(), searchPath()),
          [SOCKET_ENV]: this.socket.path,
          [TOKEN_ENV]: token
        },
        accountId: preparedAccount.id,
        nativeSessionId: input.nativeSessionId ?? null
      }
    } catch (error) {
      if (token) this.socket.revoke(token)
      this.sessions.delete(sessionId)
      this.variantDirs.delete(sessionId)
      this.builtinContributions.delete(sessionId)
      this.discoveredSkills.delete(sessionId)
      this.packageProfiles.delete(sessionId)
      this.worldNames.delete(sessionId)
      if (this.worktreeLeases.get(sessionId) === acquiredWorktreeId) this.worktreeLeases.delete(sessionId)
      apps.revokeSession(sessionId)
      if (accountStarted && account) await accounts.terminalEnd(account).catch(() => undefined)
      if (acquiredWorktreeId) await this.options.worktrees?.release(acquiredWorktreeId, sessionId).catch(() => undefined)
      // A reattach that failed leaves the reply running without a window, as before.
      if (carried) {
        if (this.clients.get(sessionId) === carried.client) this.clients.delete(sessionId)
        const stop = carried.client.onSettled(() => {
          if (this.detachedClients.get(sessionId)?.client !== carried.client) return
          this.detachedClients.delete(sessionId)
          stop()
          void this.options.remotes.end(sessionId)
          void carried.client.dispose().catch(() => undefined)
        })
        this.detachedClients.set(sessionId, { client: carried.client, info: carried.info, stop })
      }
      throw error
    }
  }

  /**
   * Hands the terminal an instruction as a new run. Resolves once the native session has taken it.
   * A context note travels with it as hidden context for that run, never as the person's message.
   */
  async send(input: { sessionId: string; runId?: string | null; text: string; context?: string | null }): Promise<{ runId: string }> {
    const { env } = this.options
    const { root } = env
    if (!input.text?.trim()) throw invalid('Message is empty.')
    const context = followUpContext(input.context)
    const live = this.live(input.sessionId)
    const client = this.clients.get(input.sessionId)
    if (this.options.runs.activeForSession(input.sessionId) || live.controller.state().active || client?.activeRun) throw new HarnessError('session_busy', 'This session is still working.')
    // A client terminal runs no Pi of its own, so no native handshake will ever arrive (ADR-0083, INV-TUI-8):
    // the reply is a run of the live session, which records itself.
    if (client) {
      const result = context ? await client.send(input.text, context) : await client.send(input.text)
      if (!('runId' in result)) throw new HarnessError('session_busy', 'This session is still working.')
      return { runId: result.runId }
    }
    const runId = input.runId || newId()
    if (findRun(root, runId)) throw invalid('This run already exists.')
    saveRun(root, this.runRecord(live, runId, input.text))
    copyToRun(root, live.input.sessionFolder, runId)
    try {
      await live.controller.send(runId, input.text, context)
    } catch (error) {
      updateRun(root, runId, (run) => {
        if (!isActiveStatus(run.status)) return
        run.status = 'failed'
        run.endedAt = now()
      })
      throw error
    }
    return { runId }
  }

  /** What the person typed into the terminal. */
  input(sessionId: string, data: string): void {
    this.sessions.get(sessionId)?.controller.onInput(data)
  }

  state(sessionId: string): { ready: boolean; dirty: boolean; active: boolean } {
    return this.live(sessionId).controller.state()
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId)
  }

  cwd(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.input.cwd ?? null
  }

  /** Terminal sessions prepared and not yet disposed: the windows (and detached replies) this harness serves. */
  windowCount(): number {
    return this.sessions.size
  }

  private remote(live: Live): RemoteControl {
    return this.options.remotes.open(live.input.sessionId, 'terminal', live, () => this.remotePort(live))
  }

  /**
   * What a paired phone reaches: this session's own runs and the same send, interrupt and
   * decision calls the terminal makes (INV-RC-3).
   */
  private remotePort(live: Live): RemoteSessionPort {
    const { root } = this.options.env
    const sessionId = live.input.sessionId
    const own = new Map<string, boolean>()
    const isOwn = (runId: string): boolean => {
      let known = own.get(runId)
      if (known === undefined) {
        const record = findRun(root, runId)
        known = !!record && !record.relation && record.trigger !== 'side-question'
        if (own.size > 1000) own.clear()
        if (record) own.set(runId, known)
      }
      return known
    }
    return {
      sessionId,
      title: () => basename(live.input.cwd) || this.options.env.productName,
      send: (text, context) => {
        const client = this.clients.get(sessionId)
        if (client) {
          const sent = context ? client.send(text, context) : client.send(text)
          return sent.then((result) => ({ runId: 'runId' in result ? result.runId : client.lastRun ?? '' }))
        }
        return context ? this.send({ sessionId, text, context }) : this.send({ sessionId, text })
      },
      control: (call, params) => this.controlFor(live)(call, params) as Promise<unknown>,
      history: () => {
        const native = this.nativeOf(live)
        if (!native) return []
        const runs = listRuns(root, { sessionId })
          .filter((run) => run.nativeSessionId === native && !run.relation && run.trigger !== 'side-question')
          .slice(0, 20)
          .reverse()
        return runs.flatMap((run) => readEvents(root, run.id))
      },
      listen: (listener) => this.options.runs.listen((event) => {
        if (event.sessionId === sessionId && isOwn(event.runId)) listener(event)
      }),
      state: () => {
        const state = live.controller.state()
        return { ready: state.ready, active: state.active }
      }
    }
  }

  private async remoteCall(live: Live, call: string, params: Record<string, any>): Promise<unknown> {
    const remote = this.remote(live)
    if (call === 'terminal.remoteControl.status') return remote.status()
    if (call === 'terminal.remoteControl.status.wait') return remote.waitStatus(params.revision)
    if (call === 'terminal.remoteControl.start') {
      const choice = params.interface ?? 'auto'
      if (!['auto', 'tailscale', 'lan'].includes(choice)) throw invalid('Choose auto, tailscale or lan.')
      return remote.start(choice as RemoteInterfaceChoice)
    }
    if (call === 'terminal.remoteControl.stop') return remote.stop()
    if (call === 'terminal.remoteControl.rotate') return remote.rotate()
    if (call === 'terminal.remoteControl.confirm') {
      if (typeof params.requestId !== 'string' || typeof params.allow !== 'boolean') throw invalid('A pairing request id and a boolean choice are required.')
      return remote.confirm(params.requestId, params.allow)
    }
    throw new HarnessError('unknown_method', `Unknown terminal control ${call}.`)
  }

  /** The terminal process ended (or never started): its turn, tokens, and written credentials go with it. */
  /**
   * The native conversation a terminal's runs carry. A client terminal's runs are harness runs, which
   * record Pi's session id; an in-process terminal's record its history file (ADR-0083).
   */
  private nativeOf(live: Live): string | null {
    const client = this.clients.get(live.input.sessionId)
    return client ? client.nativeSessionId : live.controller.nativeSessionId
  }

  /** The history file a relaunch of this terminal resumes. */
  private historyFileOf(live: Live): string | null {
    const client = this.clients.get(live.input.sessionId)
    return client ? client.sessionFile : live.controller.nativeSessionId
  }

  /**
   * Where a terminal's decision and stop calls go: its controller, or, once the frontend is a client
   * of the harness, the live session's run (ADR-0083).
   */
  private controlFor(live: Live): (call: string, params: Record<string, unknown>) => Promise<unknown> | unknown {
    return (call, params) => {
      const client = this.clients.get(live.input.sessionId)
      const routed = client ? LIVE_DECISION_CALLS[call] : undefined
      return routed ? client!.call(routed, params) : live.controller.control(call, params)
    }
  }

  /** The client half of a terminal whose frontend runs no Pi of its own (ADR-0083). */
  private liveTerminal(live: Live): LiveTerminal {
    const existing = this.clients.get(live.input.sessionId)
    if (existing) return existing
    const sessions = this.options.sessionService
    if (!sessions) throw invalid('This host does not run terminal turns in the harness.')
    const { input } = live
    const client = new LiveTerminal({
      sessionId: input.sessionId,
      preset: input.run?.preset,
      root: this.options.env.root,
      accountId: live.account.id,
      cwd: input.cwd,
      sessionDir: this.historyDir(input),
      initialHistoryFile: input.nativeSessionId,
      caller: live.caller,
      // The version this terminal was prepared on stays pinned; a switch restarts the frontend (ADR-0065).
      variant: live.variant ? { dir: live.variant.dir, scope: live.variant.scope ?? undefined } as VariantChoice : null,
      launch: { ...input.launch, standard: input.launch?.standard === null ? null : input.launch?.standard ?? { cwd: input.cwd } },
      connections: input.connections !== false,
      readOnly: !!input.readOnly,
      ...(input.subagents === null ? { subagents: null } : {}),
      allowTool: (target) => { this.options.approvals.allowTool('pi', target) },
      allowOutside: () => { this.options.approvals.setOutsideWorkspace(true) },
      tools: async () => [...(input.launch?.tools ?? []), ...await this.worldToolNames(input, live.account)],
      commands: async () => {
        // The trusted extensions a turn would load, loaded only to read what they register.
        const pi = await loadPi()
        const account = this.options.accounts.context(live.account)
        const plugins = this.options.plugins
        const loader = await loadResources(pi, {
          cwd: input.cwd, account, system: '', inline: [], variantExtensions: live.variant?.extensionPaths ?? [],
          resources: { ids: [], skillPaths: [], promptPaths: [] },
          ...(plugins ? { plugins: { loading: () => plugins.loading({ cwd: input.cwd, agentDir: account.configDir, install: false, caller: { projectId: input.projectId ?? null } }), loaded: () => undefined } } : {})
        }, () => undefined)
        // A plugin that cannot load stops the window, as it stops an in-process terminal's start.
        const { errors } = loader.getExtensions()
        if (errors.length) throw new Error(errors.map((error) => `${error.path}: ${error.error}`).join('\n'))
        return registeredCommands(loader.getExtensions().extensions as never)
      }
    }, sessions, this.options.runs)
    this.clients.set(input.sessionId, client)
    return client
  }

  /**
   * The terminal's window closed. A client terminal whose reply is still running keeps it running in
   * the harness, without the window, until it settles; `prepare({ attach: true })` reconnects to it.
   * Anything else ends now, as `dispose` does.
   */
  async detach(sessionId: string): Promise<{ detached: boolean; activeRunId: string | null }> {
    const live = this.sessions.get(sessionId)
    const client = this.clients.get(sessionId)
    const activeRunId = client?.activeRun ?? null
    if (!live || !client || !activeRunId) {
      await this.dispose(sessionId)
      return { detached: false, activeRunId: null }
    }
    // The window's binding goes; the client and its live session stay, and so does a phone paired to it.
    this.clients.delete(sessionId)
    this.options.remotes.keepLive(sessionId)
    await this.dispose(sessionId, true)
    const info: DetachedTerminal = {
      sessionId, cwd: live.input.cwd, sessionFolder: live.input.sessionFolder, accountId: live.account.id,
      activeRunId, sessionFile: client.sessionFile, detachedAt: new Date().toISOString()
    }
    const stop = client.onSettled(() => {
      const entry = this.detachedClients.get(sessionId)
      if (entry?.client !== client) return
      this.detachedClients.delete(sessionId)
      entry.stop()
      void this.options.remotes.end(sessionId)
      void client.dispose().catch(() => undefined)
    })
    this.detachedClients.set(sessionId, { client, info, stop })
    return { detached: true, activeRunId }
  }

  /** Client terminals whose reply is running without a window. */
  detached(): DetachedTerminal[] {
    return [...this.detachedClients.values()].map(({ client, info }) => ({ ...info, activeRunId: client.activeRun, sessionFile: client.sessionFile }))
  }

  /** `keepRemote`: the window closed but the reply goes on, so a paired phone stays (INV-RC-5). */
  async dispose(sessionId: string, keepRemote = false): Promise<void> {
    const live = this.sessions.get(sessionId)
    if (!live) return
    const client = this.clients.get(sessionId)
    this.clients.delete(sessionId)
    await client?.dispose().catch(() => undefined)
    for (const [id, owner] of this.diagnosticOwners) if (owner === sessionId) {
      this.options.doctor?.cancel(id)
      this.diagnosticOwners.delete(id)
    }
    this.sessions.delete(sessionId)
    this.worldNames.delete(sessionId)
    this.refinements.delete(sessionId)
    if (!keepRemote) await this.options.remotes.end(sessionId)
    const worktreeId = this.worktreeLeases.get(sessionId)
    this.worktreeLeases.delete(sessionId)
    if (worktreeId) await this.options.worktrees?.release(worktreeId, sessionId).catch(() => undefined)
    void this.options.liveAnnotate?.releaseSession(sessionId).catch(() => undefined)
    void this.options.noteCapture?.release(sessionId).catch(() => undefined)
    void this.options.world?.release(sessionId).catch(() => undefined)
    live.controller.dispose()
    this.socket.revoke(live.token)
    this.options.apps.revokeSession(sessionId)
    await this.options.accounts.terminalEnd(live.account).catch((error) => log('terminal credentials', error instanceof Error ? error.message : String(error)))
  }

  async close(): Promise<void> {
    const detached = [...this.detachedClients.values()]
    this.detachedClients.clear()
    await Promise.allSettled(detached.map(({ client, info, stop }) => { stop(); return Promise.all([this.options.remotes.end(info.sessionId), client.dispose()]) }))
    await Promise.allSettled([...this.sessions.keys()].map((sessionId) => this.dispose(sessionId)))
    await this.socket.close()
  }
}
