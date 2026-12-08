// Starting a session turn: the account, the run record, the compiled prompt, the tools and
// their gate, then Pi. Everything before Pi answers is synchronous with the caller; the reply
// itself streams as run events.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

import type { Accounts } from '../accounts/accounts'
import { log } from '../core/bus'
import type { HarnessEnv } from '../core/env'
import { HarnessError, invalid } from '../core/errors'
import { formatBashCommandForApproval } from '../core/workspaceBashTool'
import { capabilitySet as parseCapabilitySet, freezeRun } from '../capabilities/runSnapshot'
import type { CapabilitySet } from '../capabilities/types'
import { now, writeJson } from '../core/fs'
import { resolveWorkspaceRoot, verifyWorkspaceRoot } from '../core/workspace'
import { takeChars } from '../core/text'
import type { CallerContext } from '../core/caller'
import type { Plugins } from '../plugins/plugins'
import { BUILTIN_PLUGIN_REGISTRY } from '../plugins/builtin'
import { sessionLaunch, type Launch } from '../prompt/compile'
import * as attachments from '../plugins/attachments'
import { FIRST_PARTY_PLUGINS, firstPartyExtensions, type InlineExtension } from '../plugins/firstParty'
import { imagePruning } from '../world/images'
import { materialiseResolved, resolve as resolveVariant, type VariantChoice, type Materialised, type Resolved } from '../variant/materialise'
import { recordTurnEnd } from '../changes/turn'
import { recordPlanOutcome } from './planOutcome'
import { PlanReads, excludePlanningFolder, forbiddenPlanningRoots, planWriteRefusal, planningFileOf } from './planningFolder'
import { parseReviewComments, withReviewComments } from '../changes/reviewComments'
import { snapshotWorkingTree } from '../worktrees/snapshot'
import type { VariantTrust } from '../variant/trust'
import { ASK_USER } from '../tools/askUser'
import { REQUEST_CAPABILITY, type CapabilityRequestPort } from '../tools/requestCapability'
import { REQUEST_CONNECTION } from '../tools/requestConnection'
import type { CapabilityRequests } from '../plugins/capabilityRequests'
import { defaultSkillPaths } from '../tools/defaultSkills'
import { TODO_WRITE } from '../tools/todo'
import { NEXT_STEPS } from '../tools/nextSteps'
import { checkpointOf } from './checkpoint'
import { launchSwitchOff, sessionCheckModel } from './completionCheck'
import { GOAL_CUSTOM_TYPE, GOAL_TOOLS, GoalController, GoalError, continuationPrompt, goalTools, provenanceText, type GoalLimits, type GoalState } from './goal'
import { GOAL_EXTENSION, goalLoop, goalNotice } from './goalLoop'
import { SESSION_NAME, deriveSessionName, sessionNameTool } from '../tools/sessionName'
import { DEFAULT_TOOL_NAMES } from '../tools/definitions'
import { GET_CAPABILITIES, getCapabilitiesTool } from '../tools/getCapabilities'
import { presetTools } from '../presets/tools'
import { normalizeSpaceId } from '../spaces/foundation'
import { choicesOf, type AgentChoices } from '../spaces/choices'
import { ARTIFACT_TOOL_NAMES } from '../artifacts/tools'
import type { ArtifactStore } from '../artifacts/store'
import type { ToolProvider, ToolSession, ToolSpec } from '../tools/types'
import type { DispatchEnv } from '../tools/dispatch'
import { isActiveStatus, stopCodeOf, type ReviewComment, type RunRecord } from './contracts'
import { SPAWN_SUBAGENT, WAIT_SUBAGENTS, subagentDepth, subagentHistory, subagentNesting, type SubagentInput, type SubagentOptions } from './subagents'
import type { Subagents } from './subagentService'
import { MONITOR, MONITOR_TOOLS, Monitors, type MonitorHost } from '../monitor/monitors'
import { createWorkspaceBashOperations, runWithWorkspaceWriteScope } from '../core/workspaceSandbox'
import { selectHistory } from './history'
import { runLineageJoin } from './lineageJoin'
import { latestSessionName, type SessionState } from './sessionState'
import { compactionCheckpoint, COMPACTION_CHECKPOINT_EXTENSION } from './compactionCheckpoint'
import { todoReminder, TODO_REMINDER_EXTENSION } from './todoReminder'
import { createSliceState, parseWorkSlice, sliceOf, workSliceGuard, WorkSliceError, WORK_SLICE_EXTENSION, type SlicePolicy, type WorkSliceInput } from './workSlice'
import type { ToolPolicy } from './policy'
import type { ActiveRun, RunRegistry } from './registry'
import { piSessionFactory, runTurn, summarize, type Effort, type PiSessionLike, type SessionCommand, type SessionFactory, type ToolGate, type TurnParams } from './runner'
import { loadRun, readEvents, runDir, saveRun, updateRun } from './runStore'
import { livePin, LiveSessions, followUpContext, type LiveSessionStatus } from './live'
import { combineWorkspaceScope, inspectRunWorkspaceWrite } from './workspaceBoundary'
import { PLAN_INSTRUCTIONS, PLAN_RESEARCH_SUBAGENT_INSTRUCTIONS, PLAN_WRITE_TOOLS, planModeTools, planRefusal, planSection } from './planMode'
import { CONTINUATION_SECTION_ID, continuationOf, continuationSection, type Continuation } from './continuation'
import { deliveredSnapshot } from '../prompt/compile'
import { profileSection } from '../agents/profiles'
import type { WorkSliceSettingsStore } from './workSliceSettings'

/** The fields of a run record the caller decides; the harness fills in the rest. */
export type RunFields = Pick<RunRecord, 'id' | 'sessionId'> & Partial<Pick<RunRecord, 'mode' | 'preset' | 'harness' | 'sessionType' | 'projectId' | 'agentId' | 'trigger' | 'goal' | 'attachmentCount' | 'resumedFromRunId' | 'parentRunId' | 'relation' | 'worktreeId' | 'handoffId' | 'profile' | 'title'>>

export interface SessionRunInput {
  run: RunFields
  /** Lines the person commented on in Changes; rendered into `text` and kept on the run record. */
  reviewComments?: ReviewComment[]
  /** The account this session is pinned to. A new session may name a pool, or neither for the default. */
  accountId?: string | null
  poolId?: string | null
  model?: string | null
  effort?: Effort | null
  cwd: string
  /** Where this session's native history lives. */
  sessionDir: string
  /** Continue exactly this recorded history; never another one. */
  resume?: { sessionFile?: string | null; nativeSessionId?: string | null } | null
  text: string
  /** Run this user-authored Bash command before prompting the model. */
  initialBashCommand?: string
  /** A prior run's Bash attempt and result, supplied when retrying a ! command. */
  initialBashContext?: {
    runId: string
    status: 'completed' | 'incomplete' | 'unknown'
    ok?: boolean
    output?: string
  }
  images?: { mediaType: string; data: string }[]
  /** Reject a resolved model that cannot inspect image content. */
  requiresImageInput?: boolean
  /**
   * Context saved as hidden messages before the request, never as the person's words: the app's own
   * notes, and the context note a client attached to a follow-up.
   */
  preamble?: string | null
  /** Unattended: no project extensions, no context files, nothing may ask a person. */
  automatic?: boolean
  /** Who the session works as, for history, the Wiki and the prompt. */
  caller: CallerContext
  /**
   * The variant the session runs: a scope's head (or a version of it), or a variant on disk.
   * Its version is pinned for the whole run and recorded on it.
   */
  variant?: VariantChoice | null
  /**
   * The subagent profile files this session's switched-on packages bring, chosen when it starts.
   * The harness sets it; children of the run resolve their profiles from the same list.
   */
  packageProfiles?: string[]
  subagentProfileAllow?: readonly string[] | null
  /** What the application adds to the prompt, and which tools it describes. */
  launch?: Launch
  /** The tools switched on, in the order the model sees them, and those that ask before each call. */
  tools: { allow: string[]; gated?: string[] }
  /** Give the session the connected-apps broker. */
  connections?: boolean | { readOnly?: boolean }
  /** Optional narrower set for a child run; the harness intersects it with current availability. */
  capabilities?: CapabilitySet
  /** Hops from the user to this session (0 when the user started it). */
  depth?: number
  /** Interactive default: native child tools. Null disables; unattended callers must opt in. */
  subagents?: SubagentOptions | null
  /** Ask the application's tool providers for tools (the default). False runs with the harness's own tools only. */
  providers?: boolean
  /** Give the session the harness's own tools: History, the Wiki, skills, and other defaults. */
  harnessTools?: boolean
  /** Set a provisional name when a top-level session starts unnamed. Defaults to true. */
  autoName?: boolean
  /**
   * Plan mode: an attended run may read, search, recall and ask, and write only in its planning
   * folder (`.xagent/plan/`). Other calls are refused at the gate; the system prompt stays stable.
   */
  plan?: boolean
  /**
   * Super Agent mode (`FW-0001`): the main conversational session acts as a responsive, non-blocking
   * parent session. Subagents spawned by this run execute in the background (`background: true`) by
   * default so the parent turn completes immediately while child runs continue asynchronously.
   */
  superMode?: boolean
  /**
   * A goal (ADR-0072): the run keeps working on this objective, continuing in place after each
   * reply, until the model's completion claim is checked and holds, a brake stops it, or its
   * rounds or hours are used. Only a person's own top-level run may carry one. The objective is the
   * request; `text` is ignored.
   */
  goal?: { objective: string } & Partial<GoalLimits>
  /**
   * Continue a run that stopped before it finished: the earlier run's id. The new run reopens its
   * native history and pins its account, variant version and capability set, and the model is told
   * where it stopped. A work-slice policy may also ask for it when a reply reaches its budget.
   */
  continueFrom?: string | null
  /**
   * Bound this reply (PROP-0041): a tool-call, minute and token budget, then a checkpoint and a
   * continuation. Absent uses the foundation defaults; the policy is carried to the next slice.
   */
  workSlice?: WorkSliceInput
  /**
   * Run a session command instead of sending `text`: compact the context, navigate the history
   * with a summary of the branch left behind, or export it to HTML. It pins the account like a turn.
   */
  command?: SessionCommand
  /**
   * Keep the Pi session open after this run (ADR-0083), and reuse an open one when this run's pins
   * equal its own. Steer the running reply with `runs.steer`, queue the next message with
   * `sessions.followUp`, and close it with `sessions.close`. Never for unattended or child runs.
   */
  live?: boolean
  /** Start a new native history in `sessionDir` instead of continuing its newest one. */
  newHistory?: boolean
  /**
   * How a plan run withholds what it may not use. `gate` (the default) keeps every tool in the
   * request, so the prompt and its cache stay as they were, and refuses the calls at the gate.
   * `active` sends only the plan's tools, as the terminal does (ADR-0083).
   */
  planTools?: 'gate' | 'active'
  /**
   * Hidden messages saved in the native history before the request, as the context update is: the
   * skills a person required with `$name`, or a goal note. The person's own text reaches the model
   * unchanged. At most 8, of at most 20,000 characters each.
   */
  hiddenNotes?: Array<{ customType: string; content: string }>
}

/** A session command acts on a saved conversation and is never combined with a request of its own. */
function checkCommand(command: SessionCommand, historyFile: string | null, input: SessionRunInput): void {
  if (!historyFile) throw invalid('There is no saved conversation for this command yet.')
  if (input.plan || input.continueFrom || input.automatic || input.initialBashCommand != null || input.images?.length) {
    throw invalid('A session command runs on its own, without plan mode, a continuation, Bash or images.')
  }
  switch (command?.name) {
    case 'compact': return
    case 'navigate':
      if (typeof command.entryId !== 'string' || !command.entryId) throw invalid('navigate needs the entry to go to.')
      return
    case 'export':
      if (typeof command.path !== 'string' || !isAbsolute(command.path) || !command.path.endsWith('.html')) throw invalid('export needs an absolute .html path.')
      return
    default: throw invalid('Unknown session command.')
  }
}

const CONTINUE_TEXT = 'Continue from where you stopped.'

/** The session's own preamble, then the note this follow-up carries; null when neither says anything. */
function mergePreamble(preamble: string | null | undefined, context: string | null): string | null {
  const parts = [preamble?.trim(), context].filter((part): part is string => Boolean(part))
  return parts.length ? parts.join('\n\n') : null
}

/** Fills a continuing run's input from the run it continues, refusing anything that would differ. */
function continueInput(root: string, input: SessionRunInput): Continuation {
  const continuation = continuationOf(root, input.continueFrom!, input.sessionDir)
  if (!continuation.resumable || !continuation.resume) throw new HarnessError('continuation_unavailable', `Run ${input.continueFrom} cannot be continued (${continuation.reason ?? 'history_missing'}).`)
  const mismatch = (what: string): HarnessError => new HarnessError('continuation_mismatch', `A continuation keeps the earlier run's ${what}.`)
  if ((continuation.capabilities?.tools.includes(ASK_USER) || continuation.capabilities?.tools.includes(REQUEST_CAPABILITY) || continuation.capabilities?.tools.includes(REQUEST_CONNECTION))
    && (input.automatic || ['probe', 'improver', 'reflection'].includes(input.run.trigger ?? ''))) {
    throw mismatch('attended question capability')
  }
  if (continuation.sessionId !== input.run.sessionId) throw mismatch('session')
  if (input.resume?.nativeSessionId && input.resume.nativeSessionId !== continuation.resume.nativeSessionId) throw mismatch('history')
  if (input.accountId && input.accountId !== continuation.accountId) throw mismatch('account')
  const pinned = continuation.variant
  const chosen = input.variant ?? null
  if (chosen && (!pinned || 'dir' in chosen || chosen.scope !== pinned.scope || (chosen.version && chosen.version !== pinned.version))) throw mismatch('harness version')
  input.resume = continuation.resume
  input.run.resumedFromRunId ??= continuation.runId
  input.accountId = continuation.accountId
  input.poolId = null
  if (pinned) input.variant = { scope: pinned.scope, version: pinned.version, ...(pinned.defaults ? { defaults: pinned.defaults } : {}) }
  if (!input.capabilities && continuation.capabilities) input.capabilities = continuation.capabilities
  if (!input.text.trim()) input.text = CONTINUE_TEXT
  return continuation
}

/** The connected-apps broker, as a session sees it. */
export interface SessionBroker {
  toolNames: readonly string[]
  tools(session: ToolSession, options: { readOnly: boolean }): ToolSpec[]
}

export interface SessionsOptions {
  subagents: Subagents
  /** Background commands of the runs (ADR-0097); a default one serves a host that gives none. */
  monitors?: Monitors
  /** The shared artifact store behind the `artifact_*` tools. */
  artifacts?: ArtifactStore
  env: DispatchEnv
  accounts: Accounts
  runs: RunRegistry
  policy: ToolPolicy
  broker?: SessionBroker | null
  /** Chooses what a session loads. Without it Pi discovers extensions and skills on its own. */
  plugins?: Plugins
  /** Resolves the caller's capability set from the harness's stores. */
  resolveCapabilities?: (caller: CallerContext, tools: readonly string[], cwd: string, choices?: AgentChoices | null) => Promise<CapabilitySet>
  /** What `request_capability` reads and writes. Without it that tool is never offered. */
  capabilityRequests?: CapabilityRequests
  /** Whether the run's explicit Full Permission switch is enabled (remembered tool grants do not count). */
  fullPermission?: (run: RunRecord) => boolean | Promise<boolean>
  factory?: SessionFactory
  /** Which plugin code in variants a person trusted. */
  trust?: VariantTrust | null
  /** Known secret values to redact from streamed reasoning events. */
  redactSecrets?: () => readonly string[]
  /** Managed worktrees: a run naming one works in its folder and holds it until the run settles. */
  worktrees?: {
    pathOf(id: string): string | null
    acquire(id: string, holder: string): Promise<unknown>
    release(id: string, holder: string): Promise<void>
  } | null
  /** Shared defaults applied to new replies that do not specify a per-run value. */
  workSliceSettings?: WorkSliceSettingsStore
  /** How long an idle live session stays open (ADR-0083). */
  liveIdleMs?: number
}

/** The harness's own plugins a person switched on for this caller, with the numbers they set. */
function firstPartyFor(root: string, contributions: readonly string[]): InlineExtension[] {
  const choices = attachments.load(root)
  const allowed = new Set(contributions)
  return firstPartyExtensions((id) => FIRST_PARTY_PLUGINS.find((plugin) => plugin.id === id)?.code?.some((code) => allowed.has(`${id}/code/${code.name}`)) ?? false, choices.settings)
}

export class Sessions {
  private readonly providers: ToolProvider[] = []
  private readonly monitors: Monitors
  private readonly factory: SessionFactory
  /** Pi sessions kept open between the runs of a conversation (ADR-0083). */
  readonly live: LiveSessions
  /** The last live run's input per session, which a follow-up repeats with its own text. */
  private readonly liveInputs = new Map<string, SessionRunInput>()
  /** A follow-up queued after `request_capability` switched something on: the text and the run that asked. */
  private readonly capabilityFollowUps = new Map<string, { text: string; runId: string }>()
  /** Runs the Harness started itself after such a switch; they may not queue another, so it cannot loop. */
  private readonly capabilityFollowUpRuns = new Set<string>()
  /** Compaction events carried into an automatic continuation run, keyed by its generated run id. */
  private readonly continuationCompactions = new Map<string, number>()

  constructor(private readonly options: SessionsOptions) {
    this.factory = options.factory ?? piSessionFactory
    this.monitors = options.monitors ?? new Monitors()
    this.live = new LiveSessions({
      idleMs: options.liveIdleMs,
      record: (runId) => {
        try {
          return loadRun(this.env.root, runId)
        } catch {
          return null
        }
      },
      followUp: async (sessionId, lastRunId, text, context) => {
        const pending = this.capabilityFollowUps.get(sessionId)
        if (pending && pending.text === text) {
          this.capabilityFollowUps.delete(sessionId)
          // Only a reply that finished goes on by itself. If the person stopped it, or another run came first, the message is dropped.
          let completed = false
          try { completed = pending.runId === lastRunId && loadRun(this.env.root, lastRunId).status === 'completed' } catch { /* the run is gone */ }
          if (!completed) return
          await this.runFollowUp(sessionId, text, context, (runId) => this.capabilityFollowUpRuns.add(runId))
          return
        }
        await this.runFollowUp(sessionId, text, context)
      },
      log: (message) => log(message)
    })
  }

  /** The live sessions open now. */
  liveSessions(): LiveSessionStatus[] {
    return this.live.list()
  }

  /**
   * Sends a message as the next run of a live session: now when it is idle, or after its active
   * run settles. The run repeats the last live run's input with this text. A context note the client
   * attached reaches that run as hidden context, not as part of the person's message.
   */
  async followUp(sessionId: string, text: string, context?: string | null, reviewComments?: unknown): Promise<{ runId: string } | { queued: number }> {
    if (typeof sessionId !== 'string' || !sessionId) throw invalid('A follow-up needs a session id.')
    if (typeof text !== 'string') throw invalid('A follow-up needs text.')
    const comments = parseReviewComments(reviewComments)
    if (!text.trim() && !comments) throw invalid('A follow-up needs text.')
    // A queued follow-up carries its comments in its text; one that starts now keeps them on its record.
    const queued = this.live.queue(sessionId, withReviewComments(text, comments), context)
    if ('queued' in queued) return queued
    return { runId: await this.runFollowUp(sessionId, text, followUpContext(context), undefined, comments) }
  }

  /** Closes a live session now, or as soon as its active run settles. */
  closeLive(sessionId: string): { closed: boolean; afterRun: string | null } {
    const result = this.live.close(sessionId)
    if (!result.afterRun) { this.liveInputs.delete(sessionId); this.capabilityFollowUps.delete(sessionId) }
    return result
  }

  /** Closes every live session; the harness calls it when it shuts down. */
  close(): void {
    this.live.closeAll()
    this.monitors.close()
    this.liveInputs.clear()
    this.capabilityFollowUps.clear()
    this.capabilityFollowUpRuns.clear()
  }

  private async runFollowUp(sessionId: string, text: string, context: string | null, started?: (runId: string) => void, reviewComments?: ReviewComment[]): Promise<string> {
    const template = this.liveInputs.get(sessionId)
    if (!template) throw new HarnessError('not_found', 'This session has no live run to follow.')
    const status = this.live.status(sessionId)
    const next: SessionRunInput = {
      ...structuredClone(template),
      run: { ...template.run, id: randomUUID(), resumedFromRunId: null },
      text,
      reviewComments,
      // The client's note is context for this run, merged after the session's own preamble, never its message text.
      preamble: mergePreamble(template.preamble, context),
      // The follow-up continues exactly the history the live session writes, once it has a file.
      resume: status?.sessionFile ? { sessionFile: status.sessionFile, nativeSessionId: status.nativeSessionId } : template.resume ?? null,
      live: true
    }
    started?.(next.run.id)
    next.initialBashCommand = undefined
    next.initialBashContext = undefined
    next.images = undefined
    next.command = undefined
    next.continueFrom = null
    next.goal = undefined
    next.workSlice = template.workSlice
    try {
      const { runId } = await this.run(next)
      return runId
    } finally {
      // The note was for this follow-up only: the next one starts from the session's own preamble.
      const held = this.liveInputs.get(sessionId)
      if (held) held.preamble = template.preamble ?? null
    }
  }

  /** `request_capability` for one run: the Harness's answers, plus one follow-up when this reply ends. */
  private capabilityPort(input: SessionRunInput, runId: string, caller: CallerContext): CapabilityRequestPort {
    const requests = this.options.capabilityRequests!
    const connection = requests.connection(caller)
    const followUp = (title: string, done: string): boolean => this.queueFollowUp(input, runId, `Continue my previous request; ${title} is now ${done}.`)
    return {
      descriptors: requests.descriptors(),
      state: (id) => requests.state(id, caller),
      enable: (id) => requests.enable(id),
      decline: (id) => requests.decline(id),
      ...(connection ? { connection: { ...connection, continueAfterReply: (title: string) => followUp(title, 'connected') } } : {}),
      continueAfterReply: (title) => followUp(title, 'enabled')
    }
  }

  /** One visible follow-up message when this reply ends, when the session can take one. */
  private queueFollowUp(input: SessionRunInput, runId: string, text: string): boolean {
    const sessionId = input.run.sessionId
    // Only a live session can be continued by the Harness, and a run the Harness started may not chain another.
    if (!input.live || this.capabilityFollowUpRuns.has(runId) || this.capabilityFollowUps.has(sessionId)) return false
    try {
      if (!('queued' in this.live.queue(sessionId, text))) return false
    } catch {
      return false
    }
    this.capabilityFollowUps.set(sessionId, { text, runId })
    return true
  }

  private get env(): HarnessEnv {
    return this.options.env
  }

  /** Adds tools an application provides. Providers are asked in the order they were added. */
  provide(provider: ToolProvider): void {
    this.providers.push(provider)
  }

  async diagnostics(context: import('../doctor/types').DoctorContext): Promise<import('../doctor/types').DoctorCheck[]> {
    const results = await Promise.allSettled(this.providers.map(provider => Promise.resolve().then(() => provider.diagnostics?.(context) ?? [])))
    return results.flatMap((result, index) => result.status === 'fulfilled' ? result.value : [{
      id: `provider.${index}`, category: 'tools', title: 'Provider diagnostics',
      local: async () => ({ status: 'fail' as const, evidence: 'This provider could not describe its readiness checks.', remedy: 'Review the provider configuration.' })
    }])
  }

  /** The same registered providers used by real runs; no native Pi session is constructed. */
  async diagnosticTools(session: import('../tools/types').ToolSession): Promise<import('../tools/types').ToolSpec[]> {
    return (await Promise.all(this.providers.map(provider => provider(session)))).flat()
  }

  diagnosticGate(run: ActiveRun, caller: CallerContext) {
    return this.gate(run, caller, new Set(), true)
  }

  private gate(run: ActiveRun, caller: CallerContext, gated: Set<string>, diagnostic = false, automatic = false): ToolGate {
    const { policy } = this.options
    const gate: ToolGate = {
      check: async (name, input) => (await gate.checkDetailed!(name, input))?.reason ?? null,
      ask: (names) => {
        for (const name of names) gated.add(name)
      },
      checkDetailed: async (tool, args) => {
        let record: RunRecord
        let inspection
        try {
          record = loadRun(this.env.root, run.runId)
          inspection = inspectRunWorkspaceWrite(record, tool, args)
        } catch (error) {
          return { code: 'workspace', reason: error instanceof Error ? error.message : 'The active project workspace could not be verified.' }
        }
        const call = { run: record, caller, tool, args: inspection.input }
        const hostScope = (await policy.scope?.(call)) ?? { allowed: true }
        const scope = combineWorkspaceScope(hostScope, inspection)
        if (!scope.allowed && (scope.automatic || (automatic && inspection.outside) || !scope.requiresApproval)) return { code: inspection.outside ? 'workspace' : 'scope', reason: scope.reason ?? 'Outside the approved work scope.' }
        try {
          await policy.authorize?.(call)
        } catch (error) {
          return { code: 'policy', reason: error instanceof Error ? error.message : 'Tool unavailable in the app settings.' }
        }
        if (scope.allowed && !scope.humanOnly && (scope.automatic || !gated.has(tool))) return null
        if (diagnostic) return { code: 'unattended', reason: 'This diagnostic call requires a separate per-call approval.' }
        // Refinement and reflection runs have nobody to ask: what would need a person is refused, never queued.
        if (call.run.trigger === 'probe' || call.run.trigger === 'improver') return { code: 'unattended', reason: scope.reason ? `Refused in a refinement run: ${scope.reason}` : 'Refused in a refinement run: this call needs a person to approve it.' }
        if (call.run.trigger === 'reflection') return { code: 'unattended', reason: scope.reason ? `Refused in a reflection run: ${scope.reason}` : 'Refused in a reflection run: this call needs a person to approve it.' }
        if (automatic) return { code: 'unattended', reason: scope.reason ?? 'Refused in an unattended run: this call needs a person to approve it.' }
        const boundaryAction = inspection.outside ? `${inspection.reason} ${summarize(call.args, tool)}` : summarize(call.args)
        const decision = await run.requestApproval({
          target: tool,
          action: boundaryAction,
          operation: { tool, args: (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown> },
          rememberable: scope.allowed && !scope.humanOnly,
          rememberOutside: inspection.outside && hostScope.allowed && scope.allowGlobalApproval === true,
          standing: scope.humanOnly ? (scope.allowGlobalApproval ? (inspection.outside ? (hostScope.allowed ? 'workspace' : 'none') : 'switch') : 'none') : undefined
        })
        if (decision !== 'approved') return { code: 'approval_denied', reason: 'The user denied this action. Do not repeat it or ask for permission in a message; choose another approach or report what is blocked.' }
        try {
          await policy.authorize?.(call)
        } catch (error) {
          return { code: 'policy', reason: error instanceof Error ? error.message : 'Tool was disabled while waiting.' }
        }
        return null
      },
      workspaceBoundaryBypass: async (tool, args) => {
        if (diagnostic || automatic || tool.toLowerCase() !== 'bash') return false
        const record = loadRun(this.env.root, run.runId)
        if (record.trigger != null && record.trigger !== 'user') return false
        if (!await this.options.fullPermission?.(record)) return false
        const call = { run: record, caller, tool, args }
        const scope = (await policy.scope?.(call)) ?? { allowed: true }
        if (scope.automatic || (!scope.allowed && !scope.requiresApproval) || (scope.humanOnly && !scope.allowGlobalApproval)) return false
        try {
          await policy.authorize?.(call)
          return true
        } catch {
          return false
        }
      },
      requestWorkspaceWriteScope: async (tool, args, reason) => {
        if (diagnostic || automatic || (tool.toLowerCase() !== 'bash' && tool !== MONITOR)) return false
        const record = loadRun(this.env.root, run.runId)
        if (!isActiveStatus(record.status) || (record.trigger != null && record.trigger !== 'user')) return false
        const operationArgs = (args && typeof args === 'object' && !Array.isArray(args) ? args : {}) as Record<string, unknown>
        if (operationArgs.workspaceWriteScope !== 'outside' || typeof operationArgs.command !== 'string' || !operationArgs.command) return false
        const call = { run: record, caller, tool, args: operationArgs }
        const scope = (await policy.scope?.(call)) ?? { allowed: true }
        if (scope.automatic || (!scope.allowed && !scope.requiresApproval)) return false
        try {
          await policy.authorize?.(call)
        } catch {
          return false
        }
        const decision = await run.requestApproval({
          target: 'workspace-write',
          action: `${reason}\n\nCommand to be run once after approval:\n${formatBashCommandForApproval(operationArgs.command)}`,
          operation: { tool, args: operationArgs },
          rememberable: false,
          rememberOutside: scope.allowed && (!scope.humanOnly || scope.allowGlobalApproval === true),
          standing: scope.allowed && (!scope.humanOnly || scope.allowGlobalApproval === true) ? 'workspace' : 'none'
        })
        if (decision !== 'approved') return false
        const currentRecord = loadRun(this.env.root, run.runId)
        if (!isActiveStatus(currentRecord.status) || (currentRecord.trigger != null && currentRecord.trigger !== 'user')) return false
        const currentCall = { run: currentRecord, caller, tool, args: operationArgs }
        const currentScope = (await policy.scope?.(currentCall)) ?? { allowed: true }
        if (currentScope.automatic || (!currentScope.allowed && !currentScope.requiresApproval)) return false
        try {
          await policy.authorize?.(currentCall)
          return true
        } catch {
          return false
        }
      }
    }
    return gate
  }

  /** Compatibility alias for the shared native service. */
  spawnSubagent(request: SubagentInput): Promise<{ runId: string; nativeSessionId: string | null }> {
    return this.options.subagents.spawn(request)
  }

  /**
   * Starts one turn. Returns once the Pi session is open; the reply arrives as run events. A
   * session that cannot be opened ends its run as failed and returns no native session id.
   */
  async run(input: SessionRunInput): Promise<{ runId: string; nativeSessionId: string | null }> {
    if (!input?.run?.id || !input.run.sessionId || typeof input.text !== 'string') throw invalid('A session turn needs a run id, a session, and text.')
    input = structuredClone(input)
    const comments = parseReviewComments(input.reviewComments)
    if (comments) input.text = withReviewComments(input.text, comments)
    if (comments) input.reviewComments = comments
    else delete input.reviewComments
    // A turn names its space with `run.preset` (specs/spaces, spaces-02/03): old names map to a space,
    // and a turn that chooses no variant runs on that space's default agent.
    if (input.run.preset != null) {
      const space = normalizeSpaceId(input.run.preset)
      if (!space) throw invalid(`Unknown space '${String(input.run.preset)}'. Choose one of: chat, code, bench.`)
      input.run.preset = space
      if (!input.variant && !input.continueFrom) input.variant = { scope: space }
    }
    const worktree = await this.enterWorktree(input)
    try {
      return await this.start(input)
    } catch (error) {
      await worktree?.release()
      throw error
    }
  }

  /**
   * A run that names a worktree the harness manages works in that worktree's folder and holds it
   * until the run settles. An id the harness does not know is kept as the caller's own field.
   */
  private async enterWorktree(input: SessionRunInput): Promise<{ release: () => Promise<void> } | null> {
    const id = input.run.worktreeId
    const worktrees = this.options.worktrees
    if (!id || !worktrees) return null
    const path = worktrees.pathOf(id)
    if (!path) return null
    const holder = input.run.sessionId
    await worktrees.acquire(id, holder)
    input.cwd = path
    let released = false
    const release = async (): Promise<void> => {
      if (released) return
      released = true
      stop()
      await worktrees.release(id, holder).catch(() => undefined)
    }
    const stop = this.options.runs.listen((event) => {
      if (event.runId !== input.run.id) return
      const settled = event.type === 'completed' || event.type === 'failed' || (event.type === 'status.changed' && (event.payload as { status?: string }).status === 'interrupted')
      if (settled) void release()
    })
    return { release }
  }

  /**
   * Starts the next slice after a work-slice budget boundary (PROP-0041), never after the
   * compaction guard's handoff. It also skips unattended, plan, subagent, command and worktree runs,
   * blocked or fruitless slices, and the policy's slice cap. The earlier record is never reopened;
   * this is a new run with the same pins, exactly as an application-asked continuation.
   */
  private async continueSlice(input: { root: string; runId: string; source: SessionRunInput; policy: SlicePolicy; compactions: number }): Promise<void> {
    const { root, runId, source, policy, compactions } = input
    if (!policy.enabled || !policy.continue || policy.maxSlices <= 0) return
    if (source.automatic || source.plan || source.command || source.run.relation || source.run.worktreeId) return
    if ((source.depth ?? 0) > 0) return
    const record = loadRun(root, runId)
    if (record.terminalReason !== 'slice_complete' || record.terminalCode !== 'slice_budget') return
    const events = readEvents(root, runId)
    const checkpoint = checkpointOf(events)
    if (checkpoint?.blocked) return
    const progressed = events.some((event) => event.type === 'file.changed')
      || events.some((event) => {
        const payload = event.payload as { name?: unknown; ok?: unknown }
        return event.type === 'tool.completed' && payload.name === 'bash' && payload.ok === true
      })
      || (checkpoint?.done.length ?? 0) > 0
    if (!progressed) return
    if (sliceOf(root, runId) >= policy.maxSlices) return
    const next: SessionRunInput = {
      ...source,
      run: { ...source.run, id: randomUUID(), resumedFromRunId: null, parentRunId: null, relation: null },
      continueFrom: runId,
      text: CONTINUE_TEXT,
      workSlice: { ...policy }
    }
    next.initialBashCommand = undefined
    next.initialBashContext = undefined
    next.images = undefined
    next.resume = null
    next.command = undefined
    this.continuationCompactions.set(next.run.id, compactions)
    await this.run(next).catch((error) => {
      this.continuationCompactions.delete(next.run.id)
      log(`the next work slice did not start: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  private async start(input: SessionRunInput): Promise<{ runId: string; nativeSessionId: string | null }> {
    const { root } = this.env
    if (input.live) {
      if (input.automatic || input.run.relation || (input.depth ?? 0) > 0 || (input.run.trigger != null && input.run.trigger !== 'user')) {
        throw invalid('A live session is only for a person\'s own attended top-level runs.')
      }
      if (this.live.busy(input.run.sessionId)) throw new HarnessError('session_busy', 'This session is already replying. Steer it with runs.steer, or queue the message with sessions.followUp.')
    }
    // A run that opens its own session on this conversation's history reads and writes the file the
    // live session holds in memory: the live session yields first (ADR-0083).
    else if (input.run.relation == null && (input.depth ?? 0) === 0) this.live.yieldHistory({ sessionId: input.run.sessionId, sessionDir: input.sessionDir })
    // A new conversation never continues the open one.
    if (input.live && input.newHistory) this.live.yieldHistory({ sessionId: input.run.sessionId })
    if ((input.initialBashCommand !== undefined && input.initialBashCommand !== null) || (input.initialBashContext !== undefined && input.initialBashContext !== null)) {
      const request = input.text.trimStart()
      const requestedCommand = /^!\s*([\s\S]+)$/u.exec(request)?.[1]
      if (!requestedCommand?.trim()) throw invalid('An initial Bash command must match a non-empty leading ! command in the user text.')
      if (input.initialBashCommand != null) {
        const matchesRequest = requestedCommand === input.initialBashCommand || requestedCommand.startsWith(`${input.initialBashCommand}\n\nAttached saved file references:`)
        if (!input.initialBashCommand.trim() || !matchesRequest) throw invalid('An initial Bash command must match a non-empty leading ! command in the user text.')
      }
      if (input.initialBashContext != null && (
        input.initialBashCommand != null
        || typeof input.initialBashContext.runId !== 'string'
        || !input.initialBashContext.runId.trim()
        || input.initialBashContext.runId.length > 256
        || typeof input.initialBashContext.status !== 'string'
        || !['completed', 'incomplete', 'unknown'].includes(input.initialBashContext.status)
        || input.initialBashContext.output !== undefined && typeof input.initialBashContext.output !== 'string'
        || (input.initialBashContext.output?.length ?? 0) > 24_000
        || input.initialBashContext.ok !== undefined && typeof input.initialBashContext.ok !== 'boolean'
      )) {
        throw invalid('A prior Bash result must be bounded and must not be combined with a new initial Bash command.')
      }
      // A live session's turn is always a new turn on the saved history it resumes (ADR-0083); a
      // host's retry of an earlier turn says so with initialBashContext instead.
      if (input.automatic || input.plan || (input.resume && !input.live) || input.continueFrom || input.run.relation || input.run.trigger != null && input.run.trigger !== 'user') {
        throw invalid('An initial Bash command is available only for a new interactive user turn.')
      }
    }
    let slicePolicy: SlicePolicy
    try {
      const maxCompactions = this.options.workSliceSettings?.read().maxCompactions
      slicePolicy = parseWorkSlice(input.workSlice, maxCompactions === undefined ? undefined : { maxCompactions })
    } catch (error) {
      if (error instanceof WorkSliceError) throw invalid(error.message)
      throw error
    }
    const userInput = Boolean(input.text.trim()) && !input.automatic && !input.command && (input.run.trigger == null || input.run.trigger === 'user')
    const continuation = input.continueFrom ? continueInput(root, input) : null
    const previousRun = continuation ? loadRun(root, continuation.runId) : null
    const workspaceRoot = previousRun?.workspaceRoot
      ? verifyWorkspaceRoot(previousRun.workspaceRoot)
      : resolveWorkspaceRoot(previousRun?.workingDirectory ?? input.cwd)
    if (input.newHistory && (input.resume || input.continueFrom || input.command)) throw invalid('A new history cannot also resume, continue or run a command on a saved one.')
    if (input.hiddenNotes !== undefined && (!Array.isArray(input.hiddenNotes) || input.hiddenNotes.length > 8 || input.hiddenNotes.some((note) =>
      !note || typeof note.customType !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(note.customType) || typeof note.content !== 'string' || !note.content || note.content.length > 20_000))) {
      throw invalid('Hidden notes are at most 8 messages, each with a lower-case type and up to 20,000 characters.')
    }
    const historyFile = input.newHistory ? null : selectHistory({ sessionDir: input.sessionDir, resume: input.resume })
    if (input.command) checkCommand(input.command, historyFile, input)
    const account = this.options.accounts.resolve(input.accountId, input.poolId)
    const context = this.options.accounts.context(account)
    const runId = input.run.id
    const caller: CallerContext = { ...input.caller, runId, sessionId: input.caller.sessionId ?? input.run.sessionId }
    const broker = input.connections ? this.options.broker : null
    const depth = input.depth ?? 0
    const canSpawn = input.subagents !== null && (!input.automatic || input.subagents !== undefined) && subagentNesting(root, input.run) < subagentDepth(input.subagents ?? undefined)
    const pinnedAskUser = continuation?.capabilities?.tools.includes(ASK_USER) ?? false
    const interactivePlan = input.plan === true
      && !input.automatic
      && (input.run.trigger === undefined || input.run.trigger === null || input.run.trigger === 'user')
    const harnessToolsEnabled = input.harnessTools !== false || pinnedAskUser
    // A goal (ADR-0072) belongs to a person's own top-level run, and to its continuations across slices.
    const goalWanted = Boolean(input.goal) && harnessToolsEnabled && !input.plan && !input.command && !input.automatic && !input.run.relation && (input.depth ?? 0) === 0
    if (input.goal && !goalWanted) throw invalid('A goal is available only for a person\'s own top-level run with the harness tools, not a plan, command, unattended or child run.')
    const canAskUser = pinnedAskUser || (interactivePlan && harnessToolsEnabled)
    // A person's own top-level reply, with someone there to answer (the same bar as a live session). Probes
    // keep the harness tools on, so the tools switch alone is not enough.
    // A plan run lists it like any other run, so the system prompt stays one prefix; the plan gate refuses the call.
    const attendedRequest = harnessToolsEnabled && !!this.options.capabilityRequests && !input.automatic
      && !input.run.relation && (input.depth ?? 0) === 0 && (input.run.trigger == null || input.run.trigger === 'user')
    const canRequestCapability = attendedRequest && this.options.capabilityRequests!.descriptors().length > 0
    // A connection is only worth asking for in a run that could reach one: it needs the broker.
    const canRequestConnection = attendedRequest && !!broker
      && this.options.capabilityRequests!.connection(caller) !== null
    const extraTools = presetTools(input.run.preset)
    // Next steps are offered to the person: never to a subagent, which never talks to them.
    const canOfferNextSteps = input.run.relation !== 'subagent' && (input.depth ?? 0) === 0
    const requestedTools = [...new Set([
      ...input.tools.allow.filter((name) => name !== SPAWN_SUBAGENT && name !== WAIT_SUBAGENTS && (name !== ASK_USER || canAskUser) && (name !== REQUEST_CAPABILITY || canRequestCapability) && (name !== REQUEST_CONNECTION || canRequestConnection)),
      ...(harnessToolsEnabled ? [...(canAskUser ? [ASK_USER] : []), ...(canRequestCapability ? [REQUEST_CAPABILITY] : []), ...(canRequestConnection ? [REQUEST_CONNECTION] : []), TODO_WRITE, SESSION_NAME, GET_CAPABILITIES, ...(canOfferNextSteps ? [NEXT_STEPS] : []), ...extraTools, ...(this.options.artifacts ? ARTIFACT_TOOL_NAMES : []), ...DEFAULT_TOOL_NAMES, ...MONITOR_TOOLS] : []),
      ...(goalWanted ? GOAL_TOOLS : []),
      ...(broker?.toolNames ?? []),
      ...(canSpawn ? [SPAWN_SUBAGENT, WAIT_SUBAGENTS] : [])
    ])]
    // The agent's own plugin and skill choices come from its Variation, so they are versioned with it (caps-02).
    let choices: AgentChoices | null = null
    let resolved: Resolved | null = null
    if (input.variant) {
      try {
        resolved = resolveVariant(root, input.variant)
        choices = choicesOf(resolved.space, resolved.variant)
        input.subagentProfileAllow = choices.allow
      } catch {
        // A variant that cannot be read fails below, where it is materialised.
      }
    }
    const available = this.options.resolveCapabilities
      ? await this.options.resolveCapabilities(caller, requestedTools, input.cwd, choices)
      : { version: 1 as const, tools: requestedTools, connectors: [], contributions: [], unfiltered: true }
    const requested = input.capabilities ? parseCapabilitySet(input.capabilities) : available
    const allowedTools = available.tools.filter((tool) => requested.tools.includes(tool))
    const capabilities: CapabilitySet = {
      version: 1,
      tools: input.plan && input.planTools === 'active' ? planModeTools(allowedTools, [], [ASK_USER]) : allowedTools,
      connectors: available.connectors.filter((id) => requested.connectors.includes(id)),
      contributions: available.contributions.filter((id) => requested.contributions.includes(id)),
      // An explicit request narrows: it stays unfiltered only when it is unfiltered too.
      ...(available.unfiltered === true && (!input.capabilities || requested.unfiltered === true) ? { unfiltered: true } : {})
    }

    // The harness is resolved once and pinned: a child run or a later turn of this run uses the
    // same files even if the head moves meanwhile.
    let variant: Materialised | null = null
    if (input.variant) {
      const scope = input.variant.scope ?? null
      const trust = this.options.trust ?? null
      variant = materialiseResolved(resolved ?? resolveVariant(root, input.variant), { trust, probeCode: input.run.trigger === 'probe' && Boolean(scope && trust?.probeCode(scope)), subagents: capabilities.tools.includes(SPAWN_SUBAGENT) })
      input.variant = { dir: variant.dir, scope: variant.scope }
    }
    freezeRun(root, runId, caller, capabilities, variant?.fingerprint ?? null)

    saveRun(root, {
      resumedFromRunId: input.run.resumedFromRunId ?? null,
      parentRunId: input.run.parentRunId ?? null,
      relation: input.run.relation ?? null,
      terminalReason: null,
      id: runId,
      projectId: input.run.projectId ?? caller.projectId ?? null,
      mode: input.run.mode ?? 'chat',
      ...(input.run.preset ? { preset: input.run.preset } : {}),
      effectiveMode: input.plan ? 'plan' : input.superMode ? 'super' : 'normal',
      harness: input.run.harness ?? 'pi',
      sessionType: input.run.sessionType ?? 'structured',
      sessionId: input.run.sessionId,
      nativeSessionId: null,
      workingDirectory: input.cwd,
      workspaceRoot,
      worktreeId: input.run.worktreeId ?? null,
      goal: input.run.goal ?? takeChars(input.goal?.objective ?? input.text, 4000),
      attachmentCount: input.run.attachmentCount ?? 0,
      startedAt: now(),
      endedAt: null,
      status: 'queued',
      loadedSkills: [],
      exitCode: null,
      handoffId: input.run.handoffId ?? null,
      accountId: account.id,
      agentId: input.run.agentId ?? caller.agentId ?? null,
      trigger: input.run.trigger ?? null,
      variantScope: variant?.scope ?? null,
      variantVersion: variant?.fingerprint ?? null,
      ...(variant?.build ? { foundationRelease: variant.build.foundationRelease, foundationDefaults: variant.build.foundationDefaults } : {}),
      ...(input.run.profile ? { profile: input.run.profile } : {}),
      ...(input.run.title ? { title: input.run.title } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.reviewComments?.length ? { reviewComments: input.reviewComments } : {})
    })

    // What the session is, kept with the run so later consolidation knows which memory it had.
    try {
      writeJson(join(runDir(root, runId), 'caller.json'), caller)
    } catch {
      // Consolidation falls back to what the run record says.
    }

    const fail = (error: unknown, code = 'provider_unavailable'): void => {
      const message = error instanceof Error ? error.message : String(error)
      updateRun(root, runId, (record) => Object.assign(record, { status: 'failed', endedAt: now(), terminalReason: message, terminalCode: stopCodeOf(code) }))
      log(`session ${runId} did not start: ${message}`, code)
    }

    // Plugins are resolved once per run: for the profiles the prompt lists, then for what Pi loads.
    const { plugins } = this.options
    let pluginLoading: ReturnType<Plugins['loading']> | null = null
    const loadPlugins = plugins
      ? () => (pluginLoading ??= plugins.loading({ cwd: input.cwd, agentDir: context.configDir, install: true, caller: { agentId: caller.agentId ?? null, projectId: caller.projectId ?? null }, contributions: capabilities.contributions }))
      : null

    // A person's main session sees its current name and whether this run's todo is empty. A
    // command, child, side question or unattended run has no such state to show.
    const stateEligible = !input.command
      && !input.run.relation
      && (input.depth ?? 0) === 0
      && !input.automatic
      && (input.run.trigger == null || input.run.trigger === 'user')
    // The working tree as the person's turn found it, so refinement can replay the request later.
    if (stateEligible) {
      const snapshot = await snapshotWorkingTree(input.cwd)
      if (snapshot) updateRun(root, runId, (record) => { record.workspaceSnapshot = snapshot })
    }
    const existingName = stateEligible ? latestSessionName(historyFile) : null
    const sessionState: SessionState | undefined = stateEligible
      ? {
          name: existingName,
          todo: [],
          ...(continuation?.todo.length ? { previousTodo: continuation.todo } : {}),
          firstTurn: !historyFile
        }
      : undefined

    let system: string
    let update: TurnParams['update']
    try {
      if (!existsSync(input.sessionDir)) mkdirSync(input.sessionDir, { recursive: true })
      const launch = input.launch ?? {}
      const plan = planSection(input.plan === true, historyFile, input.run.relation === 'subagent')
      const delivered = historyFile ? deliveredSnapshot(historyFile) : null
      const resumed = continuationSection(continuation, delivered?.some((entry) => entry.id === CONTINUATION_SECTION_ID) ?? false)
      // The profiles replace the variant's own subagent list, which they include.
      const researchContext = input.plan === true ? {
        frozenTools: capabilities.tools,
        contributions: capabilities.contributions,
        descriptors: BUILTIN_PLUGIN_REGISTRY.descriptors()
      } : undefined
      if (capabilities.tools.includes(SPAWN_SUBAGENT) && loadPlugins && !input.automatic) input.packageProfiles = (await loadPlugins()).profilePaths
      const profiles = capabilities.tools.includes(SPAWN_SUBAGENT)
        ? profileSection(root, input.cwd, variant?.dir ?? null, input.plan === true, researchContext, input.packageProfiles ?? [], input.subagentProfileAllow)
        : null
      if (profiles && variant) variant = { ...variant, sections: variant.sections.filter((section) => section.id !== profiles.id) }
      const own = [plan, resumed, profiles].filter((section): section is NonNullable<typeof section> => section !== null)
      // A required skill has to resolve against the skills this session can load, not only the
      // variant's and the shipped ones, or the `$` picker offers a skill the prompt then calls
      // unavailable. Plugin loading is memoised, so the tools below reuse this result.
      const skillPaths = harnessToolsEnabled && capabilities.tools.includes('skill_load') && loadPlugins ? (await loadPlugins()).skillPaths : []
      const effectiveLaunch = {
        ...launch,
        builtinContributions: capabilities.contributions,
        discoveredSkills: skillPaths,
        model: input.model ?? launch.model ?? null,
        ...(sessionState ? { sessionState } : {}),
        sections: own.length ? [...(launch.sections ?? []).filter((section) => !own.some((entry) => entry.id === section.id)), ...own] : launch.sections,
        tools: capabilities.tools,
        connectionTools: (launch.connectionTools ?? []).filter((name) => capabilities.tools.includes(name)),
        toolGroups: launch.toolGroups?.map((group) => ({ ...group, tools: group.tools.filter((name) => capabilities.tools.includes(name)) })).filter((group) => group.tools.length > 0)
      }
      ;({ system, update } = sessionLaunch(this.env, caller, effectiveLaunch, historyFile, variant))
    } catch (error) {
      fail(error)
      throw error
    }

    // A top-level run with the harness's own tools is bounded; plan-research children are bounded too,
    // though their read-only capability set omits those tools.
    const harnessStateTools = harnessToolsEnabled && depth === 0 && capabilities.tools.includes(TODO_WRITE)
    const planResearchChild = input.plan === true && input.run.relation === 'subagent'
    const sliceEnabled = slicePolicy.enabled && (harnessStateTools || planResearchChild)
    const carriedCompactions = this.continuationCompactions.get(runId)
    this.continuationCompactions.delete(runId)
    const sliceState = createSliceState(slicePolicy, sliceOf(root, runId))
    if (carriedCompactions !== undefined) sliceState.compactions = carriedCompactions
    // The stop gate stays gone (ADR-0075): a reply the model ends settles as it ends, and the todo
    // list is progress, not a gate. The goal loop below is the only layer that continues a reply.
    // The completion check judges the goal's claim, not "Continue from where you stopped."
    // The goal: a continuation slice picks up the previous run's goal where it stopped.
    let goalController: GoalController | null = null
    if (goalWanted && input.goal) {
      const controller = new GoalController({ onChange: (state) => updateRun(root, runId, (record) => { record.goalMode = state }) })
      goalController = controller
      const inherited = previousRun?.goalMode
      try {
        if (inherited && inherited.status === 'active') {
          controller.restore(inherited)
          // The person may have edited the objective while the previous reply ran: the edit wins, or
          // the message this run shows and the goal it pursues would disagree.
          if (input.goal.objective && input.goal.objective !== inherited.objective) controller.edit(input.goal.objective)
          updateRun(root, runId, (record) => { record.goalMode = controller.get() })
        }
        else controller.set(input.goal.objective, { rounds: input.goal.rounds, hours: input.goal.hours })
      } catch (error) {
        if (error instanceof GoalError) throw invalid(error.message)
        throw error
      }
    }
    const goalState: GoalState | null = goalController?.get() ?? null
    // The goal's instructions are the harness's, not the person's: they ride as a hidden note and the
    // person's own message stays the only visible text (ADR-0089). Who set the goal comes with them.
    const goalNote = goalState ? `${provenanceText('set', goalState)}\n\n${continuationPrompt(goalState)}` : null
    const superNote = input.superMode && !input.command
      ? 'Super Agent Mode is active for this turn. Stay responsive as the main session: answer direct questions immediately, and delegate substantial multi-step research, coding, or document generation tasks to background subagents via `spawn_subagent` with `background: true` (and `wait: false`). Once background subagents are launched, summarize their run IDs and assigned tasks so your turn completes without blocking the user.'
      : null
    const extraNotes = [
      ...(goalNote && !input.command ? [{ customType: GOAL_CUSTOM_TYPE, content: goalNote }] : []),
      ...(superNote ? [{ customType: 'super-agent-mode', content: superNote }] : []),
      ...(input.hiddenNotes ?? [])
    ]
    const hiddenNotes = extraNotes.length ? extraNotes : undefined
    const run = this.options.runs.start(input.run.sessionId, runId, { userInput })
    if (run.finished) return { runId, nativeSessionId: null }
    if (variant?.untrustedPlugins.length) {
      run.emit('extension.notice', { kind: 'notify', level: 'warning', text: `Harness plugins not loaded until their code is trusted: ${variant.untrustedPlugins.join(', ')}.` })
    }
    // What every session has, after the tools the caller switched on and in a fixed order.
    const allow = capabilities.tools
    const session: ToolSession = { run, caller, allow, depth, cwd: input.cwd, capabilities }

    let pi: PiSessionLike | undefined
    const naming = sessionNameTool(() => {
      const current = pi
      if (!current?.setSessionName) return undefined
      return {
        get sessionName() { return current.sessionName },
        setSessionName: name => current.setSessionName!(name)
      }
    })
    try {
      // `skill_load` finds the skills Pi was given, not only the variant's and the shipped ones.
      const skillPaths = harnessToolsEnabled && allow.includes('skill_load') && loadPlugins ? (await loadPlugins()).skillPaths : []
      // A monitor runs through the same sandboxed shell as bash. A command outside the sandbox is
      // approved once, before it starts, by the same human-only request bash uses.
      const monitorShell = createWorkspaceBashOperations(workspaceRoot, {
        requestWorkspaceWriteScope: () => Promise.resolve(true),
        workspaceWriteScope: () => input.plan ? 'read-only' : undefined
      })
      const monitorHost: MonitorHost = {
        runId,
        emit: (type, payload) => run.emit(type, payload),
        exec: (command, scope, options) => runWithWorkspaceWriteScope(scope, () => monitorShell.exec(command, input.cwd, options)),
        approveOutside: (command, reason) => gate.requestWorkspaceWriteScope?.(MONITOR, { command, workspaceWriteScope: 'outside' }, reason) ?? Promise.resolve(false)
      }
      const tools: ToolSpec[] = [
        ...(harnessToolsEnabled && allow.includes(GET_CAPABILITIES) ? [getCapabilitiesTool(() => ({
          capabilities,
          active: pi?.getActiveToolNames?.() ?? [],
          registered: pi?.getAllTools?.() ?? []
        }))] : []),
        ...BUILTIN_PLUGIN_REGISTRY.tools({
          env: this.options.env,
          caller,
          variantDir: variant?.dir ?? null,
          builtinContributions: capabilities.contributions,
          skillPaths,
          run,
          runId,
          cwd: input.cwd,
          allowedTools: allow,
          harnessTools: harnessToolsEnabled,
          subagents: this.options.subagents,
          monitors: this.monitors,
          monitorHost,
          sessionName: naming,
          ...(this.options.artifacts ? { artifacts: this.options.artifacts } : {}),
          planMode: input.plan === true,
          onFileWritten: (path, existed) => params0.onFileWritten?.(path, existed),
          capabilityRequests: canRequestCapability ? this.capabilityPort(input, runId, caller) : null,
          ...(broker ? { connectionTools: () => broker.tools(session, { readOnly: typeof input.connections === 'object' && input.connections.readOnly === true }) } : {})
        }),
        ...(goalController && allow.includes(GOAL_TOOLS[0]) ? goalTools(() => goalController) : [])
      ]
      if (input.providers !== false) {
        const named = new Set(tools.map((tool) => tool.name))
        for (const provider of this.providers) {
          for (const tool of await provider(session)) {
            // The first tool of a name wins: the harness's own world tools are asked first.
            if (named.has(tool.name)) continue
            named.add(tool.name)
            tools.push(tool)
          }
        }
      }
      const readOnly = new Set(tools.filter((tool) => tool.readOnly).map((tool) => tool.name))
      const checkpointPlanInstructions = input.plan
        ? () => input.run.relation === 'subagent' ? PLAN_RESEARCH_SUBAGENT_INSTRUCTIONS : PLAN_INSTRUCTIONS
        : undefined
      // What a plan turn read and wrote in its planning folder (specs/planning).
      const params0: Pick<TurnParams, 'onFileWritten'> = {}
      const planning = { cwd: input.cwd, forbidden: forbiddenPlanningRoots([root]) }
      const planReads = new PlanReads()
      const noteRead = (args: unknown) => {
        const path = args && typeof args === 'object' ? (args as { path?: unknown }).path : null
        if (typeof path === 'string' && path) planReads.note(resolve(input.cwd, path))
      }
      let excluded = false
      if (input.plan) params0.onFileWritten = async (path, existed) => {
        const file = planningFileOf(planning, path)
        if (!file) return
        planReads.note(resolve(input.cwd, path))
        run.emit('planning.file.saved', { ...file, created: !existed })
        if (!excluded) { excluded = true; await excludePlanningFolder(input.cwd).catch(() => false) }
      }
      const planModeSafety = new Map<string, NonNullable<ToolSpec['planModeSafe']>>()
      for (const tool of tools) if (tool.planModeSafe) planModeSafety.set(tool.name, tool.planModeSafe)
      const gate = (() => {
        const baseGate = this.gate(run, caller, new Set((input.tools.gated ?? []).filter((name) => capabilities.tools.includes(name))), false, input.automatic === true)
        const checkDetailed = (name: string, args: unknown) => {
          if (input.run.relation === 'subagent' && !capabilities.tools.includes(name)) return Promise.resolve({ code: 'capability' as const, reason: 'This tool is outside the child capability snapshot.' })
          if (input.plan && name === 'read') noteRead(args)
          // Plan mode writes only inside the planning folder; such a write needs no other approval.
          if (input.plan && PLAN_WRITE_TOOLS.has(name) && input.run.relation !== 'subagent' && capabilities.tools.includes(name)) {
            const refusal = planWriteRefusal(planning, name, args, planReads)
            return Promise.resolve(refusal ? { code: 'plan_mode' as const, reason: refusal } : null)
          }
          const refusal = input.plan ? planRefusal(name, readOnly, args, planModeSafety.get(name)) : null
          return refusal ? Promise.resolve({ code: 'plan_mode' as const, reason: refusal }) : baseGate.checkDetailed!(name, args)
        }
        return { ...baseGate, checkDetailed, check: async (name: string, args: unknown) => (await checkDetailed(name, args))?.reason ?? null }
      })()
      const goalHandle: NonNullable<TurnParams['goal']> | undefined = goalController ? { controller: goalController } : undefined
      const goalParams: { goal?: NonNullable<TurnParams['goal']> } = { goal: goalHandle }
      const params: TurnParams = {
        ...params0,
        runId,
        ...(input.initialBashCommand !== undefined && input.initialBashCommand !== null ? { initialBashCommand: input.initialBashCommand, initialBashAvailable: capabilities.tools.includes('bash') } : {}),
        ...(input.initialBashContext !== undefined && input.initialBashContext !== null ? { initialBashContext: input.initialBashContext } : {}),
        gate,
        monitorWaits: () => this.monitors.parkedDeadlines(runId),
        onRefusal: (toolCallId, name, refusal) => run.emit('tool.refused', { toolCallId, name, ...refusal, reason: refusal.reason.slice(0, 2000) }),
        restrictTools: input.run.relation === 'subagent',
        ...(input.plan ? { plan: true } : {}),
        cwd: input.cwd,
        workspaceRoot,
        sessionDir: input.sessionDir,
        historyFile,
        ...(input.newHistory ? { newHistory: true } : {}),
        model: input.model ?? null,
        effort: input.effort ?? null,
        text: input.text,
        images: input.images,
        requiresImageInput: input.requiresImageInput,
        preamble: input.preamble ?? null,
        automatic: input.automatic,
        account: context,
        resources: { ids: [], skillPaths: [...(variant?.skillPaths ?? []), ...defaultSkillPaths(variant?.dir, capabilities.contributions)], promptPaths: [] },
        variantExtensions: variant?.extensionPaths ?? [],
        inline: [
          ...firstPartyFor(root, capabilities.contributions),
          runLineageJoin(root, runId),
          this.options.subagents.extension(runId),
          this.monitors.extension(runId),
          { name: 'image-pruning', factory: imagePruning() },
          { name: COMPACTION_CHECKPOINT_EXTENSION, factory: compactionCheckpoint({ initialTodo: continuation?.todo, planInstructions: checkpointPlanInstructions }) },
          ...(allow.includes(TODO_WRITE) ? [{ name: TODO_REMINDER_EXTENSION, factory: todoReminder({ initialTodo: continuation?.todo }) }] : []),
          ...(sliceEnabled ? [{ name: WORK_SLICE_EXTENSION, factory: workSliceGuard({ policy: slicePolicy, state: sliceState, preserveCompactionsOnStart: carriedCompactions !== undefined, onRefuse: (event, reason) => { if (typeof event.toolCallId === 'string') run.emit('tool.refused', { toolCallId: event.toolCallId, name: event.toolName, code: 'work_slice', reason: reason.slice(0, 2000) }) } }) }] : []),
          // A goal continues a reply the model ended (ADR-0072).
          ...(goalController ? [{ name: GOAL_EXTENSION, factory: goalLoop({
            controller: goalController,
            check: launchSwitchOff('XINGULAR_COMPLETION_CHECK') ? null : sessionCheckModel,
            sliceEnded: () => sliceEnabled && sliceState.endedBy !== null,
            recordUsage: (message) => goalParams.goal?.recordUsage?.(message),
            onEvent: (event) => run.emit('extension.notice', { kind: 'notify', level: 'info', extension: GOAL_EXTENSION, text: goalNotice(event) })
          }) }] : [])
        ],
        ...(plugins && loadPlugins ? { plugins: { loading: loadPlugins, loaded: (extensions) => plugins.loaded(extensions) } } : {}),
        activatedPlugins: (ids) => updateRun(root, runId, (record) => { record.activatedPlugins = ids }),
        system,
        ...(sliceEnabled ? { slice: { state: sliceState, maxToolCalls: slicePolicy.maxToolCalls } } : {}),
        ...(goalController ? { goal: goalHandle } : {}),
        // A command sends no request of its own, so the context update waits for the next turn.
        update: input.command ? null : update,
        ...(hiddenNotes?.length && !input.command ? { hiddenNotes } : {}),
        ...(this.options.redactSecrets ? { redactSecrets: this.options.redactSecrets } : {}),
        ...(input.command ? { command: input.command } : {})
      }
      const factoryInput: Parameters<SessionFactory>[0] = {
        params,
        allow,
        gate,
        tools,
        runtime: () => this.options.accounts.runtime(context),
        // An unattended run loads no extension, so it has nobody to relay for.
        ...(input.automatic ? {} : { extensions: { ask: (question) => run.requestAnswer(question), notice: (notice) => run.emit('extension.notice', notice) } })
      }
      // A live session serves this run only when everything the run pins is what it was opened with.
      const liveId = input.live ? input.run.sessionId : null
      const pin = liveId ? livePin({
        account: account.id,
        configDir: context.configDir,
        variantScope: variant?.scope ?? null,
        variantVersion: variant?.fingerprint ?? null,
        variantExtensions: params.variantExtensions,
        resources: params.resources,
        capabilities,
        cwd: input.cwd,
        workspaceRoot,
        sessionDir: input.sessionDir,
        plan: Boolean(input.plan),
        allow,
        tools: tools.map((tool) => tool.name),
        gated: input.tools.gated ?? [],
        system,
        model: input.model ?? null,
        effort: input.effort ?? null,
        inline: (params.inline ?? []).map((extension) => extension.name),
        providers: input.providers !== false
      }) : null
      const reused = liveId && pin ? this.live.claim(liveId, pin, runId, historyFile, input.resume?.nativeSessionId) : null
      if (reused) {
        pi = reused
        try {
          await reused.rebind!(factoryInput)
        } catch (error) {
          this.live.discard(liveId!, reused)
          throw error
        }
      } else {
        pi = await this.factory(factoryInput)
        if (liveId && pin && pi.rebind) this.live.hold(liveId, pin, pi, runId, input.sessionDir)
      }
      const held = liveId && this.live.status(liveId)?.activeRunId === runId ? liveId : null
      const opened0 = pi
      const discard = (): void => {
        if (held) this.live.discard(held, opened0)
        else opened0.dispose()
      }
      if (run.finished) {
        discard()
        return { runId, nativeSessionId: null }
      }
      if ((input.requiresImageInput || input.images?.length) && !pi.model?.input.includes('image')) {
        discard()
        pi = undefined
        throw new HarnessError('image_input_unsupported', 'Choose a model that supports images, or remove the image attachments and send again.')
      }
      if (input.resume?.nativeSessionId && pi.sessionId !== input.resume.nativeSessionId) {
        discard()
        pi = undefined
        run.finish('failed', { code: 'native_resume_unavailable', message: 'The saved conversation could not be restored.' })
        throw new HarnessError('native_resume_unavailable', 'The saved conversation could not be restored.')
      }
      // The fallback is a name, not a task step: a refused or failed name never fails the run.
      if (stateEligible && input.autoName !== false && !existingName && !pi.sessionName
        && pi.setSessionName && capabilities.tools.includes(SESSION_NAME)) {
        const name = deriveSessionName(input.text)
        if (name) {
          try {
            if (await gate.check(SESSION_NAME, { name }) === null) pi.setSessionName(name)
          } catch {
            // Session naming is metadata; leave the session unnamed.
          }
        }
      }
      const opened = pi
      const openedModel = pi.model?.id && pi.model.provider ? `${pi.model.provider}/${pi.model.id}` : null
      updateRun(root, runId, (record) => {
        record.nativeSessionId = opened.sessionId
        if (openedModel) record.model = openedModel
        if (opened.thinkingLevel) record.effort = opened.thinkingLevel
      })
      this.options.subagents.register(input, account.id, capabilities, Boolean(pi.sessionManager))
      if (openedModel) this.options.subagents.resolvedModel(runId, openedModel, pi.thinkingLevel)
      // A plan turn ends ready on the last plan.md it wrote, or with no plan (specs/planning, plan-03).
      if (stateEligible || input.plan) params.endTurn = async () => {
        if (input.plan && input.run.relation !== 'subagent') recordPlanOutcome(root, runId)
        if (stateEligible) await recordTurnEnd(root, runId)
      }
      params.settle = () => this.options.subagents.verify(runId, opened.sessionManager ? subagentHistory(opened.sessionManager.getBranch()) : undefined)
      if (held) {
        this.live.started(held, runId)
        this.liveInputs.set(held, structuredClone(input))
        params.release = (close) => this.live.release(held, runId, close)
      }
      void runTurn(run, pi, params).then(() => (sliceEnabled && !input.command ? this.continueSlice({ root, runId, source: input, policy: slicePolicy, compactions: sliceState.compactions }) : undefined))
      return { runId, nativeSessionId: pi.sessionId }
    } catch (error) {
      if (pi) {
        if (input.live && this.live.status(input.run.sessionId)?.activeRunId === runId) this.live.discard(input.run.sessionId, pi)
        else pi.dispose()
      }
      if (error instanceof HarnessError && error.code === 'native_resume_unavailable') throw error
      const message = error instanceof Error ? error.message : String(error)
      log('session failed to start', message)
      run.finish('failed', { code: error instanceof HarnessError ? error.code : 'provider_unavailable', message })
      return { runId, nativeSessionId: null }
    }
  }
}
