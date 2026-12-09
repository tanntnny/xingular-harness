// The harness, assembled: Pi sessions on isolated accounts, versioned variants that shape
// them, refinement that improves those variants from evidence, a compiled prompt, project notes,
// tools, and connected apps. An application embeds one of these and adds its own prompt
// sections, tools, and policy; nothing here knows what that application is.
import { inspectAgent } from './spaces/inspect'
import { Subagents } from './sessions/subagentService'
import { Monitors } from './monitor/monitors'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { Accounts } from './accounts/accounts'
import { Hub, type HubOptions } from './hub/hub'
import * as capabilities from './capabilities/api'
import { syncCases } from './cases/store'
import { LocalArtifactStore, type ArtifactStore } from './artifacts/store'
import { importOpenUiCards } from './artifacts/importOpenUi'
import { ensureSharedDir, isolateProcess } from './accounts/env'
import { fileSecretStore, type SecretStore } from './accounts/secrets'
import { Bus, log } from './core/bus'
import { DEFAULT_PRODUCT_NAME, EMPTY_DIRECTORY, type Directory, type HarnessEnv } from './core/env'
import { HarnessError } from './core/errors'
import { readJsonOr } from './core/fs'
import { closeIndex } from './core/index'
import { openWithSystem, type LinkOpener } from './core/links'
import { ConnectedApps } from './mcp/service'
import { GoogleAuth } from './google/auth'
import type { AppOAuthClients } from './mcp/types'
import { migrateConnectionScopes } from './mcp/scopeMigration'
import { Lessons } from './history/lessons'
import * as recall from './history/recall'
import type { RefineHost } from './refine/host'
import { Refinements } from './refine/service'
import { configureBuiltins } from './variant/components'
import { migrateVariantLayout } from './variant/migrate'
import { migrateSpaceScopes } from './variant/seed'
import { VariantTrust } from './variant/trust'
import * as notes from './wiki/notes'
import * as pluginApi from './plugins/api'
import * as pluginInstall from './plugins/install'
import * as pluginProposals from './plugins/proposals'
import * as attachments from './plugins/attachments'
import { BUILTIN_PLUGIN_REGISTRY, HARNESS_PLUGINS } from './plugins/builtin'
import { createCapabilityRequests } from './plugins/capabilityRequests'
import { World } from './world/world'
import { Presence } from './presence/presence'
import { Doctor } from './doctor/service'
import { builtinChecks } from './doctor/checks'
import { diagnosticProbe } from './doctor/probe'
import type { Resolver } from './plugins/discover'
import { Hooks } from './plugins/hooks'
import { packageFolders, Plugins } from './plugins/plugins'
import type { PluginDescriptor } from './plugins/types'
import { approvalKey, Approvals } from './sessions/approvals'
import type { ToolPolicy } from './sessions/policy'
import { RunRegistry } from './sessions/registry'
import { WorkSliceSettingsStore } from './sessions/workSliceSettings'
import { markInterruptedRuns, reconcileStaleRuns } from './sessions/runStore'
import type { SessionFactory } from './sessions/runner'
import { Sessions } from './sessions/sessions'
import { SideQuestions } from './sessions/sideQuestions'
import { Terminals, type TerminalAssets } from './terminal/terminals'
import { RemoteSessions } from './remote/sessionRemotes'
import { SessionSharing } from './server/sessionSharing'
import { ArtifactSharing, type ArtifactSharingOptions } from './artifacts/share/service'
import type { RemoteControlOptions } from './remote/service'
import { Worktrees } from './worktrees/service'
import { Usage } from './usage/service'
import { UsageLimits } from './usage/limits/service'
import { indexRunUsage, syncUsage } from './usage/ledger'
import { AnnotationCapture } from './annotations/capture'
import { LiveAnnotate } from './annotations/live/service'
import type { WorktreesOptions } from './worktrees/types'
import { PersonalShells } from './personalShell/service'
import type { PersonalShellBackend } from './personalShell/contracts'
import { DeviceRegistry } from './sync/devices'
import { SyncEngine } from './sync/engine'
import { PeerServer } from './sync/peerTransport'
import { createSessionsSyncAdapter } from './sync/adapters/sessionsAdapter'
import { createTreeSyncAdapter, createWikiSyncAdapter, HostSyncOutbox } from './sync/adapters/storeAdapters'
import { SessionHandoffService } from './handoff/service'
import { PeerRemoteAttach } from './remote/peerAttach'
import { pauseSession } from './sessions/sessionControl'

export interface HarnessOptions {
  /** Disable the generic backend when a host supplies its own browser tools. */
  browser?: boolean
  /** Enables the Brave extension bridge when a host supplies its own isolated browser. */
  browserExtension?: { port?: number }
  /**
   * The host's own browser, when it has one a person already uses (the App's built-in browser). It is the default browser of
   * a run until a person chooses another in Browser settings, and it answers the Brave extension's named operations, so
   * the same snapshot refs, approvals and refusals apply. A host that returns null for a session has no browser there.
   */
  browserHost?: import('./browser').BrowserPartOptions['host']
  /** Disable the generic desktop control when a host supplies its own computer tools. */
  desktop?: boolean
  hub?: HubOptions
  /** Where remote control listens; tests bind loopback here (page 15). */
  remoteControl?: RemoteControlOptions
  /** Where share links listen; the computer's own addresses by default. */
  artifactSharing?: ArtifactSharingOptions
  /** Where knowledge and history live. May be set later with `open`. */
  dataRoot?: string | null
  /** Device-local state that never belongs in the data root: accounts, approvals, connections, sockets. */
  stateDir: string
  /**
   * Where account identity lives: the registry, each account's Pi folder, and the shared settings.
   * Defaults to `<state dir>/accounts`. A launch that points it at another state's folder signs in
   * as that state's accounts, so it must pair it with that state's secret store.
   */
  accountsDir?: string
  /** Where credentials are kept. Defaults to an owner-only file in the state directory. */
  secrets?: SecretStore
  /** How the harness names itself to a model. */
  productName?: string
  directory?: Directory
  policy?: ToolPolicy
  /** Replaces Pi, for tests. */
  sessionFactory?: SessionFactory
  /** Where refinement executions work and with what; without it, a temporary copy of the task's source and Pi's own tools. */
  refineHost?: RefineHost
  /** Where the built commands a terminal session runs are, when they are not beside this package. */
  assets?: TerminalAssets
  /** @deprecated Ignored. The Harness-owned OpenTUI frontend is the only terminal. */
  piProgram?: () => string | null
  /** Folders of built-in skills, prompts, and rules for the component library, each laid out like `registry/`. */
  builtins?: string[]
  /**
   * The application's own parts, described as plugins: which tools, prompt sections and tool
   * groups each one provides. Data only; it changes what is listed, never what runs.
   */
  plugins?: PluginDescriptor[]
  /** Replaces Pi's own search for extensions, skills, prompts and themes, for tests. */
  resolver?: Resolver
  /**
   * The application's own registered OAuth clients, so a connector it publishes needs no client
   * from the person. Only a catalog entry listed in `ids` can use one, and nothing is stored.
   */
  oauthClients?: AppOAuthClients
  /** Replaces how a plugin's hooks file is read as a module, for tests. */
  hookImporter?: (address: string) => Promise<unknown>
  /** Where managed worktrees are made, the prefix of branches they get, and how many `prune` keeps. */
  worktrees?: WorktreesOptions
  /** How a link a person clicked reaches the operating system. Defaults to the system's own opener. */
  linkOpener?: LinkOpener
  /** Person-controlled interactive shells supplied by a host. */
  personalShell?: PersonalShellBackend
}

/** What starting on a data root found and repaired. */
export interface Recovery {
  interruptedRuns: number
  /** The runs marked interrupted, which the application may continue with `continueFrom`. */
  interruptedRunIds: string[]
  /** Notes in the Wiki. */
  reindexedPages: number
  /** Where an earlier Wiki's memory, facts and revisions were moved, when they were. */
  legacyWiki?: string | null
  /** Set when the storage migration failed; the old data is left as it was. */
  migrationError: string | null
}

class Env implements HarnessEnv {
  dataRoot: string | null
  readonly bus: Bus

  constructor(
    dataRoot: string | null,
    readonly directory: Directory,
    readonly productName: string,
    bus: Bus
  ) {
    this.dataRoot = dataRoot
    this.bus = bus
  }

  get root(): string {
    if (!this.dataRoot) throw new HarnessError('data_root_missing', 'Choose a data location first.', 'Open Settings → Projects and Storage.')
    return this.dataRoot
  }
}

export class Harness {
  /** The periodic liveness check, started once with recovery (PROP-0041). */
  private staleRuns?: NodeJS.Timeout
  private readonly browserEnabled: boolean
  private readonly desktopEnabled: boolean
  readonly hub: Hub
  readonly bus = new Bus()
  readonly env: Env
  readonly stateDir: string
  /** Shared, device-level defaults for the reply work-slice guard. */
  readonly workSliceSettings: WorkSliceSettingsStore
  /** The account registry, account Pi folders and their shared settings; usually `<state dir>/accounts`. */
  readonly accountsDir: string
  readonly policy: ToolPolicy
  /** How a link a person clicked reaches the operating system (page 10, `links.open`). */
  readonly linkOpener: LinkOpener
  readonly personalShells: PersonalShells
  readonly accounts: Accounts
  readonly approvals: Approvals
  readonly runs: RunRegistry
  readonly apps: ConnectedApps
  /** Unified OAuth 2.0 + PKCE auth for the built-in Google Workspace MCP server. */
  readonly google: GoogleAuth
  readonly plugins: Plugins
  /** Code plugins gave the harness to run after memory, the Wiki or history changed. */
  readonly hooks: Hooks
  /** Every part described as a plugin: the harness's own, then the application's. */
  descriptors: readonly PluginDescriptor[] = HARNESS_PLUGINS
  applicationPlugins: ReadonlySet<string> = new Set()
  readonly subagents: Subagents
  /** Background commands of the runs; each dies with its run (ADR-0097). */
  readonly monitors: Monitors
  readonly sessions: Sessions
  /** The shared artifact store: typed, versioned objects a person and an agent both edit. */
  readonly artifacts: ArtifactStore
  /** Tool-free, run-backed questions over a redacted projection of the main conversation. */
  readonly sideQuestions: SideQuestions
  /** Web, browser and computer tools (page 13). */
  readonly world: World
  /** What the agent is doing in a browser or on the desktop, said as it happens, and which surfaces show it. */
  readonly presence: Presence
  /** Which plugin code in variants a person trusted. */
  readonly trust: VariantTrust
  /** Refinement: improving a variant from evidence of how it ran. */
  readonly refine: Refinements
  /** Reflection on finished runs, when the `lessons` plugin is on (page 08). */
  readonly lessons: Lessons
  refineHost: RefineHost | null
  readonly terminals: Terminals
  /** The remote-control pairings, one per conversation: a terminal's and a host's live session's (page 15). */
  readonly remotes: RemoteSessions
  readonly sessionSharing: SessionSharing
  readonly artifactSharing: ArtifactSharing
  /** Persistent device identity, E2EE Sync Vault, peer server, session handoff, and remote attach. */
  readonly devices: DeviceRegistry
  readonly sync: SyncEngine
  readonly hostSyncOutbox: HostSyncOutbox
  readonly peerServer: PeerServer
  readonly handoff: SessionHandoffService
  readonly peerAttach: PeerRemoteAttach
  readonly doctor: Doctor
  /** Usage analytics over the derived ledger, and the provider limits last reported. */
  readonly usage: Usage
  readonly usageLimits: UsageLimits
  /** Managed git worktrees sessions can work in (PROP-0016). */
  readonly worktrees: Worktrees
  /** The terminal's visible browser for capturing page notes (PROP-0017). */
  readonly noteCapture: AnnotationCapture
  /** Page notes on their way to a session (PROP-0018). */
  /** Annotate live (ADR-0106): the journal, the toolbar pump and the review of one live session. */
  readonly liveAnnotate: LiveAnnotate
  /** Resolves when what was loaded in the background at construction is in place. */
  readonly ready: Promise<void>
  recovery: Recovery = { interruptedRuns: 0, interruptedRunIds: [], reindexedPages: 0, migrationError: null }

  constructor(options: HarnessOptions) {
    this.browserEnabled = options.browser !== false
    this.desktopEnabled = options.desktop !== false
    this.stateDir = options.stateDir
    this.accountsDir = options.accountsDir ?? join(this.stateDir, 'accounts')
    mkdirSync(this.stateDir, { recursive: true })
    this.workSliceSettings = new WorkSliceSettingsStore(this.stateDir)
    // Before anything can start a session: no inherited credential, no `~/.pi`.
    isolateProcess(this.accountsDir)
    this.env = new Env(options.dataRoot || null, options.directory ?? EMPTY_DIRECTORY, options.productName ?? DEFAULT_PRODUCT_NAME, this.bus)
    this.hub = new Hub(this, options.hub)
    this.policy = options.policy ?? {}
    this.linkOpener = options.linkOpener ?? openWithSystem
    this.personalShells = new PersonalShells(options.personalShell, () => this.bus.emit({ type: 'personalShell.changed' }))
    configureBuiltins(options.builtins ?? [])
    this.trust = new VariantTrust(this.stateDir)
    this.refineHost = options.refineHost ?? null
    const secrets = options.secrets ?? fileSecretStore(join(this.stateDir, 'secrets.json'))
    this.accounts = new Accounts({ dir: this.accountsDir, secrets, bus: this.bus })
    this.approvals = new Approvals(this.stateDir, this.bus)
    this.usageLimits = new UsageLimits({ accounts: this.accounts, root: () => this.env.dataRoot })
    // Response headers are the free, always-fresh limit signal; the account runtime reports them here.
    this.accounts.observeModels = (models, accountId) => this.usageLimits.observeModels(models, accountId)
    this.usage = new Usage({ root: () => this.env.root, accounts: this.accounts })
    this.monitors = new Monitors()
    this.runs = new RunRegistry({
      root: () => this.env.root,
      automatic: async (run, target, operation, standing) => {
        if (standing === 'workspace') {
          const facts = (await this.policy.approval?.({ run, target, operation })) ?? {}
          if (facts.unattended || facts.readOnly) return null
          if (this.approvals.isAuto(approvalKey(run))) return 'always'
          return this.approvals.read().outsideWorkspace ? 'remembered' : null
        }
        if (standing === 'switch') return this.approvals.isAuto(approvalKey(run)) ? 'always' : null
        return this.approvals.automatic(run, target, (await this.policy.approval?.({ run, target, operation })) ?? {})
      },
      redact: (event) => this.apps.connections.redactEvent(event),
      ended: (runId, sessionId) => {
        this.monitors.stopRun(runId)
        void this.liveAnnotate?.runEnded(runId).catch((error) => log('annotate live', error instanceof Error ? error.message : String(error)))
        this.apps.revokeRun(runId, sessionId)
      }
    })
    this.monitors.onChange = (runId) => this.bus.emit({ type: 'monitors.changed', runId })
    this.google = new GoogleAuth({
      stateDir: this.stateDir,
      secrets,
      bus: this.bus,
      productName: this.env.productName,
      oauthClients: options.oauthClients ?? null,
      linkOpener: this.linkOpener
    })
    this.apps = new ConnectedApps({ env: this.env, stateDir: this.stateDir, secrets, bus: this.bus, runs: this.runs, policy: this.policy, oauthClients: options.oauthClients, google: this.google })
    this.plugins = new Plugins({ stateDir: this.stateDir, bus: this.bus, resolver: options.resolver, attachments: () => (this.env.dataRoot ? attachments.load(this.env.dataRoot) : null), packagesDir: () => (this.env.dataRoot ? join(this.env.dataRoot, 'plugins') : null), libraryDir: () => (this.env.dataRoot ? join(this.env.dataRoot, 'registry') : null) })
    this.hooks = new Hooks({
      stateDir: this.stateDir,
      bus: this.bus,
      // A hook runs for everyone or not at all, so only what is on everywhere and trusted counts.
      // The shared folder stands in for an account: packages are the same for all of them.
      wanted: async () => {
        if (!this.env.dataRoot) return []
        const shared = ensureSharedDir(this.accountsDir)
        // A hook comes only with a package: one kept beside the data, or one the shared settings
        // name. With neither there is nothing to look for, and Pi is not loaded to find that out.
        const named = readJsonOr<{ packages?: unknown }>(join(shared, 'settings.json'), {}).packages
        if (!packageFolders(join(this.env.dataRoot, 'plugins')).length && !(Array.isArray(named) && named.length)) return []
        return (await this.plugins.loading({ cwd: this.stateDir, agentDir: shared, caller: {} })).hooks
      },
      call: (connection, tool, args) => this.apps.callUnattended(connection, tool, args ?? {}),
      importFile: options.hookImporter
    })
    let reloadTimer: ReturnType<typeof setTimeout> | null = null
    this.bus.on((notice) => {
      if (notice.type !== 'plugins.changed' || reloadTimer) return
      // Several changes arrive together when a plugin is installed or switched; one reload covers them.
      reloadTimer = setTimeout(() => {
        reloadTimer = null
        void this.hooks.reload()
      }, 50)
      reloadTimer.unref?.()
    })
    this.describe(options.plugins ?? [])
    this.worktrees = new Worktrees(this.stateDir, options.worktrees)
    this.noteCapture = new AnnotationCapture({ stateDir: this.stateDir })
    this.liveAnnotate = new LiveAnnotate({ stateDir: this.stateDir, capture: this.noteCapture, legacyRoot: () => this.env.root, onChange: (sessionId) => this.bus.emit({ type: 'annotations.changed', sessionId, ids: [] }) })
    this.subagents = new Subagents(this.env, this.runs, (input) => this.sessions.run(input), { descriptors: () => HARNESS_PLUGINS })
    this.artifacts = new LocalArtifactStore(() => this.env.root, (id) => {
      this.bus.emit({ type: 'artifacts.changed', id })
      void this.artifactSharing?.artifactChanged(id)
    })
    this.artifactSharing = new ArtifactSharing({ stateDir: this.stateDir, store: () => this.artifacts, options: options.artifactSharing })
    void this.artifactSharing.resume().catch(() => undefined)
    this.sessions = new Sessions({
      subagents: this.subagents,
      monitors: this.monitors,
      artifacts: this.artifacts,
      env: this.env,
      accounts: this.accounts,
      runs: this.runs,
      policy: this.policy,
      broker: this.apps,
      plugins: this.plugins,
      resolveCapabilities: (caller, tools, cwd, choices) => capabilities.resolve(this, { agentId: caller.agentId ?? null, projectId: caller.projectId ?? null, cwd, tools, choices: choices ?? null }),
      capabilityRequests: createCapabilityRequests(this, BUILTIN_PLUGIN_REGISTRY),
      fullPermission: (run) => this.approvals.isAuto(approvalKey(run)),
      factory: options.sessionFactory,
      trust: this.trust,
      worktrees: this.worktrees,
      workSliceSettings: this.workSliceSettings,
      redactSecrets: () => this.apps.connections.knownSecrets()
    })
    this.sideQuestions = new SideQuestions({ env: this.env, sessions: this.sessions, runs: this.runs })
    this.presence = new Presence({ stateDir: this.stateDir, bus: this.bus })
    this.world = new World({ root: () => this.env.root, stateDir: this.stateDir, secrets, presence: this.presence, browser: this.browserEnabled ? undefined : false, desktop: this.desktopEnabled ? undefined : false, browserExtension: options.browserExtension, browserHost: options.browserHost, annotations: { live: () => this.liveAnnotate, bridge: () => this.noteCapture.bridge } })
    // The harness's own world tools come first; a tool an application provides under the same name is not added again.
    this.sessions.provide(this.world.provider())
    this.doctor = new Doctor({
      checks: context => builtinChecks(this, context, secrets, options.assets),
      probe: (context, signal, action) => diagnosticProbe(this, context, signal, action)
    })
    const refineRuntime = { root: () => this.env.root, runs: this.runs, run: (input: Parameters<Sessions['run']>[0]) => this.sessions.run(input) }
    this.refine = new Refinements({ root: () => this.env.root, bus: this.bus, trust: this.trust, host: () => this.refineHost, runtime: refineRuntime })
    this.lessons = new Lessons({ root: () => this.env.root, runtime: refineRuntime })
    this.remotes = new RemoteSessions({ root: () => this.env.root, runs: this.runs, sessions: this.sessions, productName: this.env.productName, allowTool: (target) => { this.approvals.allowTool('pi', target) }, ...(options.remoteControl ? { remoteControl: options.remoteControl } : {}) })
    this.sessionSharing = new SessionSharing({ live: (id) => !!this.sessions.live.status(id), makePort: (id) => this.remotes.livePort(id), onEnd: (listener) => this.sessions.live.onEnd(listener) })
    this.devices = new DeviceRegistry(this.stateDir, secrets)
    this.sync = new SyncEngine(() => this.env.dataRoot, this.stateDir, this.devices, secrets)
    this.hostSyncOutbox = new HostSyncOutbox()
    this.sync.registerAdapter(createSessionsSyncAdapter(() => this.env.dataRoot))
    this.sync.registerAdapter(createWikiSyncAdapter(() => this.env.dataRoot))
    this.sync.registerAdapter(createTreeSyncAdapter({ namespace: 'harness:artifacts', subDir: 'artifacts', enabled: (c) => c.policy.defaults.artifacts, getRoot: () => this.env.dataRoot }))
    this.sync.registerAdapter(createTreeSyncAdapter({ namespace: 'harness:pins', subDir: 'pins', enabled: () => true, getRoot: () => this.env.dataRoot }))
    this.sync.registerAdapter(createTreeSyncAdapter({ namespace: 'harness:variants', subDir: 'variants', enabled: (c) => c.policy.defaults.variants, getRoot: () => this.env.dataRoot }))
    this.sync.registerAdapter(this.hostSyncOutbox)
    this.peerServer = new PeerServer(this.devices)
    this.sync.attachPeerServer(this.peerServer)
    this.handoff = new SessionHandoffService({
      dataRoot: () => this.env.dataRoot,
      stateDir: this.stateDir,
      sync: this.sync,
      pauseActiveSession: async (sessionId) => {
        if (this.sessions.live.status(sessionId)) await pauseSession(this, sessionId)
      }
    })
    this.peerAttach = new PeerRemoteAttach({
      sync: this.sync,
      listLiveIds: () => this.sessions.live.list().map((entry) => entry.sessionId),
      makePort: (sessionId) => this.remotes.livePort(sessionId),
      onPullRequest: async (sessionId, requesterDeviceId) => {
        const root = this.env.dataRoot
        if (!root) throw new HarnessError('not_found', 'No data root is open.')
        const threadDir = join(root, 'solo', 'threads', sessionId)
        const sessionDir = join(threadDir, 'pi')
        const meta = readJsonOr<{ preset?: string | null; projectId?: string | null } | null>(join(threadDir, 'meta.json'), null)
        const cwd = join(threadDir, 'workspace')
        const sent = await this.handoff.send({
          sessionId,
          targetDeviceId: requesterDeviceId,
          space: meta?.preset === 'code' ? 'code' : 'chat',
          cwd,
          sessionDir,
          projectId: meta?.projectId ?? null,
          hostThreadDir: threadDir,
          moveAndResume: false
        })
        return { handoffId: sent.handoffId, delivery: sent.delivery }
      }
    })
    this.terminals = new Terminals({ presence: this.presence, remotes: this.remotes, sessionSharing: this.sessionSharing, trust: this.trust, monitors: this.monitors, artifacts: this.artifacts, artifactSharing: this.artifactSharing, subagents: this.subagents, sideQuestions: this.sideQuestions, resolveCapabilities: (caller, tools, cwd, choices) => capabilities.resolve(this, { agentId: caller.agentId ?? null, projectId: caller.projectId ?? null, cwd, tools, choices: choices ?? null }), env: this.env, stateDir: this.stateDir, workSliceSettings: this.workSliceSettings, accounts: this.accounts, runs: this.runs, approvals: this.approvals, apps: this.apps, policy: this.policy, bus: this.bus, plugins: this.plugins, usage: this.usage, usageLimits: this.usageLimits, presetInspect: (params) => inspectAgent(this, { ...params, space: params.preset }), pluginControl: { list: (scope) => pluginApi.list(this, scope), attach: (params, on) => pluginApi.attach(this, params, on), trust: (scope) => pluginApi.trust(this, scope), untrust: (scope) => pluginApi.untrust(this, scope), configure: (params) => pluginApi.configure(this, params), install: params => pluginInstall.install(this, params), remove: params => pluginInstall.remove(this, params), forgetSkill: name => pluginApi.forgetSkill(this, name), proposals: { list: () => pluginProposals.list(this.env.root), preview: id => pluginProposals.preview(this.env.root, id), accept: (id, hash) => pluginProposals.accept(this, id, hash), reject: (id, hash) => pluginProposals.reject(this.env.root, id, hash) } }, assets: options.assets, hub: this.hub, world: this.world, doctor: this.doctor, worktrees: this.worktrees, noteCapture: this.noteCapture, liveAnnotate: this.liveAnnotate, refine: this.refine, sessionService: this.sessions })
    this.ready = this.apps.start().catch((error) => log('connected apps', error instanceof Error ? error.message : String(error)))
    this.runs.listen((event, run) => {
      this.accounts.onRunEvent(event, run)
      // Each run is indexed when it ends, so the next turn can already recall it.
      if (event.type === 'completed' || event.type === 'failed') recall.indexRun(this.env.root, event.runId)
      if (run?.trigger === 'doctor') return
      const runEnded = event.type === 'completed' || event.type === 'failed' || (event.type === 'status.changed' && (event.payload as { status?: string }).status === 'interrupted')
      // The usage ledger is derived from the same recorded events; a failure never blocks the run.
      // An interrupted run is indexed too, so its spent tokens are not lost until the next start.
      if (runEnded) indexRunUsage(this.env.root, event.runId)
      if ((event.type === 'completed' || event.type === 'failed') && run) {
        if (event.type === 'completed') this.lessons.consider(run)
        this.hooks.emit({ type: 'history.run.ended', runId: run.id, sessionId: run.sessionId, status: run.status, goal: run.goal ?? null, agentId: run.agentId ?? null, projectId: run.projectId ?? null, startedAt: run.startedAt, endedAt: run.endedAt ?? null, at: event.timestamp })
      }
    })
  }

  get dataRoot(): string | null {
    return this.env.dataRoot
  }

  /** Sets the application's own parts, described as plugins. One with a harness plugin's id is ignored. */
  describe(plugins: readonly PluginDescriptor[]): void {
    const foundation = HARNESS_PLUGINS.filter(plugin => (this.browserEnabled || plugin.id !== 'browser') && (this.desktopEnabled || plugin.id !== 'desktop'))
    const own = new Set(foundation.map((plugin) => plugin.id))
    const supplied = plugins.filter((plugin) => plugin && typeof plugin.id === 'string' && !own.has(plugin.id))
    this.descriptors = [...foundation, ...supplied]
    this.applicationPlugins = new Set(supplied.map((plugin) => plugin.id))
  }

  /**
   * Opens a data root: moves an earlier Wiki's memory and facts aside (once), lays out the Wiki,
   * settles runs that never ended, and refreshes the history index. `agentIds` is accepted for
   * hosts written against earlier versions and is not used.
   */
  open(dataRoot: string, _agentIds: readonly string[] = []): Recovery {
    if (this.hub.busy && this.env.dataRoot !== dataRoot) throw new HarnessError('hub_busy', 'Wait for the hub installation before changing the data location.')
    if (this.env.dataRoot && this.env.dataRoot !== dataRoot) {
      this.sessionSharing.revokeAll()
      closeIndex(this.env.dataRoot)
    }
    this.env.dataRoot = dataRoot
    this.hub.watch(dataRoot)
    const root = dataRoot
    this.hooks.watch(notes.wikiDir(root))
    void this.hooks.reload()
    for (const folder of ['registry/skills', 'registry/prompts', 'registry/rules', 'config', 'runs']) mkdirSync(join(root, folder), { recursive: true })
    let migrationError: string | null = null
    try {
      const moved = migrateVariantLayout(root)
      if (moved.length) log(`renamed ${moved.length} earlier harness folders to variants`)
      const migrated = migrateSpaceScopes(root)
      if (migrated.length) log(`migrated ${migrated.length} space scopes to Foundation overlays`)
    } catch (error) {
      migrationError = error instanceof Error ? error.message : String(error)
      log('variant layout', migrationError)
    }
    mkdirSync(join(root, 'variants'), { recursive: true })
    let legacyWiki: string | null = null
    try {
      legacyWiki = notes.moveLegacy(root)
      if (legacyWiki) log(`moved the earlier Wiki's memory, facts and revisions to ${legacyWiki}`)
      notes.ensureLayout(root, this.env.productName)
    } catch (error) {
      migrationError = error instanceof Error ? error.message : String(error)
      log('Wiki layout', migrationError)
    }
    try {
      migrateConnectionScopes(root, this.stateDir)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      migrationError = migrationError ? `${migrationError}; connector scope migration: ${detail}` : detail
      log('connector scope migration failed', detail)
    }
    let interruptedRunIds: string[] = []
    try {
      interruptedRunIds = markInterruptedRuns(root, `${this.env.productName} stopped before the run settled.`)
    } catch (error) {
      log('run recovery', error instanceof Error ? error.message : String(error))
    }
    try {
      // Runs recorded while nothing was running become searchable.
      recall.sync(root)
    } catch (error) {
      log('recall', error instanceof Error ? error.message : String(error))
    }
    try {
      // Usage rows come from the same run events; the ledger can always be rebuilt from them.
      syncUsage(root)
    } catch (error) {
      log('usage ledger', error instanceof Error ? error.message : String(error))
    }
    try {
      // Saved cases are files first; their table is rebuilt from them.
      syncCases(root)
    } catch (error) {
      log('cases', error instanceof Error ? error.message : String(error))
    }
    // Cards an earlier version kept in the files vault become Data artifacts, once.
    void importOpenUiCards(root, this.artifacts).catch((error) => log('artifacts', error instanceof Error ? error.message : String(error)))
    this.recovery = { interruptedRuns: interruptedRunIds.length, interruptedRunIds, reindexedPages: safeCount(root), migrationError, legacyWiki }
    if (!this.staleRuns) {
      // A reply that stops emitting heartbeats while its process lives is settled here, not left
      // `running` for the next restart (PROP-0041).
      this.staleRuns = setInterval(() => {
        try {
          reconcileStaleRuns(root)
        } catch (error) {
          log('stale run check', error instanceof Error ? error.message : String(error))
        }
      }, 60_000)
      this.staleRuns.unref?.()
    }
    return this.recovery
  }

  /** Rebuilds the history index from the run records. Returns the notes in the Wiki. */
  rebuildIndex(): number {
    recall.sync(this.env.root)
    syncUsage(this.env.root)
    syncCases(this.env.root)
    const count = safeCount(this.env.root)
    this.recovery = { ...this.recovery, reindexedPages: count }
    return count
  }

  /** Stops live runs and refinements and releases the index. */
  async close(): Promise<void> {
    if (this.staleRuns) clearInterval(this.staleRuns)
    await this.doctor.close()
    this.hub.close()
    await this.refine.close()
    await this.lessons.close()
    await this.terminals.close()
    await this.remotes.close()
    this.sync.stopAutoSync()
    this.peerAttach.close()
    await this.peerServer.stop()
    await this.sessionSharing.close()
    await this.artifactSharing.close()
    this.sessions.close()
    await this.liveAnnotate.closeAll()
    await this.noteCapture.close()
    await this.sideQuestions.close()
    await this.runs.interruptAll()
    this.monitors.close()
    await this.world.close()
    await this.hooks.settled().catch(() => undefined)
    this.hooks.close()
    await this.apps.close()
    if (this.env.dataRoot) closeIndex(this.env.dataRoot)
  }
}

function safeCount(root: string): number {
  try {
    return notes.paths(root).length
  } catch {
    return 0
  }
}

export function createHarness(options: HarnessOptions): Harness {
  const harness = new Harness(options)
  if (options.dataRoot) harness.open(options.dataRoot)
  return harness
}
