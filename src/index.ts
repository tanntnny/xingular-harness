// @xingular/harness: a Pi agent harness built on recursive harnessing (Harness², Apache-2.0,
// Google LLC). Each agent runs on a versioned variant of eight components (system prompt,
// guardrails, memory, tool guidance, subagents, skills, scripts, plugins); refinement improves a
// variant from evidence through Propose–Probe–Compose, blind selection and an experience library.
// Around it: multi-account Pi sessions, a compiled prompt with stable-prefix delivery, project
// notes (the Wiki), history, tools with a gate and standing approvals, and connected apps.
//
// An application embeds it with `createHarness` and extends it through prompt sections, tool
// providers, a tool policy, a secret store, a directory of its own names, a description of its
// own parts as plugins, and a refinement host. Everything else is reachable by path.
export { createHarness, Harness, type HarnessOptions, type Recovery } from './harness'
export { PersonalShells } from './personalShell/service'
export type { PersonalShellBackend, PersonalShellSize, PersonalShellCreate, PersonalShellAttachment, PersonalShellInfo } from './personalShell/contracts'
export { Doctor } from './doctor/service'
export { doctorInputSchema, doctorReportSchema, findingSchema } from './doctor/types'
export type { DoctorCheck, DoctorContext, DoctorFinding, DoctorInput, DoctorProbeContext, DoctorReport, ProviderDiagnostics, CheckResult } from './doctor/types'
export { hubCatalogSchema, hubEntrySchema, hubOverviewSchema, hubReceiptSchema, claudeMarketplaceSourceSchema, claudePluginSourceSchema, type ClaudeMarketplaceSource, type ClaudePluginSource, type HubCatalog, type HubEntry, type HubOverview, type HubReceipt, type MarketplaceSummary } from './hub/schema'

export { Bus, log, type Notice } from './core/bus'
export { PRESENCE_KEY, PRESENCE_QUIET_SCRIPT, PRESENCE_SCRIPT, PRESENCE_VERSION } from './presence/overlayScript'
export { PRESENCE_BLUE } from './presence/palette'
export { PRESENCE_VERBS, presenceLabel, type PresenceConfig, type PresenceCue, type PresenceKind, type PresenceSurface, type PresenceTarget } from './presence/contracts'
export type { PresenceSink } from './presence/presence'
export { EMPTY_DIRECTORY, type Directory, type HarnessEnv } from './core/env'
export { HarnessError, invalid, notFound, toErrorShape, type ErrorShape } from './core/errors'
export { displayPath, extractFilePath, formatLinkLocation, formatPathLabel, isPathLikeLabel, linkLocation, linkOpenCommand, linkTarget, openableTarget, openLink, openLinkTarget, openWithSystem, resolvePathInBases, type LinkLocation, type LinkOpener, type LinkTarget, type OpenedTarget } from './core/links'
export { findBinary, searchPath } from './core/path'

export { fileSecretStore, memorySecretStore, secretKey, type SecretStore } from './accounts/secrets'
export type { Account, AccountsOverview, Pool } from './accounts/store'
export type { AccountLoginSnapshot, ModelOption } from './accounts/accounts'
export type { AccountSelection, SelectionPatch } from './accounts/selection'
export type { Capability, CapabilityCatalogue, CapabilityKind, CapabilityScope, CapabilitySet } from './capabilities/types'
export type { RunCapabilitySnapshot } from './capabilities/runSnapshot'

export type { CallerContext } from './core/caller'
export { dispatch as harnessCall } from './tools/dispatch'

export {
  compile,
  render,
  SECTION_ORDER,
  CONTEXT_MESSAGE_TYPE,
  CONTEXT_SNAPSHOT_KEY,
  type ContextPack,
  type HostSection,
  type HostToolGroup,
  type Launch,
  type Reference,
  type Section
} from './prompt/compile'

export { runEventSchema, runRecordSchema, isActiveStatus, type TodoItem, type RunEvent, type RunEventType, type RunRecord } from './sessions/contracts'
export type { ApprovalFacts, ApprovalPolicy, AutomaticReason } from './sessions/approvals'
export type { ScopeDecision, ToolCall, ToolPolicy } from './sessions/policy'
export type { ActiveRun, ApprovalDecision, ApprovalInput, QuestionAnswer, QuestionInput } from './sessions/registry'
export type { RunFields, SessionRunInput } from './sessions/sessions'
export type { SessionCommand } from './sessions/runner'
export type { SessionRef, SessionTree, SessionTreeEntry } from './sessions/control'
export { CORE_COMMANDS, coreCommand, type CoreCommand, type CoreCommandGroup, type CoreCommandKind, type CoreCommandName, type ListedCommand } from './commands/registry'
export { STANDARD_CONNECTIONS, type StandardSession } from './prompt/standard'
export { SideQuestions, SIDE_QUESTION_INSTRUCTION, buildSideQuestionText, type SideQuestionContext, type SideQuestionRead, type SideQuestionStartInput } from './sessions/sideQuestions'
export type { Effort } from './sessions/runner'

export { describeTool, HARNESS_TOOLS, DEFAULT_TOOL_NAMES, WIKI_WRITE, type HarnessCall, type HarnessToolDefinition } from './tools/definitions'
export type { ToolProvider, ToolResult, ToolSession, ToolSpec } from './tools/types'
export { COMPUTER_SCREENSHOT, COMPUTER_SCREENSHOT_DEFINITION, COMPUTER_SCREENSHOT_UNAVAILABLE, computerScreenshotTool, type ComputerScreenshot, type ComputerScreenshotBackend } from './computer/screenshot'
export { SPAWN_SUBAGENT, SUBAGENT_RELATION } from './tools/spawnSubagent'
export { TODO_WRITE, todoOf, CHECKLIST_WRITE, checklistOf } from './tools/todo'
export { Monitors, MONITOR, MONITOR_WAIT, MONITOR_STOP, MONITOR_TOOLS, type MonitorHost, type MonitorSnapshot } from './monitor/monitors'
export { BUILTIN_PROFILES } from './agents/builtin'
export { PROFILE_COLORS, createProfile, listProfiles, parseProfile, profileDirs, removeProfile, resolveProfile, type AgentProfile, type ProfileColor, type ProfileListing, type ProfileProblem, type ProfileScope, type ProfileSource, type ProfileVariant } from './agents/profiles'
export { continuationOf, type Continuation, type ContinuationBlock } from './sessions/continuation'
export { HlcClock, compareHlc, formatHlc, parseHlc, type HlcStamp } from './sync/hlc'
export {
  blindBlobId,
  computeSas,
  generateVaultKey,
  openVaultBytes,
  openVaultJson,
  sealVaultBytes,
  sealVaultJson,
  sha256Hex,
  unwrapVaultKeyWithPassphrase,
  vaultFingerprint,
  wrapVaultKeyWithPassphrase,
  type WrappedVaultKey
} from './sync/crypto'
export { DeviceRegistry, type DeviceSecrets, type JoinOfferPayload } from './sync/devices'
export { SyncEngine } from './sync/engine'
export { FolderTransport } from './sync/folderTransport'
export { ObjectStoreTransport, type ObjectStoreOptions } from './sync/objectStoreTransport'
export { PeerServer, PeerSyncTransport, callPeerRpc, pingPeer, pollPairingDecision, type PeerRpcHandler } from './sync/peerTransport'
export { SyncServerTransport, type SyncServerOptions } from './sync/serverTransport'
export { createSessionsSyncAdapter, mergePiJsonl } from './sync/adapters/sessionsAdapter'
export { createTreeSyncAdapter, createWikiSyncAdapter, HostSyncOutbox, type HostSyncRecord } from './sync/adapters/storeAdapters'
export {
  DEFAULT_SYNC_POLICY,
  shouldSyncSession,
  type DeviceInfo,
  type PairOffer,
  type PendingPairRequest,
  type RemoteLogBatch,
  type SyncAdapterContext,
  type SyncBlobRef,
  type SyncConflict,
  type SyncDecision,
  type SyncLogEntry,
  type SyncNamespaceAdapter,
  type SyncPolicy,
  type SyncStatus,
  type SyncTransport,
  type SyncTransportConfig
} from './sync/types'
export { captureGitDelta, hydrateGitDelta, isGitWorkingTree, type GitWorkspaceDelta, type HydratedWorktree } from './handoff/gitDelta'
export {
  SessionHandoffService,
  handoffContinuationSection,
  type AcceptHandoffResult,
  type IncomingHandoffSummary,
  type SessionHandoffBundle,
  type SessionLease
} from './handoff/service'
export { PeerRemoteAttach, type RemoteLiveSessionInfo } from './remote/peerAttach'
export { webTools, WEB_PLUGIN, WEB_SEARCH_KEY, type WebToolOptions } from './web/tools'
export { safeRequest, type WebRequest, type WebResponse } from './web/safeRequest'

export type { BrokeredTools, BrokerSession, BrokerTool } from './mcp/service'
export type { Connection, ConnectionInput, AppOAuthClients } from './mcp/types'
export { GOOGLE_WORKSPACE_CONNECTION_ID, GOOGLE_WORKSPACE_PLUGIN_ID, GOOGLE_WORKSPACE_READ_TOOLS, GOOGLE_WORKSPACE_SCOPES, type GoogleTestResult, type GoogleWorkspaceStatus } from './google/types'

export { configureBuiltins, type ComponentItem, type SkillBundleInput } from './variant/components'

// The variant and refinement.
export { PI_SURFACE, componentOf, type ComponentGroup, type ComponentId, type ComponentInfo, type SurfaceSpec, type Variant } from './variant/surface'
export { validate as validateVariant, autotrigger, diffSummary, VariantError, type VariantCensus, type VariantDiff } from './variant/variant'
export { fingerprint, type Head, type VersionRecord, type VersionSource } from './variant/store'
export { materialise, type VariantChoice, type Materialised } from './variant/materialise'
export { seedPresetVariants, seedVariant, PRESET_SEED_DEFAULTS, type SeedInput } from './variant/seed'
export {
  DEFAULT_APP_PRESET,
  DEFAULT_TUI_PRESET,
  EXECUTION_MODES,
  isExecutionMode,
  isPresetId,
  parsePresetId,
  PRESET_IDS,
  PRESETS,
  resolveExecutionMode,
  resolvePreset,
  type ExecutionMode,
  type PresetId,
  type PresetSpec,
  type PresetStorageKind
} from './presets/presets'
export {
  openUiActionItemSchema,
  openUiBlockSchema,
  openUiChartPointSchema,
  openUiFormFieldSchema,
  openUiMetricItemSchema,
  openUiSpecSchema,
  RENDER_UI,
  renderOpenUiAscii,
  renderUiTool,
  type OpenUiBlock,
  type OpenUiSpec
} from './tools/openui'
export {
  OFFICE_READ,
  OFFICE_TOOL_NAMES,
  OFFICE_WRITE_DOCX,
  OFFICE_WRITE_PPTX,
  OFFICE_WRITE_XLSX,
  officeTools,
  type OfficeToolsContext
} from './office/tools'
export { buildDocx, buildPptx, buildXlsx, readOoxmlBuffer, type DocxSpec, type PptxSpec, type XlsxSpec } from './office/ooxml'
export { saveVaultArtifact, type VaultFileRecord, type VaultFileRef } from './office/vault'
export type { TrustedPlugin } from './variant/trust'
export { DEFAULT_REFINE_HOST, defaultDeliverable, type RefineHost, type RolloutSession, type RolloutWorkspace } from './refine/host'
export { PROBE_TRIGGER, IMPROVER_TRIGGER, type ImproverSettings } from './refine/pi'
export type { CandidateView, StartInput as RefineStartInput } from './refine/service'
export type { RefineEvent, RefineStatus, RefineSummary } from './refine/runner'
export type { Executor, Improver, RecursionMode, RefineTask, Rollout } from './refine/types'
export type { WorkPrompts } from './refine/prompts'
export type { Experience } from './refine/library'
export type { Note, NoteSummary } from './wiki/notes'

export type { TerminalAssets, TerminalLaunch, TerminalPrepareInput } from './terminal/terminals'

export { attach as attachPlugin, inventoryFor as pluginInventory, list as listPlugins, type AttachParams, type InventoryParams, type PluginScope } from './plugins/api'
export type { Attachment, AttachScope } from './plugins/attachments'
export { HARNESS_PLUGINS } from './plugins/builtin'
export { FIRST_PARTY_PLUGINS } from './plugins/firstParty'
export type { Found, Resolver } from './plugins/discover'
export type { Loading, Registered } from './plugins/plugins'
export { CONTRIBUTION_KINDS, PLUGIN_SOURCES, type ConnectorTemplate, type Contribution, type ContributionKind, type ContributionState, type Delivery, type Inventory, type InventoryItem, type Plugin, type PluginDescriptor, type PluginManage, type PluginSetting, type PluginSource, type PluginSurfaces } from './plugins/types'
export { describePlugin, surfaceBadge } from './plugins/surfaces'

export { methods } from './server/methods'
export { remoteDirectory, remotePolicy, remoteSecrets, remoteTools } from './server/remote'
export { PROTOCOL_VERSION, RpcPeer, stdioTransport, type Handler, type Transport } from './server/rpc'
export { attach, serve, type Served } from './server/serve'

export { DEFAULT_SUBAGENT_CHILDREN, DEFAULT_SUBAGENT_DEPTH, MAX_SUBAGENT_CHILDREN, MAX_SUBAGENT_DEPTH, subagentQuota, type SubagentOptions, type SubagentInput, type SubagentQuota } from './sessions/subagents'

export { Subagents } from './sessions/subagentService'
export { Worktrees } from './worktrees/service'
export type { CreateWorktreeInput, CreateWorktreeResult, HandoffResult, WorktreeRecord, WorktreeStatus, WorktreesOptions, WorktreeKind } from './worktrees/types'
export { WAIT_SUBAGENTS, type SubagentResult, type SubagentSelection } from './sessions/subagents'

export * as pageNotes from './annotations/store'
export type { Note as PageNote, NoteApp as PageNoteApp, NoteDelivery as PageNoteDelivery, NoteInput as PageNoteInput, NoteSource as PageNoteSource, NoteTarget as PageNoteTarget } from './annotations/store'
export { PAGE_SCRIPT } from './annotations/pageScript'
export { LiveAnnotate } from './annotations/live/service'
export type { AgentEvent as LiveAnnotateEvent, Batch as LiveAnnotateBatch, LiveState as LiveAnnotateState } from './annotations/live/journal'
export type { CaptureTargetSpec, CaptureWindow, InspectState, LivePageTarget } from './annotations/capture'
export * from './artifacts/contracts'
export { LocalArtifactStore, findArtifact, type ArtifactCommentInput, type ArtifactCreate, type ArtifactStore } from './artifacts/store'
export { ARTIFACT_TYPES, artifactType, type ArtifactTypeSpec, type CanvasFile, type CanvasItem, type DeckFile, type WorkbookCell, type WorkbookFile, type WorkbookSheet } from './artifacts/types'
export { ARTIFACT_COMMENT, ARTIFACT_CREATE, ARTIFACT_IMPORT_WEB, ARTIFACT_LIST, ARTIFACT_READ, ARTIFACT_TOOL_NAMES, ARTIFACT_UPDATE, artifactTools } from './artifacts/tools'
export { HARNESS_KNOWN_TOOL_NAMES, KNOWN_TOOL_NAMES, KNOWN_TOOLS, isKnownTool, toolDisplayName, type HarnessKnownToolName } from './tools/knownTools'
