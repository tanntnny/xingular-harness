// Everything a host process can ask of the harness, by name. Each method takes one JSON object
// and returns JSON; the in-process API these call is the same one a Node application uses
// directly. Methods are grouped by the part of the harness they belong to.
import { parseReviewComments, withReviewComments } from '../changes/reviewComments'
import { ensureSharedDir, nativeConfig } from '../accounts/env'
import { audit, readAudit, summaryAuthentication } from '../accounts/store'
import type { Effort } from '../core/effort'
import { HarnessError, invalid } from '../core/errors'
import { openLinkTarget } from '../core/links'
import * as capabilities from '../capabilities/api'
import { loadRun as loadCapabilitySnapshot } from '../capabilities/runSnapshot'
import { capabilitySet } from '../capabilities/runSnapshot'
import type { Harness } from '../harness'
import { PACKAGE_VERSION } from '../core/version'
import { checkForUpdate, findPackageRoot } from '../update/check'
import type { CallerContext } from '../core/caller'
import * as plugins from '../plugins/api'
import { BUILTIN_PLUGIN_REGISTRY } from '../plugins/builtin'
import * as install from '../plugins/install'
import * as proposals from '../plugins/proposals'
import { attribution } from '../context/attribution'
import { runDetails } from '../context/runDetails'
import { compile, load, render, type Launch } from '../prompt/compile'
import { continuationOf } from '../sessions/continuation'
import * as control from '../sessions/control'
import { listCommands } from '../commands/list'
import { selectHistory } from '../sessions/history'
import { endSession, pauseSession } from '../sessions/sessionControl'
import { sessionStatuses } from '../sessions/sessionStatus'
import { pinsAmong, setPin } from '../sessions/pins'
import { runsSince } from '../sessions/runIndex'
import { findRun, listRuns, loadRun, pendingDecisions, readEvents, runFamily, snapshot, updateRun } from '../sessions/runStore'
import type { SubagentInput } from '../sessions/subagents'
import type { SessionRunInput } from '../sessions/sessions'
import type { RemoteInterfaceChoice } from '../remote/addresses'
import type { TerminalPrepareInput } from '../terminal/terminals'
import { todoOf } from '../tools/todo'
import { dispatch } from '../tools/dispatch'
import { listSkills } from '../tools/defaultSkills'
import * as components from '../variant/components'
import { materialise, type VariantChoice } from '../variant/materialise'
import { ALL_PRESET_IDS, parsePresetId, PRESETS, resolvePreset } from '../presets/presets'
import { inspectPreset } from '../presets/inspect'
import { inspectAgent } from '../spaces/inspect'
import { migrateSpaceScopes, resetPresetVariant, seedPresetVariants, seedVariant } from '../variant/seed'
import { foundationId, foundationVariant, normalizeSpaceId, SPACE_IDS, type SpaceId } from '../spaces/foundation'
import * as variants from '../variant/store'
import { PI_SURFACE, type Variant } from '../variant/surface'
import { applyEdit, autotrigger, VariantError, validate } from '../variant/variant'
import { optional, text, type Params } from './params'
import { questionOptionSchema } from '../sessions/contracts'
import type { QuestionInput } from '../sessions/registry'
import type { Handler } from './rpc'
import { filesMethods } from '../files/methods'
import { syncMethods } from './syncMethods'
const questionAnswer = (value: unknown): { selected: string[]; text?: string; notes?: Record<string, string> } => {
  const answer = value && typeof value === 'object' && !Array.isArray(value) ? value as Params : {}
  return {
    selected: Array.isArray(answer.selected) ? answer.selected.filter((label: unknown): label is string => typeof label === 'string') : [],
    ...(typeof answer.text === 'string' && answer.text ? { text: answer.text } : {}),
    ...(answer.notes && typeof answer.notes === 'object' && !Array.isArray(answer.notes)
      ? { notes: Object.fromEntries(Object.entries(answer.notes).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) }
      : {})
  }
}
/**
 * A question an application's tool asks the person in a live run (`runs.requestAnswer`): the same shape a Harness
 * tool asks with, minus anything only the Harness's own `ask_user` may set.
 */
export const questionRequest = (params: Params): QuestionInput => {
  if (!Array.isArray(params.options)) throw invalid('options must be an array.')
  return {
    question: text(params, 'question'),
    ...(typeof params.summary === 'string' && params.summary.trim() ? { summary: params.summary.trim() } : {}),
    options: params.options.map((option: unknown) => {
      const parsed = questionOptionSchema.omit({ sketch: true }).safeParse(option)
      if (!parsed.success) throw invalid('Each option needs a label.')
      return parsed.data
    }),
    multiSelect: params.multiSelect === true,
    allowText: params.allowText === true,
    userOnly: params.userOnly === true
  }
}
const sessionRef = (params: Params): control.SessionRef => ({ sessionDir: text(params, 'sessionDir'), sessionFile: optional(params, 'sessionFile'), cwd: optional(params, 'cwd') })
const pluginScope = (params: Params): plugins.PluginScope => ({ cwd: optional(params, 'cwd'), accountId: optional(params, 'accountId'), agentId: optional(params, 'agentId'), projectId: optional(params, 'projectId') })

const variantOf = (value: unknown): Variant => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('variant must be an object of path → text.')
  const out: Variant = {}
  for (const [path, body] of Object.entries(value as Record<string, unknown>)) {
    if (typeof body !== 'string') throw invalid(`${path} must be text.`)
    out[path] = body
  }
  return out
}

/** Validates a variant without throwing: its census, or every problem. */
function check(variant: Variant): { ok: true; census: ReturnType<typeof validate> } | { ok: false; problems: string[] } {
  try {
    return { ok: true, census: validate(PI_SURFACE, variant) }
  } catch (error) {
    return { ok: false, problems: error instanceof VariantError ? error.problems : [error instanceof Error ? error.message : String(error)] }
  }
}

/** A space as `spaces.list` reports it: its registry entry and the Foundation its agent builds on. */
function spaceSummary(space: SpaceId): typeof PRESETS[SpaceId] & { foundation: ReturnType<typeof foundationId> } {
  return { ...PRESETS[space], foundation: foundationId(space) }
}

/** The space a request names, by `space` or the old `preset`, mapped to its id (bench → workbench, office → chat). */
function spaceParam(params: Params, required: false): SpaceId | null
function spaceParam(params: Params, required: true): SpaceId
function spaceParam(params: Params, required: boolean): SpaceId | null {
  const value = optional(params, 'space') ?? optional(params, 'preset')
  if (!value) {
    if (required) throw invalid('Name a space: chat, code or bench.')
    return null
  }
  const space = normalizeSpaceId(value)
  if (!space) throw invalid(`Unknown space '${value}'. Choose one of: chat, code, bench.`)
  return space
}

export function methods(harness: Harness): Record<string, Handler> {
  const { accounts, approvals, runs, sessions, terminals, env } = harness
  const root = (): string => env.root
  const remoteOf = (sessionId: string) => {
    const remote = harness.remotes.forLive(sessionId)
    if (!remote) throw new HarnessError('not_found', 'This session has no live session to control from a phone. Start a run with live: true first.')
    return remote
  }
  const variantsChanged = (scope: string): void => harness.bus.emit({ type: 'variants.changed', scope })
  const builtins = BUILTIN_PLUGIN_REGISTRY.serverMethods(harness)

  const foundation: Record<string, Handler> = {
    // ---- The harness itself --------------------------------------------------------------------
    'harness.status': () => ({ dataRoot: harness.dataRoot, productName: env.productName, recovery: harness.recovery, activeRuns: runs.activeRunIds() }),
    // Opening the root that is already open changes nothing. A second host on a shared harness must not
    // re-run recovery, which would mark the runs other hosts have in flight as interrupted.
    'harness.open': (params: Params) => {
      const requested = text(params, 'dataRoot')
      if (requested === harness.dataRoot) return harness.recovery
      // The data location is the harness's, not one window's: not while terminal windows are using it.
      if (terminals.windowCount() > 0) throw new HarnessError('harness_busy', 'Terminal windows are using this harness. Close them before changing its data location.')
      return harness.open(requested, Array.isArray(params.agentIds) ? params.agentIds : [])
    },
    'harness.rebuildIndex': () => harness.rebuildIndex(),
    // Read-only: whether npm has a newer version on this package's channel. Installing stays a person's
    // action in their own terminal (`/update`, `xagent update`), so there is no install method.
    'update.status': (params: Params) => checkForUpdate({
      version: PACKAGE_VERSION, stateDir: harness.stateDir, packageRoot: findPackageRoot(), fresh: params.fresh === true
    }),

    // Personal shells are host-backed person actions, not model tools.
    'personalShell.status': () => harness.personalShells.status(),
    'personalShell.create': (params: Params) => harness.personalShells.create(params as any),
    'personalShell.attach': (params: Params) => harness.personalShells.attach(text(params, 'id'), params.cursor ?? null),
    'personalShell.write': (params: Params) => harness.personalShells.write(text(params, 'id'), params.data),
    'personalShell.resize': (params: Params) => harness.personalShells.resize(text(params, 'id'), params as any),
    'personalShell.close': (params: Params) => harness.personalShells.close(text(params, 'id')),
    // Every shell the caller's host owns, for showing which are open and running. `personalShell.changed` says to read it again.
    'personalShell.list': () => harness.personalShells.list(),
    // The host saw a shell change on its own (one exited); listeners are told to read the list again.
    'personalShell.reportChanged': () => harness.personalShells.reportChanged(),

    // A person's file browsing of a project: a host action, never a model tool, and paths stay inside the project.
    ...filesMethods(root),

    // Which agent-presence effects a person wants: the browser overlay, the desktop overlay, the terminal glow.
    'presence.config': () => harness.presence.config(),
    'presence.configure': (params: Params) => harness.presence.configure(params),

    // ---- Accounts --------------------------------------------------------------------------------
    'accounts.list': () => accounts.overview(),
    'accounts.find': (params: Params) => accounts.find(text(params, 'accountId')),
    'accounts.resolve': (params: Params) => accounts.resolve(optional(params, 'accountId'), optional(params, 'poolId')),
    'accounts.create': (params: Params) => accounts.create(text(params, 'label'), optional(params, 'authKind') ?? 'subscription'),
    'accounts.rename': (params: Params) => accounts.rename(text(params, 'accountId'), text(params, 'label')),
    'accounts.setDefault': (params: Params) => accounts.setDefault(text(params, 'accountId')),
    'accounts.remove': (params: Params) => accounts.remove(text(params, 'accountId')),
    'accounts.savePool': (params: Params) => accounts.savePool(params.pool),
    'accounts.removePool': (params: Params) => accounts.removePool(text(params, 'poolId')),
    'accounts.audit': (params: Params) => readAudit(accounts.dir, optional(params, 'accountId'), typeof params.limit === 'number' ? params.limit : 100),
    // A line in the account audit log for something the application did with the account (pinning a session to it).
    'accounts.record': (params: Params) => audit(accounts.dir, optional(params, 'accountId'), text(params, 'action'), typeof params.detail === 'string' ? params.detail : ''),
    'accounts.nativeConfig': () => nativeConfig(accounts.dir),
    // The folder every account shares, created if no account has linked it yet.
    'accounts.sharedDir': () => ensureSharedDir(accounts.dir),
    'accounts.refresh': (params: Params) => accounts.refresh(optional(params, 'accountId')),
    'accounts.loginStart': (params: Params) => accounts.loginStart(text(params, 'accountId'), text(params, 'provider'), optional(params, 'method')),
    'accounts.loginStatus': (params: Params) => accounts.loginStatus(text(params, 'accountId')),
    'accounts.loginRespond': (params: Params) => accounts.loginRespond(text(params, 'loginId'), text(params, 'promptId'), typeof params.value === 'string' ? params.value : null),
    'accounts.loginCancel': (params: Params) => accounts.loginCancel(text(params, 'accountId'), optional(params, 'loginId')),
    'accounts.setApiKey': (params: Params) => accounts.setApiKey(text(params, 'accountId'), text(params, 'key'), text(params, 'provider')),
    'accounts.removeProvider': (params: Params) => accounts.removeProvider(text(params, 'accountId'), text(params, 'provider')),
    'accounts.signOut': (params: Params) => accounts.signOut(text(params, 'accountId')),
    'accounts.providers': () => accounts.providers(),
    'accounts.models': (params: Params) => accounts.models(optional(params, 'accountId')),
    // The same list after fetching the newest provider catalogues, so a recently released model appears.
    'accounts.refreshModels': (params: Params) => accounts.refreshModels(optional(params, 'accountId')),
    'accounts.defaultModel': (params: Params) => accounts.defaultModel(optional(params, 'accountId')),
    'accounts.selection': (params: Params) => accounts.selection(text(params, 'accountId')),
    'accounts.select': (params: Params) => accounts.select(text(params, 'accountId'), {
      ...(typeof params.model === 'string' ? { model: params.model } : {}),
      ...(typeof params.effort === 'string' ? { effort: params.effort as Effort } : {})
    }),
    'accounts.authentication': () => summaryAuthentication(accounts.dir),
    'accounts.status': (params: Params) => accounts.status(optional(params, 'accountId')),

    // ---- Shared reply work-slice settings --------------------------------------------------------
    'workSlice.settings.get': () => harness.workSliceSettings.read(),
    'workSlice.settings.update': (params: Params) => harness.workSliceSettings.update(params.maxCompactions),

    // ---- Standing approvals ----------------------------------------------------------------------
    'approvals.get': () => approvals.read(),
    'approvals.setAuto': (params: Params) => approvals.setAuto(text(params, 'key'), params.on === true),
    'approvals.setOutsideWorkspace': (params: Params) => approvals.setOutsideWorkspace(params.on === true),
    'approvals.setToolGroup': (params: Params) => {
      const group = text(params, 'group')
      if (!/^[a-z][a-z0-9-]*$/.test(group)) throw invalid('A valid tool group is required.')
      return params.on === true ? approvals.allowTool(text(params, 'key'), `group:${group}`) : approvals.revokeTool(text(params, 'key'), `group:${group}`)
    },
    'approvals.remember': (params: Params) => approvals.remember(text(params, 'sessionId'), text(params, 'target')),
    'approvals.forget': (params: Params) => approvals.forget(text(params, 'sessionId'), text(params, 'target')),
    'approvals.forgetSession': (params: Params) => approvals.forgetSession(text(params, 'sessionId')),

    // ---- Spaces: Chat, Code and Bench (specs/spaces). `presets.*` are the same methods. ----------
    'spaces.list': () => SPACE_IDS.map(spaceSummary),
    'spaces.get': (params: Params) => spaceSummary(spaceParam(params, true)),
    'spaces.seed': (params: Params) => {
      const requested = optional(params, 'space') ?? optional(params, 'preset')
      if (requested) {
        const space = spaceParam(params, true)
        if (!variants.head(root(), space)) {
          variants.seed(root(), space, seedVariant(root(), { agentId: space }), `Initial ${space} agent`)
          variantsChanged(space)
        }
      } else {
        seedPresetVariants(root())
        for (const migrated of migrateSpaceScopes(root())) variantsChanged(migrated)
      }
      return { seeded: Object.fromEntries(ALL_PRESET_IDS.map((preset) => [preset, variants.head(root(), PRESETS[preset].defaultVariantScope)?.fingerprint ?? ''])) }
    },
    // A space's agents (its own and forks), and making or removing a fork (spaces-06).
    'spaces.agents': (params: Params) => {
      const space = spaceParam(params, true)
      return variants.agentsOf(root(), space, PRESETS[space].defaultAgent)
    },
    'spaces.fork': (params: Params) => {
      const space = spaceParam(params, true)
      const agent = variants.fork(root(), space, optional(params, 'from') ?? space, text(params, 'name'))
      variantsChanged(agent.scope)
      return agent
    },
    'spaces.removeAgent': (params: Params) => {
      const scope = text(params, 'scope')
      variants.removeFork(root(), scope)
      variantsChanged(scope)
      return { removed: scope }
    },
    'presets.list': () => SPACE_IDS.map(spaceSummary),
    'presets.get': (params: Params) => resolvePreset(optional(params, 'preset')),
    'presets.seed': (params: Params) => foundation['spaces.seed']!(params),
    'spaces.reset': (params: Params) => foundation['presets.reset']!({ preset: spaceParam(params, true) }),
    'spaces.inspect': (params: Params) => foundation['agents.inspect']!({ ...params, space: spaceParam(params, true) }),
    // What any agent (a space's own, a fork, or a subagent profile) gives the model, for any build (specs/agent-inspection).
    'agents.inspect': (params: Params) => inspectAgent(harness, {
      space: optional(params, 'space') ?? optional(params, 'preset'),
      scope: optional(params, 'scope'),
      version: optional(params, 'version'),
      defaults: optional(params, 'defaults'),
      profile: optional(params, 'profile'),
      cwd: optional(params, 'cwd'),
      accountId: optional(params, 'accountId'),
      projectId: optional(params, 'projectId'),
      agentId: optional(params, 'agentId'),
      model: optional(params, 'model'),
      context: params.context as CallerContext | undefined,
      launch: params.launch as Launch | undefined,
      tools: Array.isArray(params.tools) ? params.tools.filter((item): item is string => typeof item === 'string') : undefined,
      connections: params.connections !== false
    }),

    // What a preset tells the model, section by section, with who owns each part. Read-only.
    'presets.inspect': (params: Params) => inspectPreset(harness, {
      preset: text(params, 'preset'),
      cwd: optional(params, 'cwd'),
      accountId: optional(params, 'accountId'),
      projectId: optional(params, 'projectId'),
      agentId: optional(params, 'agentId'),
      model: optional(params, 'model'),
      context: params.context as CallerContext | undefined,
      launch: params.launch as Launch | undefined,
      tools: Array.isArray(params.tools) ? params.tools.filter((item): item is string => typeof item === 'string') : undefined,
      connections: params.connections !== false
    }),
    // Puts the preset's own c1, c2 and c4 back as a new version; `variants.restore` undoes it.
    'presets.reset': (params: Params) => {
      const space = normalizeSpaceId(parsePresetId(text(params, 'preset')))!
      const result = resetPresetVariant(root(), space)
      if (result.changed) variantsChanged(space)
      return result
    },

    // ---- Variants: the eight components that shape an agent ---------------------------------
    'variants.surface': () => PI_SURFACE,
    'variants.list': () => variants.scopes(root()).map((scope) => {
      const head = variants.head(root(), scope)
      return { scope, head, version: head ? variants.versionRecord(root(), scope, head.fingerprint) : null }
    }),
    'variants.get': (params: Params) => {
      const scope = text(params, 'scope')
      const head = variants.head(root(), scope)
      const fp = optional(params, 'version') ?? head?.fingerprint ?? null
      if (!fp) return { scope, head: null, version: null, variant: null, plugins: [] }
      const variant = variants.readVersion(root(), scope, fp)
      return {
        scope, head, version: variants.versionRecord(root(), scope, fp), variant, plugins: harness.trust.review(variant), probeCode: harness.trust.probeCode(scope),
        // What Bench shows per file, and whether a release left the head unable to build (fv-04, fv-05).
        space: variants.spaceOf(root(), scope), foundation: variants.foundationOf(root(), scope),
        files: variants.fileStates(root(), scope, fp), ...variants.rebaseStatus(root(), scope),
        drafts: variants.drafts(root(), scope)
      }
    },
    // The three texts of a pinned file: the base it was edited from, today's Foundation default, and its own.
    'variants.baseCompare': (params: Params) => {
      const scope = text(params, 'scope')
      return variants.baseComparison(root(), scope, variants.resolveRef(root(), scope, optional(params, 'version') ?? 'head'), text(params, 'path'))
    },
    'variants.drafts': (params: Params) => variants.drafts(root(), text(params, 'scope')),
    // Makes a draft (or any version) the head. Plugin code in it must be trusted first.
    'variants.adopt': (params: Params) => {
      const scope = text(params, 'scope')
      const fp = variants.resolveRef(root(), scope, text(params, 'version'))
      const head = variants.adopt(root(), scope, fp, (variant) => harness.trust.review(variant).filter((plugin) => !plugin.trusted).map((plugin) => plugin.path), optional(params, 'note') ?? undefined)
      variantsChanged(scope)
      return head
    },
    'variants.reject': (params: Params) => {
      const scope = text(params, 'scope')
      const draft = variants.reject(root(), scope, variants.resolveRef(root(), scope, text(params, 'version')))
      variantsChanged(scope)
      return draft
    },
    'variants.lineage': (params: Params) => variants.lineage(root(), text(params, 'scope')),
    'variants.compare': (params: Params) => variants.compare(root(), text(params, 'scope'), text(params, 'from'), text(params, 'to')),
    'variants.validate': (params: Params) => {
      const variant = variantOf(params.variant)
      const repaired = params.repair === true ? autotrigger(PI_SURFACE, variant) : []
      return { ...check(variant), repaired, variant }
    },
    // A whole variant, or an edit of the head that names only the files it changes (null removes one).
    // `inherit` names Foundation files to take the default for again; `rebase` keeps pinned text on the
    // new default ("keep mine"); `draft: true` saves without moving the head (fv-02, fv-04, fv-07).
    'variants.save': (params: Params) => {
      const scope = text(params, 'scope')
      const from = optional(params, 'from')
      const base = from ? variants.readVersion(root(), scope, variants.resolveRef(root(), scope, from)) : variants.headVariant(root(), scope)?.variant ?? {}
      const variant = params.variant !== undefined ? variantOf(params.variant) : applyEdit(base, (params.edit ?? {}) as Record<string, string | null>)
      const names = (value: unknown): string[] => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
      const space = variants.spaceOf(root(), scope)
      if (names(params.inherit).length) {
        if (!space) throw invalid('Only a space\'s agent inherits from a Foundation.')
        const defaults = foundationVariant(space)
        for (const rel of names(params.inherit)) {
          if (defaults[rel] === undefined) throw invalid(`${rel} has no Foundation default.`)
          variant[rel] = defaults[rel]!
        }
      }
      if (params.repair === true) autotrigger(PI_SURFACE, variant)
      const source = { kind: params.source === 'import' ? 'import' as const : 'edit' as const, note: optional(params, 'note') ?? undefined, components: Array.isArray(params.components) ? params.components : undefined }
      const options = { rebase: names(params.rebase) }
      if (params.draft === true) {
        const saved = variants.saveDraft(root(), scope, variant, source, options)
        variantsChanged(scope)
        return { ...saved.record, draft: saved.draft }
      }
      const record = variants.commit(root(), scope, variant, source, options)
      variantsChanged(scope)
      return record
    },
    'variants.restore': (params: Params) => {
      const scope = text(params, 'scope')
      const head = variants.restore(root(), scope, variants.resolveRef(root(), scope, text(params, 'version')), optional(params, 'note') ?? undefined)
      variantsChanged(scope)
      return head
    },
    // Names a version (a fingerprint, a short prefix or another tag); a tag already in use moves.
    'variants.tag': (params: Params) => {
      const scope = text(params, 'scope')
      const tags = variants.tag(root(), scope, text(params, 'name'), variants.resolveRef(root(), scope, text(params, 'version')))
      variantsChanged(scope)
      return tags
    },
    'variants.untag': (params: Params) => {
      const scope = text(params, 'scope')
      const tags = variants.untag(root(), scope, text(params, 'name'))
      variantsChanged(scope)
      return tags
    },
    'variants.tags': (params: Params) => variants.tags(root(), text(params, 'scope')),
    'variants.resolve': (params: Params) => {
      const scope = text(params, 'scope')
      const fp = variants.resolveRef(root(), scope, text(params, 'ref'))
      return { fingerprint: fp, version: variants.versionRecord(root(), scope, fp) }
    },
    // A new head built from the current one with some components taken from an earlier version.
    'variants.revert': (params: Params) => {
      const scope = text(params, 'scope')
      const from = variants.resolveRef(root(), scope, text(params, 'from'))
      const selectors = Array.isArray(params.components) ? params.components.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0) : []
      const record = variants.revertComponents(root(), scope, from, selectors, optional(params, 'note') ?? undefined)
      variantsChanged(scope)
      return record
    },
    // A first version: the variant given, or one built from what shaped the caller before variants.
    'variants.seed': (params: Params) => {
      const scope = text(params, 'scope')
      const variant = params.variant !== undefined ? variantOf(params.variant) : seedVariant(root(), { agentId: optional(params, 'agentId') ?? scope, projectId: optional(params, 'projectId'), instructions: typeof params.instructions === 'string' ? params.instructions : '' })
      const head = variants.seed(root(), scope, variant, optional(params, 'note') ?? undefined)
      variantsChanged(scope)
      return head
    },
    'variants.legacy': (params: Params) => seedVariant(root(), { agentId: optional(params, 'agentId'), projectId: optional(params, 'projectId'), instructions: typeof params.instructions === 'string' ? params.instructions : '' }),
    'variants.trusted': () => harness.trust.list(),
    'variants.trust': (params: Params) => {
      const scope = text(params, 'scope')
      const variant = variants.headVariant(root(), scope)?.variant ?? {}
      const path = text(params, 'path')
      const body = typeof params.text === 'string' ? params.text : variant[path]
      if (typeof body !== 'string') throw invalid('That plugin file is not in the harness.')
      const entry = harness.trust.grant(body, path, scope)
      variantsChanged(scope)
      return entry
    },
    'variants.untrust': (params: Params) => {
      harness.trust.revoke(text(params, 'hash'))
      harness.bus.emit({ type: 'variants.changed' })
    },
    'variants.setProbeCode': (params: Params) => {
      const scope = text(params, 'scope')
      harness.trust.setProbeCode(scope, params.on === true)
      variantsChanged(scope)
    },
    // The component library (skills, rules and prompts kept as files), and adding one to a variant.
    'variants.components': () => components.list(root()),
    'variants.readComponent': (params: Params) => components.read(root(), text(params, 'id')),
    'variants.writeComponent': (params: Params) => {
      const saved = components.write(root(), text(params, 'id'), text(params, 'content'), text(params, 'hash'))
      harness.bus.emit({ type: 'plugins.changed' })
      return saved
    },
    'variants.removeComponent': (params: Params) => {
      const id = text(params, 'id')
      const result = components.remove(root(), id, typeof params.hash === 'string' ? params.hash : null)
      if (id.startsWith('skills/')) plugins.forgetSkill(harness, id.slice('skills/'.length))
      harness.bus.emit({ type: 'plugins.changed' })
      return result
    },
    'variants.createComponent': async (params: Params) => {
      const kind = text(params, 'kind') as components.ComponentKind
      const name = text(params, 'name')
      if (kind === 'skills') await plugins.assertSkillNamesFree(harness, [components.componentSlug(name)], pluginScope(params))
      const items = components.create(root(), kind, name)
      harness.bus.emit({ type: 'plugins.changed' })
      return items
    },
    'variants.importComponents': async (params: Params) => {
      const kind = (optional(params, 'kind') ?? 'skills') as components.ComponentKind
      const items = Array.isArray(params.items) ? params.items : []
      if (kind === 'skills') {
        const names = items.flatMap((item) => item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string' ? [components.componentSlug((item as { name: string }).name)] : [])
        await plugins.assertSkillNamesFree(harness, names, pluginScope(params))
      }
      const result = components.importItems(root(), kind, items)
      harness.bus.emit({ type: 'plugins.changed' })
      return result
    },
    'variants.importSkillFolder': async (params: Params) => {
      const path = text(params, 'path')
      const { name } = components.skillFolderOf(path)
      await plugins.assertSkillNamesFree(harness, [name], pluginScope(params))
      const items = components.importSkillFolder(root(), path)
      harness.bus.emit({ type: 'plugins.changed' })
      return items
    },
    'variants.addComponent': (params: Params) => {
      const scope = text(params, 'scope')
      const base = params.variant !== undefined ? variantOf(params.variant) : variants.headVariant(root(), scope)?.variant ?? {}
      const variant = components.addToVariant(root(), base, text(params, 'id'))
      return { variant, ...check(variant) }
    },
    'variants.installComponent': (params: Params) => {
      const scope = text(params, 'scope')
      const id = text(params, 'id')
      const current = variants.headVariant(root(), scope)
      if (!current) throw invalid('This scope has no saved variant.')
      const item = components.list(root()).find(candidate => candidate.id === id)
      if (!item) throw invalid('That component is no longer in the library.')
      if (item.kind === 'prompts') throw invalid('Prompts stay in the library and cannot be added to a variant.')
      if (components.isInVariant(root(), current.variant, id)) return { fingerprint: current.fingerprint, alreadyPresent: true }
      const variant = components.addToVariant(root(), current.variant, id)
      const record = variants.commit(root(), scope, variant, { kind: 'edit', note: `Added library component ${id}`, components: [id] })
      variantsChanged(scope)
      return { fingerprint: record.fingerprint, alreadyPresent: false }
    },
    'variants.materialise': (params: Params) => {
      const built = materialise(root(), params.variant as VariantChoice, { trust: harness.trust })
      return { ...built, files: undefined }
    },

    // ---- What a session calls, on behalf of a caller the host names -------------------------------
    'harness.call': (params: Params) => dispatch(env, (params.context ?? {}) as CallerContext, text(params, 'call'), params.params ?? {}, { variantDir: optional(params, 'variantDir') }),

    // ---- The compiled prompt -----------------------------------------------------------------------
    'context.compile': (params: Params) => {
      const variant = params.variant ? materialise(root(), params.variant as VariantChoice, { trust: harness.trust }) : null
      const pack = compile(env, (params.context ?? {}) as CallerContext, (params.launch ?? {}) as Launch, variant)
      return params.render ? { pack, text: render(env, pack) } : pack
    },
    'context.runPack': (params: Params) => load(root(), text(params, 'runId')),
    'context.runDetails': (params: Params) => runDetails(root(), text(params, 'runId')),
    // What the request was made of: one row per contributor, reconciled to the provider's figure.
    'context.attribution': (params: Params) => attribution(env, text(params, 'runId')),

    // ---- Plugins: everything that shapes a session, and the trust a working folder's code needs ---
    // A host that is not a Node program describes its own parts here instead of in the options.
    'plugins.describe': (params: Params) => {
      harness.describe(Array.isArray(params.plugins) ? params.plugins : [])
      harness.bus.emit({ type: 'plugins.changed' })
      return { described: [...harness.applicationPlugins] }
    },
    'plugins.proposals.create': (params: Params) => proposals.create(root(), params.name, params.description, params.files),
    'plugins.proposals.list': () => proposals.list(root()),
    'plugins.proposals.preview': (params: Params) => proposals.preview(root(), text(params, 'id')),
    'plugins.proposals.reject': (params: Params) => proposals.reject(root(), text(params, 'id'), text(params, 'hash')),
    'plugins.proposals.accept': (params: Params) => proposals.accept(harness, text(params, 'id'), text(params, 'hash')),
    'plugins.list': (params: Params) => plugins.list(harness, pluginScope(params)),
    'plugins.get': async (params: Params) => (await plugins.list(harness, pluginScope(params))).find((plugin) => plugin.id === text(params, 'pluginId')) ?? null,
    'plugins.attach': (params: Params) => plugins.attach(harness, { ...pluginScope(params), id: text(params, 'id'), scope: params.scope ?? null }, true),
    'plugins.detach': (params: Params) => plugins.attach(harness, { ...pluginScope(params), id: text(params, 'id'), scope: params.scope ?? null }, false),
    'plugins.install': (params: Params) => install.install(harness, { ...pluginScope(params), source: text(params, 'source') }),
    'plugins.remove': (params: Params) => install.remove(harness, { ...pluginScope(params), pluginId: text(params, 'pluginId') }),
    'plugins.update': (params: Params) => install.update(harness, { ...pluginScope(params), pluginId: optional(params, 'pluginId') }),
    'plugins.configure': (params: Params) => plugins.configure(harness, { ...pluginScope(params), pluginId: text(params, 'pluginId'), settings: (params.settings && typeof params.settings === 'object' ? params.settings : {}) as Record<string, unknown> }),
    'plugins.forgetAgent': (params: Params) => plugins.forgetAgent(harness, text(params, 'agentId')),
    'plugins.inventory': (params: Params) => plugins.inventoryFor(harness, { ...pluginScope(params), context: (params.context ?? {}) as CallerContext, launch: (params.launch ?? {}) as Launch, tools: params.tools, connections: params.connections, variant: (params.variant ?? null) as VariantChoice | null }),
    'plugins.trust': (params: Params) => plugins.trust(harness, { cwd: optional(params, 'cwd'), accountId: optional(params, 'accountId'), hash: text(params, 'hash') }),
    'plugins.untrust': (params: Params) => plugins.untrust(harness, { cwd: optional(params, 'cwd'), accountId: optional(params, 'accountId'), hash: text(params, 'hash') }),

    // ---- Capabilities: the caller-facing view over the existing stores -------------------------
    'capabilities.list': (params: Params) => capabilities.list(harness, pluginScope(params)),
    'capabilities.inventory': (params: Params) => capabilities.inventory(harness, { ...pluginScope(params), context: (params.context ?? {}) as CallerContext, launch: (params.launch ?? {}) as Launch, tools: Array.isArray(params.tools) ? params.tools : [], connections: params.connections }),
    'capabilities.attach': (params: Params) => capabilities.switchCapability(harness, { ...pluginScope(params), id: text(params, 'id'), scope: params.scope ?? null }, true),
    'capabilities.detach': (params: Params) => capabilities.switchCapability(harness, { ...pluginScope(params), id: text(params, 'id'), scope: params.scope ?? null }, false),
    'capabilities.resolve': (params: Params) => capabilities.resolve(harness, { ...pluginScope(params), tools: Array.isArray(params.tools) ? params.tools.filter((item: unknown): item is string => typeof item === 'string') : [] }),
    'capabilities.run': (params: Params) => loadCapabilitySnapshot(root(), text(params, 'runId')),
    'capabilities.intersect': (params: Params) => capabilities.toolIntersection(
      capabilitySet(params.parent),
      capabilitySet(params.assignee),
      params.tools === undefined ? undefined : Array.isArray(params.tools) ? params.tools.filter((item: unknown): item is string => typeof item === 'string') : []
    ),

    // ---- Links: what a person's click opens, and with which system handler ---------------------------
    // A person's action, not a model tool: nothing here is in `HARNESS_TOOLS`, so the gate is untouched.
    'links.open': (params: Params) => openLinkTarget(text(params, 'target'), { base: optional(params, 'base'), opener: harness.linkOpener }),

    // ---- Runs --------------------------------------------------------------------------------------
    'nextSteps.dismiss': (params: Params) => runs.dismissNextSteps({ sessionId: text(params, 'sessionId'), runId: text(params, 'runId'), offerId: text(params, 'offerId') }),
    'runs.load': (params: Params) => snapshot(root(), text(params, 'runId')),
    'runs.family': (params: Params) => runFamily(root(), text(params, 'runId')),
    'runs.find': (params: Params) => findRun(root(), text(params, 'runId')),
    'runs.list': (params: Params) => listRuns(root(), params.filter ?? {}),
    // Ids of the runs one session, agent, or account made since an instant, oldest first.
    'runs.since': (params: Params) => runsSince(root(), { session: optional(params.filter ?? {}, 'session'), agent: optional(params.filter ?? {}, 'agent'), account: optional(params.filter ?? {}, 'account') }, optional(params, 'since')),
    'runs.events': (params: Params) => readEvents(root(), text(params, 'runId')),
    'runs.pending': (params: Params) => pendingDecisions(readEvents(root(), text(params, 'runId'))),
    'runs.todo': (params: Params) => todoOf(readEvents(root(), text(params, 'runId'))),
    // Pre-rename name; kept for one release so existing hosts keep working.
    'runs.checklist': (params: Params) => todoOf(readEvents(root(), text(params, 'runId'))),
    'runs.continuation': (params: Params) => continuationOf(root(), text(params, 'runId'), optional(params, 'sessionDir')),
    'runs.active': () => runs.activeRunIds(),
    'runs.interrupt': async (params: Params) => {
      const runId = text(params, 'runId')
      loadRun(root(), runId)
      await runs.interrupt(runId)
      return loadRun(root(), runId)
    },
    // A message the person sends into a live reply. It reaches the model after the current step;
    // `message.steered` marks the moment, and a message the run never takes is reported by its end.
    // A hidden steer is the harness's own text, saved as a hidden message instead (ADR-0089).
    'runs.steer': async (params: Params) => {
      const runId = text(params, 'runId')
      const comments = params.hidden === true ? undefined : parseReviewComments(params.reviewComments)
      const message = typeof params.text === 'string' ? params.text : ''
      if (!message.trim() && !comments) throw invalid('text is required.')
      await runs.steer(runId, withReviewComments(message, comments), params.hidden === true ? { hidden: true } : undefined)
      if (comments) updateRun(root(), runId, (record) => { record.reviewComments = [...(record.reviewComments ?? []), ...comments] })
      return { runId }
    },
    // What the application reports into a live run, and an approval it asks a person for.
    'runs.emit': (params: Params) => {
      const run = runs.active(text(params, 'runId'))
      if (!run) throw new HarnessError('run_not_active', 'This run is not active.')
      run.emit(params.type, params.payload ?? {})
    },
    'runs.requestApproval': async (params: Params) => {
      const run = runs.active(text(params, 'runId'))
      if (!run) throw new HarnessError('run_not_active', 'The requesting run has ended.')
      const decision = await run.requestApproval({
        target: text(params, 'target'),
        action: typeof params.action === 'string' ? params.action : '',
        ...(typeof params.screenshotRef === 'string' ? { screenshotRef: params.screenshotRef } : {}),
        ...(params.operation ? { operation: params.operation } : {}),
        standing: params.standing === 'none' || params.standing === 'switch' ? params.standing : 'full',
        ...(typeof params.timeoutMs === 'number' ? { timeoutMs: params.timeoutMs } : {})
      })
      return { decision }
    },
    'runs.requestAnswer': async (params: Params) => {
      const run = runs.active(text(params, 'runId'))
      if (!run) throw new HarnessError('run_not_active', 'The asking run has ended.')
      return run.requestAnswer(questionRequest(params))
    },
    'runs.resolveApproval': (params: Params) => runs.resolveApproval(text(params, 'runId'), text(params, 'approvalId'), params.decision),
    'runs.answerQuestion': (params: Params) => runs.answerQuestion(text(params, 'runId'), text(params, 'questionId'), questionAnswer(params.answer)),
    'runs.answerQuestions': (params: Params) => {
      if (!Array.isArray(params.answers)) throw invalid('answers must be an array.')
      runs.answerQuestions(text(params, 'runId'), text(params, 'batchId'), params.answers.map((item: Params) => ({ questionId: text(item, 'questionId'), answer: questionAnswer(item.answer) })))
    },

    // ---- Sessions ----------------------------------------------------------------------------------
    'sessions.spawnSubagent': (params: Params) => sessions.spawnSubagent(params as SubagentInput),
    'sessions.run': (params: Params) => sessions.run(params as SessionRunInput),
    // Live sessions (ADR-0083): Pi sessions kept open between the runs of a conversation.
    'sessions.live': () => ({ sessions: sessions.liveSessions() }),
    'sessions.close': (params: Params) => sessions.closeLive(text(params, 'sessionId')),
    // Where each saved history stands, for a session list: working, waiting, paused, failed or idle. Paused is a
    // run a person interrupted; `sessions.run { continueFrom }` continues it.
    'sessions.status': (params: Params) => {
      if (!Array.isArray(params.nativeSessionIds) || !params.nativeSessionIds.every((id: unknown) => typeof id === 'string')) throw invalid('nativeSessionIds must be an array of strings.')
      return { sessions: sessionStatuses({ root: root(), nativeSessionIds: params.nativeSessionIds, live: sessions.liveSessions(), sessionDir: optional(params, 'sessionDir') }) }
    },
    'sessions.pause': (params: Params) => pauseSession({ runs, sessions, terminals }, text(params, 'sessionId')),
    'sessions.end': (params: Params) => endSession({ runs, sessions, terminals }, text(params, 'sessionId')),
    'sessions.followUp': (params: Params) => sessions.followUp(text(params, 'sessionId'), typeof params.text === 'string' ? params.text : '', params.context, params.reviewComments),
    // Remote control of a host's live session from a phone (page 15). These are host calls: starting a
    // pairing and allowing a device are decisions of the person at the host's screen (INV-RC-7).
    'sessions.share.grant': (params: Params) => harness.sessionSharing.grant(text(params, 'sessionId')),
    'sessions.share.stop': (params: Params) => harness.sessionSharing.stop(text(params, 'id')),
    'sessions.remoteControl.status': (params: Params) => remoteOf(text(params, 'sessionId')).status(),
    'sessions.remoteControl.status.wait': (params: Params) => remoteOf(text(params, 'sessionId')).waitStatus(params.revision as number | undefined),
    'sessions.remoteControl.start': (params: Params) => {
      const choice = optional(params, 'interface') ?? 'auto'
      if (!['auto', 'tailscale', 'lan'].includes(choice)) throw invalid('Choose auto, tailscale or lan.')
      return remoteOf(text(params, 'sessionId')).start(choice as RemoteInterfaceChoice)
    },
    'sessions.remoteControl.stop': (params: Params) => remoteOf(text(params, 'sessionId')).stop(),
    'sessions.remoteControl.rotate': (params: Params) => remoteOf(text(params, 'sessionId')).rotate(),
    'sessions.remoteControl.confirm': (params: Params) => {
      if (typeof params.allow !== 'boolean') throw invalid('A pairing request id and a boolean choice are required.')
      return remoteOf(text(params, 'sessionId')).confirm(text(params, 'requestId'), params.allow)
    },
    'sessions.followUp.clear': (params: Params) => ({ removed: sessions.live.clearQueue(text(params, 'sessionId')) }),
    'sessions.history': (params: Params) => ({ sessionFile: selectHistory({ sessionDir: text(params, 'sessionDir'), resume: params.resume ?? null }) }),
    // Session pins (specs/session-pins): a person's bookmark on one saved session in one catalog. A turn never
    // reads them, so they are not part of a run, a prompt or a snapshot.
    'sessions.pins.list': (params: Params) => ({ pins: pinsAmong({ root: root() }, text(params, 'catalogId'), params.sessionIds) }),
    'sessions.pins.set': async (params: Params) => {
      const pin = await setPin({ root: root() }, { catalogId: params.catalogId, sessionId: params.sessionId, pinned: params.pinned, catalog: params.catalog })
      return { sessionId: text(params, 'sessionId'), pinned: Boolean(pin), pinnedAt: pin?.pinnedAt ?? null }
    },
    // The commands that need no model act on the saved history; see sessions/control.ts.
    'sessions.tree': (params: Params) => control.tree(sessionRef(params)),
    'sessions.navigate': (params: Params) => { sessions.live.yieldHistory({ sessionDir: sessionRef(params).sessionDir }); return control.navigate({ ...sessionRef(params), entryId: text(params, 'entryId') }) },
    'sessions.fork': (params: Params) => control.fork({ ...sessionRef(params), entryId: text(params, 'entryId'), targetDir: text(params, 'targetDir') }),
    'sessions.clone': (params: Params) => control.clone({ ...sessionRef(params), targetDir: text(params, 'targetDir') }),
    'sessions.rename': (params: Params) => { sessions.live.yieldHistory({ sessionDir: sessionRef(params).sessionDir }); return control.rename({ ...sessionRef(params), name: text(params, 'name') }) },
    // The name Pi holds for a saved history, for a host that shows it without reading the file.
    'sessions.name': (params: Params) => control.sessionName(sessionRef(params)),
    'sessions.lastReply': (params: Params) => control.lastReply(sessionRef(params)),
    'sessions.export': (params: Params) => control.exportJsonl({ ...sessionRef(params), path: text(params, 'path') }),
    // Each structured turn loads its resources fresh; this reloads what lives between turns.
    'sessions.reload': async () => {
      await harness.hooks.reload()
      return { reloaded: true }
    },

    // ---- Commands ----------------------------------------------------------------------------------
    'commands.list': async (params: Params) => listCommands(await plugins.list(harness, pluginScope(params))),

    // The skills a session for this account, folder and agent can load: what the terminal's `$` lists.
    'skills.list': async (params: Params) => {
      const scope = pluginScope(params)
      const [listed, loading] = await Promise.all([plugins.list(harness, scope), plugins.loadingFor(harness, scope)])
      const contributions = listed.flatMap((plugin) => plugin.contributions.filter((item) => item.state === 'on').map((item) => item.id))
      const head = scope.agentId ? variants.head(root(), scope.agentId) : null
      const variantDir = head && scope.agentId ? variants.versionPath(root(), scope.agentId, head.fingerprint) : null
      return listSkills(variantDir, contributions, loading?.skillPaths ?? [])
    },

    // One skill's text for a person reading it. The path comes from the plugin list, never from the caller.
    'skills.read': async (params: Params) => {
      const scope = pluginScope(params)
      const pluginId = text(params, 'pluginId')
      const name = text(params, 'name')
      const plugin = (await plugins.list(harness, scope)).find((candidate) => candidate.id === pluginId)
      const item = plugin?.contributions.find((entry) => entry.kind === 'skill' && entry.name === name)
      if (!plugin || !item?.path) throw invalid('That skill is not part of this plugin.')
      return { name: item.name, description: item.description, path: item.path, content: components.readSkillText(item.path) }
    },

    // ---- Terminal sessions -------------------------------------------------------------------------
    'terminal.prepare': (params: Params) => terminals.prepare(params as TerminalPrepareInput),
    'terminal.send': (params: Params) => terminals.send({ sessionId: text(params, 'sessionId'), runId: optional(params, 'runId'), text: text(params, 'text'), context: params.context }),
    'terminal.input': (params: Params) => terminals.input(text(params, 'sessionId'), typeof params.data === 'string' ? params.data : ''),
    'terminal.state': (params: Params) => terminals.state(text(params, 'sessionId')),
    'terminal.dispose': (params: Params) => terminals.dispose(text(params, 'sessionId')),
    // ADR-0083 phase 3: a client terminal's reply may outlive its window.
    'terminal.detach': (params: Params) => terminals.detach(text(params, 'sessionId')),
    'terminal.detached': () => ({ sessions: terminals.detached() }),
    'terminal.takeRelaunch': (params: Params) => terminals.takeRelaunch(text(params, 'sessionId')),

    ...syncMethods(harness)
  }

  const overlap = Object.keys(foundation).find(name => name in builtins)
  if (overlap) throw new Error(`Server method ${overlap} is owned by both Foundation and a built-in plugin.`)
  return { ...builtins, ...foundation }
}
