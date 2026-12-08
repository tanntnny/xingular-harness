import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import {
  copyToClipboard, initTheme, resizeImage,
  type AgentSession, type AgentSessionEvent, type ExtensionUIContext, type ReadonlyFooterDataProvider, type Theme
} from '@earendil-works/pi-coding-agent'
import { matchesKey, type Component, type EditorComponent } from '@earendil-works/pi-tui'

import { controlCall } from '../control'
import { isPresenceTool, presenceGlow, presenceLineText, PRESENCE_LINGER_MS, type PresenceCueView } from './presenceLine'
import type { UpdateStatus } from '../../update/check'
import { REMOTE_CONTROL_ENV } from '../client'
import { selectionText } from '../tui/chrome'
import { createTerminalCommands } from '../tui/commands'
import { GOAL_CUSTOM_TYPE, runGoalCommand } from '../tui/goalCommand'
import { goalFooter } from '../../sessions/goal'
import { BROWSER_COMMANDS } from '../browser'
import type { TerminalCommandHelpGroup } from '../commandHelp'
import { TextPage } from '../tui/pages/textPage'
import { PageOverlay } from '../tui/pageOverlay'
import { pageOverlayOptions } from '../tui/dialogGeometry'
import { terminalKeybindings } from '../tui/keybindings'
import { loadPiAdapter, setPiTheme } from '../tui/piAdapter'
import { createTerminalRuntime, type TerminalDecision, type TerminalImage, type TerminalRuntime } from '../tui/runtime'
import { createHarnessTerminalRuntime, harnessRuntimeSelected } from '../tui/harnessRuntime'
import { SideQuestion, sideQuestionSnapshot } from '../tui/sideQuestion'
import type { SideQuestionContext, SideQuestionRead } from '../../sessions/sideQuestions'
import { createHarnessLightTheme, createHarnessTheme } from '../tui/theme'
import { toolDisplayName } from '../toolName'
import { createTerminalUi, type TerminalUi } from '../tui/ui'
import { MouseReportTail } from '../tui/mouseReport'
import { commandDetail, workingPhase, type RetryPhase } from './workingPhase'
import { chooseCompletionVerb, chooseWorkingVerb, getWorkingSpinnerFrames, SPINNER_INTERVAL_MS, spinnerFrameAt } from '../tui/workingStatus'
import { stageClipboardFiles } from '../tui/clipboardFiles'
import { readHarnessLogSnapshot, type HarnessLogChunk, type HarnessLogInfo } from '../logs'
import type { OpenTuiMouseInput } from './mouse'
import type { TerminalTrajectoryRun, TerminalTrajectorySnapshot } from '../trajectory'
import type { TerminalSubagentActivity } from '../subagentMonitor'
import { parseAnsi, type AnsiLine } from './ansi'
import { asTui, PiDialogHost, type OverlayView } from './dialogHost'
import { ComposerAttachments, imageMimeTypeForPath, isLargePaste, parsePastedImagePaths, type AttachmentLabel } from './attachments'
import { splitBashDraft } from './bashMode'
import { TranscriptModel, type TodoEntry, type TranscriptItem } from './model'
import { matchPalette, type PaletteItem } from './palette'
import { completeFilePaths, formatPathCompletion, type PathCompletionItem } from './pathCompletion'
import { TurnFooter, type TurnFooterView } from './turnFooter'
import type { NextStep, NextStepsOffer } from '../../sessions/contracts'
import { nextStepFile } from '../../tools/nextSteps'
import { QuestionDockState, questionAnswerRefusal, type QuestionDockQuestion, type QuestionDockView } from './questionDockState'
import { formatLinkLocation, linkLocation, linkTarget, openLink as openWithDefaultHandler, resolvePathInBases, type LinkLocation, type LinkTarget } from '../../core/links'
import { displayPath, IMAGE_HINT, linkHint } from './linkHover'
import { recentCacheUsage, type CacheUsage } from './statusBar'
import { subagentRoster, type SubagentRosterView } from './subagentsWidget'
import { monitorBadge, monitorsRoster, type MonitorsRosterView } from './monitorsWidget'
import type { MonitorSnapshot } from '../../monitor/monitors'
import type { PendingMessage } from './pendingMessages'
import { skillTokenAt } from '../tui/skillInvocation'
import type { RemoteStatus as RemoteControlStatus } from '../../remote/service'

const exec = promisify(execFile)
/** A folder that is not a repository is looked at again this rarely. */
const NON_REPOSITORY_RECHECK_MS = 30_000
const COPY_TOAST_DURATION_MS = 2500
/**
 * The shortest gap between two view publications. While a run streams, 30 Hz leaves frames free
 * for keystrokes; otherwise one 60 Hz frame.
 */
const PUBLISH_INTERVAL_MS = 16
const RUNNING_PUBLISH_INTERVAL_MS = 33
/** A command that has not finished by now shows a status row. */
const COMMAND_STATUS_DELAY_MS = 250

function retryNotice(attempt: number, maxAttempts: number, delayMs: number, errorMessage: string): string {
  return `Retry ${attempt}/${maxAttempts} in ${(delayMs / 1000).toFixed(1)}s: ${errorMessage}`
}

/** Session statistics walk the whole history, so a streamed reply refreshes them at most this often. */
const STATISTICS_INTERVAL_MS = 250
/** A session's snapshot and token totals, as the status bar reads them. */
interface SessionStatistics {
  at: number
  snapshot: ReturnType<TerminalRuntime['snapshot']> | undefined
  inputTokens: number
  outputTokens: number
  /** The most recent requests, which the cache hit rate is judged on. */
  cache: CacheUsage
}
type Mounted = Component & { dispose?(): void }
type EditorFactory = Parameters<ExtensionUIContext['setEditorComponent']>[0]
type HeaderFactory = Parameters<ExtensionUIContext['setHeader']>[0]
type FooterFactory = Parameters<ExtensionUIContext['setFooter']>[0]
type WidgetContent = string[] | ((...args: Parameters<NonNullable<HeaderFactory>>) => ReturnType<NonNullable<HeaderFactory>>) | undefined
type DeferredInput =
  | { kind: 'plan'; text: string; images?: TerminalImage[] }
  | { kind: 'bash'; text: string }
  | { kind: 'prompt'; text: string; followUp: boolean; images?: TerminalImage[] }
type QueueKind = 'steering' | 'followUp'
type QueueEntry = { id: string; kind: QueueKind; text: string; images?: TerminalImage[] }
/** Transcript images are linked under this address, which only this application resolves. */
const IMAGE_LINK_SCHEME = 'xharness-image:'
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif'
}
/** Larger images are refused when Pi cannot shrink them. */
const MAX_UNRESIZED_IMAGE_BYTES = 5 * 1024 * 1024

function normalizeDialogPaste(text: string): string {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, '').replace(/\r\n?/gu, '\n')
}

export interface KeyInput {
  name: string
  sequence: string
  ctrl: boolean
  meta: boolean
  shift: boolean
  option: boolean
  super?: boolean
  repeated?: boolean
  cursorOffset?: number
  atFirstVisualLine?: boolean
  atLastVisualLine?: boolean
}

type ComposerMode = 'normal' | 'plan' | 'bash'

export interface RendererControls {
  suspend(): Promise<void>
  resume(): Promise<void>
  setTitle(title: string): void
  getLinkAt(x: number, y: number): string | null
  /** The hyperlink id at a cell, 0 for none; equal ids are one link. */
  getLinkIdAt?(x: number, y: number): number
  /** The mouse pointer shape (OSC 22); terminals without it ignore the request. */
  setMousePointer?(shape: 'default' | 'pointer'): void
  /** Repaints without a view change, for the hover highlight drawn over the finished frame. */
  requestRender?(): void
  destroy(): void
}

export interface PaletteView {
  items: PaletteItem[]
  index: number
}

export interface FileCompletionView {
  items: PathCompletionItem[]
  index: number
  start: number
  end: number
  source: string
}

export interface OpenTuiView {
  home: boolean
  /** `/remote-control` state for the status bar. */
  remoteControl?: 'waiting' | 'connected' | null
  /** `/goal` footer text (ADR-0072). */
  goal?: string | null
  sessionName?: string
  cwd: string
  branch: string | null
  account?: string
  model?: { name: string; provider: string; reasoning: boolean; contextWindow: number }
  thinking: string
  inputTokens: number
  outputTokens: number
  cache: CacheUsage
  subscription: boolean
  items: readonly TranscriptItem[]
  hasUserMessages: boolean
  slashCommandNames: readonly string[]
  skillNames: readonly string[]
  draft: string
  draftEpoch: number
  draftCursorOffset: number | null
  /** Labels of the images and collapsed pastes in the draft; the composer colours them. */
  attachments: AttachmentLabel[]
  /** Text for the composer to insert at its cursor; a new epoch means a new insertion. */
  insertion: { epoch: number; text: string } | null
  bashMode: boolean
  planMode: boolean
  /** What the last reply left above the empty composer: its plan file, its changes, its Next steps. */
  turnFooter: TurnFooterView | null
  /** A visible `/btw` answer taller than its dock; PageUp/PageDown browse it, not the transcript. */
  sideQuestionScrollable: boolean
  /** The `/btw` dock, drawn with the other blocks above the composer; wheel over it browses the answer. */
  sideQuestionDock?: AnsiLine[]
  /** The pending question form above the composer, or null. */
  questionDock: QuestionDockView | null
  pendingMessages: readonly PendingMessage[]
  working: {
    sessionName?: string
    active: boolean
    paused?: boolean
    monitorBadge?: string | null
    frame: string
    label: string
    elapsedMs: number | null
    tokensPerSecond: number | null
  }
  statuses: string[]
  toast: string | null
  /** Where the hovered link or image goes; the status line shows it in place of the session figures. */
  linkHint?: string | null
  palette: PaletteView | null
  fileCompletion: FileCompletionView | null
  overlay?: OverlayView
  customEditor?: AnsiLine[]
  header?: AnsiLine[]
  footer?: AnsiLine[]
  widgets: { above: AnsiLine[][]; below: AnsiLine[][] }
  /** Live subagent rows, shown under the status line after one blank line. */
  subagents: SubagentRosterView | null
  /** Live background command monitors, shown under the status line. */
  monitors?: MonitorsRosterView | null
  /** A newer version npm has on this package's channel, or null. */
  update?: string | null
  toolsExpanded: boolean
  /**
   * The agent at work in a browser or on the desktop: the line above the composer and the phase of the
   * blue glow on running browser and desktop tools. Null when nothing is happening there or the person
   * switched the terminal glow off.
   */
  presence?: { line: string | null; glow: number } | null
}

export class OpenTuiApplication {
  private readonly host = new PiDialogHost(() => this.change())
  private readonly transcript = new TranscriptModel()
  private readonly listeners = new Set<() => void>()
  private readonly animationListeners = new Set<() => void>()
  private readonly cleanup: (() => void | Promise<void>)[] = []
  private readonly statuses = new Map<string, string>()
  private readonly widgets = new Map<string, { component: Mounted; placement: string }>()
  private sideQuestionDock?: Mounted
  private readonly branchListeners = new Set<() => void>()
  private historyIndex: number | undefined
  private historyScratch?: {
    draft: string
    cursorOffset: number
    mode: ComposerMode
    attachments: ReturnType<ComposerAttachments['snapshot']>
  }
  private historyBaseMode?: 'normal' | 'plan'
  private readonly slashCommandHistory: { text: string; timestamp: number }[] = []
  private runtime?: TerminalRuntime
  private ui?: TerminalUi
  private commands?: ReturnType<typeof createTerminalCommands>
  private slashCommandNames?: string[]
  private skillNames?: string[]
  private sideQuestion?: SideQuestion
  private keybindings?: ReturnType<typeof terminalKeybindings>
  private themeValue?: Theme
  private renderer?: RendererControls
  private header?: Mounted
  private footer?: Mounted
  private headerFactory?: HeaderFactory
  private footerFactory?: FooterFactory
  private editorFactory?: EditorFactory
  private customEditor?: EditorComponent
  private draft = ''
  /** Follows a mouse report the input parser flushed, so its tail is not typed into the draft. */
  private readonly mouseTail = new MouseReportTail()
  private draftEpoch = 0
  private draftCursorOffset: number | null = null
  /** Where the caret is in the draft, for a `$` palette that opens anywhere; null means its end. */
  private paletteCaret: number | null = null
  private readonly attachments = new ComposerAttachments()
  private insertion: { epoch: number; text: string } | null = null
  private fileCompletion: FileCompletionView | null = null
  private fileCompletionRequest = 0
  private bashMode = false
  private planMode = false
  private paletteOpen = false
  private paletteSuppressed = false
  private paletteFilter = ''
  private paletteIndex = 0
  private branch: string | null = null
  /** What the last branch lookup saw of `.git/HEAD`, so a tick that finds it unchanged spawns nothing. */
  private headStamp: { path: string; mtimeMs: number; size: number } | null = null
  private lastGitLookup = 0
  private subagents: TerminalSubagentActivity[] = []
  private subagentsPolling = false
  private subagentsRefreshPending = false
  private subagentGeneration = 0
  private monitors: MonitorSnapshot[] = []
  private monitorsPolling = false
  private monitorsRefreshPending = false
  private startedAt: number | null = null
  /** While context compaction runs, it replaces the working verb; set even when no run is active. */
  private compacting: { since: number; label: string; position: number } | null = null
  private requestStartedAt: number | null = null
  private lastResponseTokensPerSecond: number | null = null
  private completedWorkingStatus?: { label: string; elapsedMs: number; tokensPerSecond: number | null }
  private activeVerb?: string
  /** What the reply is inside right now, for the working row to name (see `workingPhase`). */
  private readonly toolsInFlight = new Map<string, { name: string; at: number; detail?: string }>()
  /** The latest presence cue of this session, when it was read, and whether the terminal glow is on. */
  private presenceCue: { cue: PresenceCueView; at: number } | null = null
  private presenceOn = true
  private presencePolling = false
  private presencePolledAt = 0
  private presenceEndedAt = 0
  private retryPhase: RetryPhase | null = null
  private progressAt: number | null = null
  /** The last assistant message ended the turn without a tool call; the reply may still be joining children. */
  private answered = false
  private toastMessage?: string
  private toastTimer?: ReturnType<typeof setTimeout>
  private activeTurnId?: string
  private toolsExpanded = false
  private deferredInputs: DeferredInput[] = []
  private steeringMetadata: QueueEntry[] = []
  private followUpMetadata: QueueEntry[] = []
  private heldQueue: QueueEntry[] = []
  private editorQueue: QueueEntry[] | null = null
  private explicitStopRequested = false
  private queueDispatchEligible = false
  private queueRemainderPending = false
  private startingQueuedEntry = false
  private planBarrierOpen = false
  private planActive = false
  private readonly turnFooter = new TurnFooter()
  private footerGeneration = 0
  private attachedFooter = false
  private questionDock?: QuestionDockState
  private drainingDeferred = false
  private activeDeferredKind?: DeferredInput['kind']
  private stopped = false
  private initialized = false
  private closing?: Promise<void>
  private failure?: Error
  private stopHandler?: () => void
  private finish!: () => void
  readonly done = new Promise<void>(resolve => { this.finish = resolve })
  private pendingBusy = false
  private decisionWatch?: AbortController
  private remoteWatch?: AbortController
  private remoteState: 'waiting' | 'connected' | null = null
  private update: UpdateStatus | null = null
  private readonly remoteAsked = new Set<string>()
  private pendingRequests: TerminalDecision[] = []
  private pendingAbort?: AbortController
  private pendingId?: string
  private readonly dismissedDecisions = new Set<string>()
  private commandBusy = false
  /** The slash command that is waiting: its status row, and what Esc may stop (INV-TUI-9). */
  private commandRun: { name: string; since: number; label: string; cancellable: boolean; controller: AbortController } | null = null
  private draftSync = Promise.resolve()
  private pendingDraft?: boolean
  private draftSyncing = false

  constructor(private readonly args: string[], private readonly openLink: (target: LinkTarget) => Promise<unknown> = target => openWithDefaultHandler(target)) {}

  attachRenderer(renderer: RendererControls): void {
    this.renderer = renderer
    this.host.onTitle = title => renderer.setTitle(title)
  }

  /**
   * Opens the link at the clicked cell. A plain click is enough: the caller has already told a click
   * from a drag, so selecting text across a link never opens it. Ctrl+click works as well, and on
   * macOS the terminal's own ⌘+click on the emitted OSC 8 link still opens it too.
   */
  activateLinkAt(x: number, y: number, _modifiers: { ctrl?: boolean } = {}): boolean {
    if (this.host.hasOverlay()) return false
    const raw = this.renderer?.getLinkAt(x, y) ?? null
    if (!raw) return false
    const image = this.images.get(raw)
    if (image) {
      this.openImage(image.data, image.mimeType)
      return true
    }
    const target = this.resolveLinkTarget(raw)
    // A link this harness will not open still belongs to the link: the click is reported, not ignored.
    if (!target) this.notify('This link cannot be opened here.', 'error')
    else this.attempt(async () => {
      await this.openLink(target)
      this.showToast(`Opened ${this.describeTarget(target, linkLocation(raw))}`)
    })
    return true
  }

  private resolveLinkTarget(raw: string | null | undefined): LinkTarget | null {
    const cwd = this.runtime?.cwd
    const target = linkTarget(raw, { base: cwd })
    if (target?.kind === 'path' && cwd && !existsSync(target.path)) {
      const resolved = resolvePathInBases(raw, [cwd])
      if (resolved) return { kind: 'path', path: resolved }
    }
    return target
  }

  private describeTarget(target: LinkTarget, location: LinkLocation | null = null): string {
    if (target.kind === 'web') {
      try { return new URL(target.url).host }
      catch { return target.url }
    }
    if (target.kind === 'mail') return target.address
    return `${displayPath(target.path, this.runtime?.cwd)}${formatLinkLocation(location)}`
  }

  private hover: { id: number; x: number; y: number; hint: string } | null = null
  private imageHovered = false

  /**
   * Follows the pointer over the transcript: a link under it is drawn as a block, the pointer turns
   * into a hand where the terminal can show one, and the status line says where the link goes.
   */
  hoverAt(x: number, y: number): void {
    const renderer = this.renderer
    if (!renderer?.getLinkIdAt || this.stopped) return
    const id = this.host.hasOverlay() ? 0 : renderer.getLinkIdAt(x, y)
    if (!id) {
      if (this.hover) this.clearHover()
      return
    }
    if (this.hover?.id === id) {
      if (this.hover.x !== x || this.hover.y !== y) {
        this.hover.x = x
        this.hover.y = y
        renderer.requestRender?.()
      }
      return
    }
    const raw = renderer.getLinkAt(x, y)
    const target = this.resolveLinkTarget(raw)
    this.hover = { id, x, y, hint: raw && this.images.has(raw) ? IMAGE_HINT : linkHint(target, { cwd: this.runtime?.cwd, location: linkLocation(raw) }) }
    renderer.setMousePointer?.('pointer')
    renderer.requestRender?.()
    this.change()
  }

  /** The pointer entered or left an image that a click opens. */
  hoverImage(over: boolean): void {
    if (this.imageHovered === over || this.stopped) return
    this.imageHovered = over
    if (!this.hover) this.renderer?.setMousePointer?.(over ? 'pointer' : 'default')
    this.change()
  }

  private images = new Map<string, { data: string; mimeType: string }>()

  /** The link address of an image shown in the transcript; a click on that link opens the image. */
  imageLink(data: string, mimeType: string): string {
    const address = `${IMAGE_LINK_SCHEME}${createHash('sha1').update(data).digest('hex').slice(0, 20)}`
    this.images.set(address, { data, mimeType })
    return address
  }

  /** The cell and link the frame should draw as hovered, or null. */
  hoveredLink(): { x: number; y: number; id: number } | null {
    return this.hover && !this.host.hasOverlay() ? { x: this.hover.x, y: this.hover.y, id: this.hover.id } : null
  }

  /** Ends the hover: the pointer moved off, the transcript moved under it, or a key was pressed. */
  clearHover(): void {
    if (!this.hover && !this.imageHovered) return
    this.hover = null
    this.imageHovered = false
    this.renderer?.setMousePointer?.('default')
    this.renderer?.requestRender?.()
    this.change()
  }

  /** Opens an image from the transcript full size in the system's viewer, through a private copy. */
  openImage(data: string, mimeType: string): void {
    this.attempt(async () => {
      const extension = IMAGE_EXTENSIONS[mimeType.toLowerCase()]
      if (!extension) throw new Error('This kind of image cannot be opened here.')
      const bytes = Buffer.from(data, 'base64')
      const folder = join(tmpdir(), `xharness-images-${process.getuid?.() ?? 'user'}`)
      await mkdir(folder, { recursive: true, mode: 0o700 })
      const path = join(folder, `${createHash('sha1').update(bytes).digest('hex')}${extension}`)
      if (!existsSync(path)) await writeFile(path, bytes, { mode: 0o600 })
      await this.openLink({ kind: 'path', path })
      this.showToast('Opened the image')
    })
  }

  copySelection(text: string): void {
    if (!text.trim()) return
    this.attempt(async () => {
      await copyToClipboard(text)
      this.showToast('Copied to clipboard')
    })
  }

  setStopHandler(handler: () => void): void {
    this.stopHandler = handler
  }

  openFollowUpQueue(): void {
    if (!this.commands) return
    this.attempt(async () => { await this.commands!.execute('/follow-up') })
  }

  openMonitors(): void {
    if (!this.commands || this.commandBusy || this.host.hasOverlay()) return
    this.commandBusy = true
    void this.refreshMonitors(true)
    this.attempt(async () => {
      try { await this.commands!.execute('/monitors') }
      finally { this.commandBusy = false }
    })
  }

  private orderedQueue(entries: QueueEntry[]): QueueEntry[] {
    return [...entries.filter(entry => entry.kind === 'steering'), ...entries.filter(entry => entry.kind === 'followUp')]
  }

  private syncQueueMetadata(): void {
    if (!this.runtime) return
    const reconcile = (kind: QueueKind, messages: readonly string[], current: QueueEntry[]): QueueEntry[] => {
      const remaining = current.slice()
      return messages.map(text => {
        const index = remaining.findIndex(entry => entry.text === text)
        if (index >= 0) return remaining.splice(index, 1)[0]!
        return { id: randomUUID(), kind, text }
      })
    }
    const session = this.runtime?.session as (AgentSession & {
      getSteeringMessages?: () => readonly string[]
      getFollowUpMessages?: () => readonly string[]
    }) | undefined
    this.steeringMetadata = reconcile('steering', session?.getSteeringMessages?.() ?? [], this.steeringMetadata)
    this.followUpMetadata = reconcile('followUp', session?.getFollowUpMessages?.() ?? [], this.followUpMetadata)
  }

  private captureNativeQueue(clear = false): QueueEntry[] {
    this.syncQueueMetadata()
    const entries = this.orderedQueue([...this.steeringMetadata, ...this.followUpMetadata])
    if (clear) {
      this.session.clearQueue?.()
      this.steeringMetadata = []
      this.followUpMetadata = []
    }
    return entries
  }

  private queueEntries(): QueueEntry[] {
    if (this.editorQueue) return this.orderedQueue(this.editorQueue)
    return this.orderedQueue([...this.heldQueue, ...this.captureNativeQueue()])
  }

  private openFollowUpQueueEditor() {
    if (!this.editorQueue) {
      this.editorQueue = this.orderedQueue([...this.heldQueue, ...this.captureNativeQueue(true)])
      this.heldQueue = []
      this.change()
    }
    return {
      entries: () => this.editorQueue!.map(({ id, kind, text, images }) => ({ id, kind, text, hasImages: Boolean(images?.length) })),
      edit: async (id: string) => {
        const entry = this.editorQueue?.find(item => item.id === id)
        if (!entry) return
        try {
          const text = await this.ui!.editor('Edit queued message', entry.text)
          if (text === undefined) return
          if (!text.trim()) { this.notify('A queued message cannot be empty.', 'warning'); return }
          entry.text = text
          this.change()
        } catch (error) { this.notify(error instanceof Error ? error.message : String(error), 'error') }
      },
      sendNext: async () => {
        try { await this.sendNextQueuedMessage() }
        catch (error) { this.notify(error instanceof Error ? error.message : String(error), 'error') }
      },
      remove: (id: string) => {
        if (!this.editorQueue) return
        this.editorQueue = this.editorQueue.filter(entry => entry.id !== id)
        this.change()
      },
      close: () => this.closeFollowUpQueueEditor()
    }
  }

  private closeFollowUpQueueEditor(): void {
    if (!this.editorQueue) return
    const entries = this.orderedQueue(this.editorQueue)
    this.editorQueue = null
    if (this.session.isStreaming) {
      this.heldQueue = this.orderedQueue([...this.heldQueue, ...entries])
      this.attempt(() => this.restoreHeldQueueAfterStart())
    } else {
      this.heldQueue = this.orderedQueue([...this.heldQueue, ...entries])
      this.dispatchManagedQueue()
    }
    this.change()
  }

  private async sendNextQueuedMessage(): Promise<void> {
    if (!this.editorQueue?.length) return
    const entries = this.orderedQueue(this.editorQueue)
    const [next, ...remaining] = entries
    if (!next) return
    this.editorQueue = remaining
    this.queueDispatchEligible = true
    if (this.session.isIdle) {
      this.startQueuedMessage(next)
    } else {
      try {
        const queued = await this.submitQueuedWhileRunning(next)
        if (!queued) this.startQueuedMessage(next)
      } catch (error) {
        this.editorQueue = this.orderedQueue([next, ...remaining])
        this.queueDispatchEligible = false
        this.change()
        throw error
      }
    }
    this.change()
  }

  private async submitQueuedWhileRunning(entry: QueueEntry): Promise<boolean> {
    if (!this.session.isStreaming) return false
    const metadata = entry.kind === 'steering' ? this.steeringMetadata : this.followUpMetadata
    metadata.push(entry)
    try { await this.runtime!.submit(entry.text, entry.kind === 'followUp', entry.images) }
    catch (error) {
      const index = metadata.findIndex(item => item.id === entry.id)
      if (index >= 0) metadata.splice(index, 1)
      throw error
    }
    return true
  }

  private startQueuedMessage(entry: QueueEntry): void {
    this.startingQueuedEntry = true
    this.queueRemainderPending = this.heldQueue.length > 0
    this.queueDispatchEligible = false
    this.attempt(async () => {
      try { await this.runtime!.submit(entry.text, false, entry.images) }
      catch (error) {
        if (this.startingQueuedEntry) {
          this.startingQueuedEntry = false
          this.queueRemainderPending = false
          if (this.editorQueue !== null) this.editorQueue = this.orderedQueue([entry, ...this.editorQueue])
          else this.heldQueue = this.orderedQueue([entry, ...this.heldQueue])
          this.queueDispatchEligible = false
          this.change()
        }
        throw error
      }
    })
  }

  private async restoreHeldQueueAfterStart(): Promise<void> {
    this.queueRemainderPending = false
    while (this.heldQueue.length && this.session.isStreaming) {
      const entry = this.heldQueue[0]!
      try {
        const queued = await this.submitQueuedWhileRunning(entry)
        if (!queued) return
      } catch (error) { this.notify(error instanceof Error ? error.message : String(error), 'error'); return }
      this.heldQueue = this.heldQueue.filter(item => item.id !== entry.id)
    }
    this.change()
  }

  private dispatchManagedQueue(): void {
    if (!this.runtime || !this.queueDispatchEligible || this.editorQueue || this.startingQueuedEntry || !this.session.isIdle || this.planBarrierOpen || this.planActive || this.deferredInputs.length || this.activeDeferredKind) return
    const entries = this.orderedQueue([...this.heldQueue, ...this.captureNativeQueue(true)])
    if (!entries.length) { this.queueDispatchEligible = false; return }
    const [next, ...remaining] = entries
    if (!next) return
    this.heldQueue = remaining
    this.startQueuedMessage(next)
  }

  private beginCommand(name: string): NonNullable<typeof this.commandRun> {
    const run = { name, since: Date.now(), label: `Running ${name}…`, cancellable: false, controller: new AbortController() }
    this.commandRun = run
    // The row appears once the command has waited a moment; a fast command never flickers it.
    const timer = setTimeout(this.change, COMMAND_STATUS_DELAY_MS + 10)
    timer.unref?.()
    return run
  }

  private endCommand(run: typeof this.commandRun): void {
    if (this.commandRun === run) this.commandRun = null
  }

  /** Names what the running command waits for, and hands it a signal Esc can fire when it may be stopped. */
  private withCommandStatus<T>(label: string, work: (signal: AbortSignal) => Promise<T>, options: { cancellable?: boolean } = {}): Promise<T> {
    const run = this.commandRun
    if (!run) return work(new AbortController().signal)
    const before = { label: run.label, cancellable: run.cancellable }
    run.label = label
    run.cancellable = options.cancellable === true
    this.change()
    return work(run.controller.signal).finally(() => {
      if (this.commandRun !== run) return
      run.label = before.label
      run.cancellable = before.cancellable
      this.change()
    })
  }

  private notifyCommandBusy(): void {
    const run = this.commandRun
    if (!run) { this.notify('Finish the active command first.', 'error'); return }
    this.notify(run.cancellable ? `${run.name} is still running. Press Esc to cancel it.` : `${run.name} is still running and cannot be cancelled. Wait for it to finish.`, 'error')
  }

  /** Esc while a command waits: stops it when it can be stopped, and says so either way. Returns whether it handled the key. */
  private cancelCommand(): boolean {
    const run = this.commandRun
    if (!run) return false
    if (run.controller.signal.aborted) { this.notify(`Cancelling ${run.name}…`, 'info'); return true }
    if (!run.cancellable) { this.notify(`${run.name} cannot be cancelled. Wait for it to finish.`, 'info'); return true }
    this.notify(`Cancelling ${run.name}…`, 'info')
    run.controller.abort()
    this.change()
    return true
  }

  private requestUserInterrupt(): void {
    if (this.commandRun && this.session.isIdle && !this.host.hasOverlay() && this.cancelCommand()) return
    if (!this.runtime || this.session.isIdle) return
    this.explicitStopRequested = true
    this.attempt(async () => {
      try { await this.runtime!.interrupt() }
      catch (error) { this.explicitStopRequested = false; throw error }
    })
  }

  resize(width: number, height: number): void {
    this.host.resize(width, height)
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  subscribeAnimation(listener: () => void): () => void {
    this.animationListeners.add(listener)
    return () => { this.animationListeners.delete(listener) }
  }

  animationView(): Pick<OpenTuiView, 'working' | 'subagents' | 'monitors' | 'presence'> {
    return {
      presence: this.presenceView(),
      working: this.working(),
      subagents: subagentRoster(this.subagents, Math.max(20, this.host.columns - 4), this.workingSpinnerFrame(this.startedAt ?? Date.now())),
      monitors: monitorsRoster(this.monitors, Math.max(20, this.host.columns - 4), this.workingSpinnerFrame(this.startedAt ?? Date.now()))
    }
  }

  private animate(): void {
    if (this.startedAt !== null || this.compacting || this.commandRun) {
      for (const listener of this.animationListeners) {
        try { listener() } catch { /* A renderer listener cannot change Harness state. */ }
      }
    }
    if (this.sideQuestion?.state === 'thinking') this.change()
  }

  get hasFailure(): boolean { return !!this.failure }

  get failureText(): string | undefined { return this.failure?.message }

  private publishTimer?: ReturnType<typeof setTimeout>
  private lastPublish = 0
  /** Set while handling a key or action of a person's, so what it changes publishes at once. */
  private interactive = false
  private statistics?: SessionStatistics
  /**
   * Schedules one view publication. A burst of changes, such as the events of a streamed reply,
   * becomes a single update at most once per frame instead of one per event.
   */
  private change = (): void => {
    // A key or action publishes synchronously, in order with the composer's own events: a draft
    // that a send clears must reach the composer before the composer reports its text again.
    // Typed text is not one of these: the composer draws it, and the view follows at frame pace.
    if (this.interactive) {
      if (this.publishTimer) clearTimeout(this.publishTimer)
      this.publish()
      return
    }
    if (this.publishTimer) return
    const interval = this.startedAt === null && !this.compacting && !this.commandRun ? PUBLISH_INTERVAL_MS : RUNNING_PUBLISH_INTERVAL_MS
    const wait = Math.max(0, interval - (performance.now() - this.lastPublish))
    this.publishTimer = setTimeout(this.publish, wait)
  }

  /** Runs a person's key or action with immediate publication of what it changes. */
  private input<T>(action: () => T): T {
    const previous = this.interactive
    this.interactive = true
    try { return action() }
    finally { this.interactive = previous }
  }

  private publish = (): void => {
    this.publishTimer = undefined
    this.lastPublish = performance.now()
    for (const listener of this.listeners) {
      try { listener() }
      catch { /* A renderer listener cannot change Harness state. */ }
    }
  }

  private get theme(): Theme {
    if (!this.themeValue) throw new Error('The terminal theme is not ready yet.')
    return this.themeValue
  }

  private notify = (message: string, type = 'info'): void => {
    if (message.startsWith('No models available.')) message = 'No model is configured. Use /accounts or /login to sign in.'
    this.transcript.notice(message, type)
    this.change()
  }

  private showHelp(groups: TerminalCommandHelpGroup[]): void {
    this.transcript.commandHelp(groups)
    this.change()
  }

  private showTodo(items: readonly TodoEntry[]): void {
    this.transcript.todo(items)
    this.change()
  }

  private showToast(message: string): void {
    if (this.stopped) return
    this.toastMessage = message
    if (this.toastTimer) clearTimeout(this.toastTimer)
    this.toastTimer = setTimeout(() => {
      this.toastMessage = undefined
      this.toastTimer = undefined
      this.change()
    }, COPY_TOAST_DURATION_MS)
    this.change()
  }

  private attempt = (action: () => Promise<unknown> | unknown): void => {
    void Promise.resolve().then(action).catch(error => this.notify(error instanceof Error ? error.message : String(error), 'error')).finally(this.change)
  }

  async start(): Promise<void> {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('The Harness frontend requires an interactive terminal.')
    if (!process.env.PI_CODING_AGENT_DIR || !process.env.XINGULAR_HARNESS_SOCKET) throw new Error('Prepare a Harness terminal session before starting its frontend.')
    try {
      await loadPiAdapter()
      initTheme('dark', false)
      const theme = createHarnessTheme({
        getColorMode: () => process.env.COLORTERM === 'truecolor' || process.env.COLORTERM === '24bit' ? 'truecolor' : '256color'
      } as Theme)
      setPiTheme(theme)
      this.themeValue = theme
      this.keybindings = terminalKeybindings(process.env.PI_CODING_AGENT_DIR)
      this.ui = createTerminalUi({
        tui: asTui(this.host),
        theme,
        themes: [createHarnessLightTheme(theme)],
        keybindings: this.keybindings,
        changed: this.change,
        notify: this.notify,
        setEditor: factory => this.mountEditor(factory),
        getEditor: () => this.customEditor as EditorComponent,
        getEditorText: () => this.draft,
        setEditorText: value => this.setDraftExternal(value),
        setStatus: (key, value) => {
          if (value === undefined) this.statuses.delete(key)
          else this.statuses.set(key, value)
        },
        setWidget: (key, content, placement) => this.mountWidget(key, content, placement),
        setHeader: factory => {
          this.headerFactory = factory
          this.release(this.header)
          this.header = factory?.(asTui(this.host), theme)
          this.change()
        },
        setFooter: factory => {
          this.footerFactory = factory
          this.release(this.footer)
          this.footer = factory?.(asTui(this.host), theme, this.footerData)
          this.change()
        },
        themeChanged: next => { setPiTheme(next); this.themeValue = next; this.remountPresentation() },
        getToolsExpanded: () => this.toolsExpanded,
        setToolsExpanded: value => { this.toolsExpanded = value; this.transcript.setExpanded(value); this.change() }
      })
      for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
        const handler = () => { void this.shutdown() }
        process.on(signal, handler)
        this.cleanup.push(() => { process.off(signal, handler) })
      }
      const onFatal = (error: unknown) => {
        this.failure ??= error instanceof Error ? error : new Error(String(error))
        void this.shutdown()
      }
      process.on('uncaughtException', onFatal)
      process.on('unhandledRejection', onFatal)
      this.cleanup.push(() => {
        process.off('uncaughtException', onFatal)
        process.off('unhandledRejection', onFatal)
      })
      const onContinue = () => { if (!this.stopped) void this.renderer?.resume().catch(() => undefined) }
      process.on('SIGCONT', onContinue)
      this.cleanup.push(() => { process.off('SIGCONT', onContinue) })
      this.notify('Starting session…')
      // The frontend is a client of the harness and runs no Pi of its own (ADR-0083);
      // XINGULAR_TERMINAL_RUNTIME=inprocess runs the in-process runtime instead.
      const createRuntime = harnessRuntimeSelected() ? createHarnessTerminalRuntime : createTerminalRuntime
      this.runtime = await createRuntime(this.args, {
        ui: this.ui,
        shutdown: () => { void this.shutdown() },
        notify: this.notify,
        changed: this.change,
        resources: services => {
          this.ui?.setThemes(services.resourceLoader.getThemes().themes)
          const name = services.settingsManager.getTheme()
          const selected = name ? this.ui?.getTheme(name) : undefined
          if (this.ui && selected && this.ui.theme.name !== selected.name) this.ui.setTheme(selected)
        }
      })
      if (this.stopped) return
      // The footer shows the goal's status, so a change to the goal repaints it.
      const stopGoalFooter = this.runtime.goal?.subscribe(() => this.change())
      if (stopGoalFooter) this.cleanup.push(stopGoalFooter)
      this.sideQuestion = new SideQuestion({
        context: () => ({
          instructions: this.runtime!.session.systemPrompt,
          transcript: sideQuestionSnapshot(this.runtime!.session.messages, this.runtime!.session.isStreaming)
        }),
        start: (question: string, context: SideQuestionContext) => {
          const model = this.runtime!.session.model
          return controlCall<{ runId: string; sessionId: string; nativeSessionId: string | null }>('terminal.sideQuestions.start', {
            question,
            context,
            model: model && model.id !== 'unknown' && model.provider ? `${model.provider}/${model.id}` : null,
            effort: this.runtime!.session.thinkingLevel
          })
        },
        read: (runId, afterSequence) => controlCall<SideQuestionRead>('terminal.sideQuestions.read', { runId, afterSequence }),
        interrupt: runId => controlCall('terminal.sideQuestions.interrupt', { runId }),
        copyText: copyToClipboard,
        theme: () => this.theme,
        rows: () => this.host.rows,
        expandKey: () => {
          const keys = this.keybindings?.getKeys('app.sideQuestion.expand' as never) ?? []
          return keys.length ? keys.map(key => String(key).split('+').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('+')).join('/') : undefined
        },
        mount: dock => {
          this.release(this.sideQuestionDock)
          this.sideQuestionDock = dock as Mounted | undefined
          this.change()
        },
        changed: this.change
      })
      this.commands = createTerminalCommands({
        session: () => this.runtime!.session,
        runtime: () => this.runtime!,
        ui: this.ui,
        cwd: () => this.runtime!.cwd,
        branch: () => this.branch,
        sessionDirectory: () => this.runtime!.sessionDirectory,
        followUpQueue: () => this.openFollowUpQueueEditor(),
        refresh: () => this.refresh(),
        shutdown: () => { void this.shutdown() },
        setEditorText: text => this.setDraftExternal(text),
        plan: brief => this.enqueuePlan(brief),
        setPlanMode: mode => {
          const on = mode === 'toggle' ? !this.planMode : mode === 'on'
          if (on) this.enterPlanMode()
          else this.leavePlanMode()
        },
        run: text => this.runtime!.submit(text),
        goal: argument => runGoalCommand(argument, {
          controller: this.runtime!.goal,
          idle: () => this.runtime!.session.isIdle,
          start: objective => this.runtime!.startGoal(objective),
          steer: content => this.runtime!.goalSteer(content),
          note: content => this.runtime!.session.sendCustomMessage({ customType: GOAL_CUSTOM_TYPE, content, display: false }),
          interrupt: () => this.runtime!.interrupt(),
          confirm: (title, message) => this.ui!.confirm(title, message),
          input: (title, value) => this.ui!.input(title, value)
        }),
        btw: question => this.sideQuestion!.ask(question),
        copyText: copyToClipboard,
        control: (method, params, signal) => controlCall(method, params ?? {}, undefined, signal),
        withStatus: (label, work, options) => this.withCommandStatus(label, work, options),
        changed: this.change,
        showHelp: groups => this.showHelp(groups),
        todo: async () => (await controlCall<{ runId: string; todo: TodoEntry[] }>('terminal.todo')).todo,
        showTodo: items => this.showTodo(items),
        logs: {
          read: () => readHarnessLogSnapshot(
            () => controlCall<HarnessLogInfo>('terminal.logs.info'),
            (snapshotSize, offset) => controlCall<HarnessLogChunk>('terminal.logs.read', { snapshotSize, offset })
          )
        },
        trajectory: {
          list: async () => (await controlCall<{ runs: TerminalTrajectoryRun[] }>('terminal.trajectory.list')).runs,
          read: (runId, afterSequence) => controlCall<TerminalTrajectorySnapshot>('terminal.trajectory.events', { runId, ...(afterSequence === undefined ? {} : { afterSequence }) })
        },
        subagents: () => this.subagents,
        monitors: () => this.monitors,
        stopMonitor: monitorId => this.stopMonitor(monitorId),
        editFile: path => this.editFile(path),
        suspend: () => this.suspend(),
        hotkeys: () => this.hotkeys(),
        updateFound: status => { this.update = status; this.change() },
        watchRemoteControl: () => this.watchRemoteControl()
      })
      this.cleanup.push(this.runtime.subscribe(event => this.accept(event)))
      this.attachActiveWorkingStatus()
      this.attachedFooter = !this.session.isIdle
      this.cleanup.push(this.runtime.onBeforeSessionChange(() => this.resetPresentation()))
      this.cleanup.push(this.runtime.onSessionChange(() => {
        this.keybindings?.reload()
        this.resetActiveWorkingStatus()
        this.refresh()
        // A reopened conversation shows its latest parent run's rows until a new run starts.
        void this.refreshSubagents(true)
        void this.refreshMonitors(true)
        void this.refreshFooter()
      }))
      this.initialized = true
      this.refresh()
      void this.refreshSubagents(true)
      void this.refreshMonitors(true)
      if (!this.attachedFooter) void this.refreshFooter()
      void this.checkForUpdate()
      const decisionWatch = new AbortController()
      this.decisionWatch = decisionWatch
      this.cleanup.push(() => decisionWatch.abort())
      void this.watchDecisions(decisionWatch.signal)
      let lastSubagentPoll = 0
      const tick = setInterval(() => {
        this.pollPresence(Date.now())
        this.animate()
        const now = Date.now()
        if ((this.startedAt !== null || this.host.hasOverlay()) && now - lastSubagentPoll >= 1000) {
          lastSubagentPoll = now
          if (this.startedAt !== null) void this.refreshSubagents()
          void this.refreshMonitors(this.startedAt === null)
        }
      }, 100)
      const git = setInterval(() => { void this.refreshBranch() }, 3000)
      this.cleanup.push(() => { clearInterval(tick); clearInterval(git) })
      await this.refreshBranch()
      this.change()
      if (process.env[REMOTE_CONTROL_ENV] === '1') void this.commands.execute('/remote-control')
    } catch (error) {
      this.failure = error instanceof Error ? error : new Error(String(error))
      this.notify(this.failure.message, 'error')
      await this.shutdown()
      throw this.failure
    }
  }

  private get session() {
    if (!this.runtime) throw new Error('The terminal runtime is not ready.')
    return this.runtime.session
  }

  private get footerData(): ReadonlyFooterDataProvider {
    return {
      getGitBranch: () => this.branch,
      getExtensionStatuses: () => this.statuses,
      getAvailableProviderCount: () => new Set(this.runtime?.services.modelRuntime.getAvailableSnapshot().map(model => model.provider) ?? []).size,
      onBranchChange: callback => {
        this.branchListeners.add(callback)
        return () => { this.branchListeners.delete(callback) }
      }
    }
  }

  private async refreshBranch(): Promise<void> {
    if (!this.runtime || this.stopped) return
    const now = Date.now()
    if (this.headStamp) {
      // A branch change rewrites HEAD; looking at the file costs a stat, looking through git a process.
      try {
        const current = await stat(this.headStamp.path)
        if (current.mtimeMs === this.headStamp.mtimeMs && current.size === this.headStamp.size) return
      } catch { this.headStamp = null }
    } else if (now - this.lastGitLookup < NON_REPOSITORY_RECHECK_MS && this.lastGitLookup) {
      return
    }
    this.lastGitLookup = now
    let branch: string | null = null
    try {
      const options = { cwd: this.runtime.cwd, timeout: 2000 }
      const gitDir = (await exec('git', ['rev-parse', '--absolute-git-dir'], options)).stdout.trim()
      const path = join(gitDir, 'HEAD')
      const seen = await stat(path)
      this.headStamp = { path, mtimeMs: seen.mtimeMs, size: seen.size }
      branch = (await exec('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], options)).stdout.trim() || null
    } catch { /* Non-repositories and detached HEAD have no branch segment. */ }
    if (branch !== this.branch) {
      this.branch = branch
      for (const listener of this.branchListeners) listener()
      this.change()
    }
  }

  private async refreshSubagents(settled = false): Promise<void> {
    if (!this.runtime || (!settled && this.startedAt === null) || this.stopped) return
    if (this.subagentsPolling) {
      if (settled) this.subagentsRefreshPending = true
      return
    }
    const generation = this.subagentGeneration
    this.subagentsPolling = true
    try {
      if (!settled && !this.session.getActiveToolNames().includes('spawn_subagent')) {
        // Without subagents only the main row remains.
        const main = this.subagents.filter(item => item.relation === 'main')
        if (main.length !== this.subagents.length) {
          this.subagents = main
          this.change()
        }
        return
      }
      const result = await this.readSubagentMonitor()
      if (generation !== this.subagentGeneration || (!settled && this.startedAt === null) || this.stopped) return
      if (JSON.stringify(result.children) !== JSON.stringify(this.subagents)) {
        this.subagents = result.children
        this.change()
      }
    } catch { /* Keep the last observed activity through a transient monitor error. */ }
    finally {
      this.subagentsPolling = false
      if (this.subagentsRefreshPending && !this.stopped) {
        this.subagentsRefreshPending = false
        void this.refreshSubagents(true)
      }
    }
  }

  private readSubagentMonitor(): Promise<{ children: TerminalSubagentActivity[] }> {
    return controlCall<{ children: TerminalSubagentActivity[] }>('terminal.subagents.monitor')
  }

  private async refreshMonitors(settled = false): Promise<void> {
    if (!this.runtime || (!settled && this.startedAt === null) || this.stopped) return
    if (this.monitorsPolling) {
      if (settled) this.monitorsRefreshPending = true
      return
    }
    this.monitorsPolling = true
    try {
      const result = await this.readMonitors()
      if ((!settled && this.startedAt === null) || this.stopped) return
      if (JSON.stringify(result.monitors) !== JSON.stringify(this.monitors)) {
        this.monitors = result.monitors
        this.change()
      }
    } catch { /* Keep the last observed activity through a transient monitor error. */ }
    finally {
      this.monitorsPolling = false
      if (this.monitorsRefreshPending && !this.stopped) {
        this.monitorsRefreshPending = false
        void this.refreshMonitors(true)
      }
    }
  }

  private readMonitors(): Promise<{ monitors: MonitorSnapshot[] }> {
    return controlCall<{ monitors: MonitorSnapshot[] }>('terminal.monitors.list')
  }

  stopMonitor(monitorId: string): Promise<unknown> {
    return controlCall('terminal.monitors.stop', { monitorId }).then(() => this.refreshMonitors(true))
  }

  private release(component?: Mounted): void {
    try { component?.dispose?.() }
    catch (error) { this.notify(`Plugin cleanup failed: ${error instanceof Error ? error.message : String(error)}`, 'error') }
  }

  private mountEditor(factory?: EditorFactory): void {
    const draft = this.customEditor?.getText() ?? this.draft
    this.release(this.customEditor as Mounted | undefined)
    this.editorFactory = factory
    if (!factory) {
      this.customEditor = undefined
      this.change()
      return
    }
    const editorTheme = {
      borderColor: (text: string) => this.theme.fg('border', text),
      selectList: {
        selectedPrefix: (text: string) => selectionText(this.theme, text),
        selectedText: (text: string) => selectionText(this.theme, text),
        description: (text: string) => this.theme.fg('muted', text),
        scrollInfo: (text: string) => this.theme.fg('dim', text),
        noMatch: (text: string) => this.theme.fg('muted', text)
      }
    }
    const editor = factory(asTui(this.host), editorTheme, this.keybindings!)
    editor.setText(draft)
    editor.onSubmit = text => this.submit(text)
    editor.onChange = text => { this.draft = text; this.syncDraft(text); this.change() }
    const focusable = editor as unknown as { focused?: boolean }
    focusable.focused = true
    this.customEditor = editor
    this.change()
  }

  private mountWidget(key: string, content: WidgetContent, placement?: string): void {
    const previous = this.widgets.get(key)
    if (previous) this.release(previous.component)
    if (!content) {
      this.widgets.delete(key)
      this.change()
      return
    }
    const component: Mounted = typeof content === 'function'
      ? content(asTui(this.host), this.theme) as Mounted
      : { render: () => content, invalidate: () => {} }
    this.widgets.set(key, { component, placement: placement ?? 'aboveEditor' })
    this.change()
  }

  private remountPresentation(): void {
    this.release(this.header)
    this.release(this.footer)
    this.header = this.headerFactory?.(asTui(this.host), this.theme)
    this.footer = this.footerFactory?.(asTui(this.host), this.theme, this.footerData)
    this.mountEditor(this.editorFactory)
    this.refresh()
  }

  private refresh(): void {
    this.slashCommandNames = undefined
    this.skillNames = undefined
    if (!this.runtime) return
    this.ui?.setThemes(this.session.resourceLoader.getThemes().themes)
    this.transcript.bind(this.session)
    this.transcript.setThinkingHidden(this.session.settingsManager.getHideThinkingBlock())
    this.transcript.setImagesShown(this.session.settingsManager.getShowImages())
    this.transcript.setExpanded(this.toolsExpanded)
    this.change()
  }

  private resetPresentation(): void {
    this.slashCommandNames = undefined
    this.skillNames = undefined
    this.resetHistoryBrowse()
    this.invalidateFileCompletion()
    void this.sideQuestion?.dismiss()
    this.pendingAbort?.abort()
    this.questionDock?.cancel()
    this.questionDock = undefined
    this.dismissedDecisions.clear()
    this.deferredInputs = []
    this.steeringMetadata = []
    this.followUpMetadata = []
    this.heldQueue = []
    this.editorQueue = null
    this.explicitStopRequested = false
    this.queueDispatchEligible = false
    this.queueRemainderPending = false
    this.startingQueuedEntry = false
    this.planBarrierOpen = false
    this.planActive = false
    this.turnFooter.clear()
    this.footerGeneration += 1
    this.attachedFooter = false
    this.activeDeferredKind = undefined
    this.resetActiveWorkingStatus()
    this.subagentGeneration += 1
    this.subagentsRefreshPending = false
    this.subagents = []
    this.monitorsRefreshPending = false
    this.monitors = []
    this.transcript.clear()
    this.ui?.reset()
    this.release(this.header)
    this.release(this.footer)
    this.header = this.footer = undefined
    this.headerFactory = this.footerFactory = undefined
    for (const widget of this.widgets.values()) this.release(widget.component)
    this.widgets.clear()
    this.release(this.sideQuestionDock)
    this.sideQuestionDock = undefined
    this.statuses.clear()
    this.branchListeners.clear()
    this.mountEditor(undefined)
    this.change()
  }

  private currentSkillNames(): string[] {
    if (this.skillNames) return this.skillNames
    if (!this.commands) return []
    try { return this.skillNames = this.commands.skills().map(skill => skill.name) }
    catch { return this.skillNames = [] }
  }

  private currentSlashCommandNames(): string[] {
    if (this.slashCommandNames) return this.slashCommandNames
    if (!this.commands) return []

    const names = new Set<string>()
    try {
      for (const command of this.commands.completions()) {
        names.add(command.name)
        for (const alias of command.aliases ?? []) names.add(alias)
      }
      for (const skill of this.currentSkillNames()) names.add(`skill:${skill}`)
      for (const alias of this.commands.legacyAliases()) names.add(alias)
    } catch { /* A resource reload may briefly leave command metadata unavailable. */ }
    return this.slashCommandNames = [...names]
  }

  private attachActiveWorkingStatus(): void {
    if (this.startedAt !== null || !this.runtime?.session.isStreaming) return
    this.accept({ type: 'agent_start' } as AgentSessionEvent)
    this.startedAt = this.runtime.attachedRunStartedAt ?? Date.now()
  }

  private resetActiveWorkingStatus(): void {
    this.startedAt = null
    this.compacting = null
    this.requestStartedAt = null
    this.lastResponseTokensPerSecond = null
    this.activeVerb = undefined
    this.activeTurnId = undefined
    this.toolsInFlight.clear()
    this.retryPhase = null
    this.progressAt = null
    this.answered = false
  }

  private accept(event: AgentSessionEvent): void {
    if (event.type === 'queue_update') this.syncQueueMetadata()
    if (event.type !== 'message_update') this.statistics = undefined
    if (event.type === 'bash_execution_update' && event.id?.startsWith('initial-bash:')) {
      this.transcript.appendBashOutput(event.id, event.delta)
    }
    if (event.type === 'turn_start') this.requestStartedAt = performance.now()
    // Anything the reply does counts as progress; a gap of silence is what the row reports.
    if (this.startedAt !== null) this.progressAt = Date.now()
    if (event.type === 'turn_start' || event.type === 'message_start' || event.type === 'tool_execution_start') this.answered = false
    if (event.type === 'message_end' && event.message.role === 'assistant') this.answered = event.message.stopReason === 'stop'
    if (event.type === 'tool_execution_start') {
      const isMonitor = event.toolName.startsWith('monitor')
      this.toolsInFlight.set(event.toolCallId, { name: event.toolName, at: Date.now(), ...(event.toolName === 'bash' || isMonitor ? { detail: commandDetail(event.args) } : {}) })
      if (isMonitor) void this.refreshMonitors(true)
    }
    if (event.type === 'tool_execution_end') {
      this.toolsInFlight.delete(event.toolCallId)
      if (event.toolName.startsWith('monitor')) void this.refreshMonitors(true)
    }
    if (event.type === 'message_start' || event.type === 'message_update') this.retryPhase = null
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      const outputTokens = event.message.usage?.output
      const requestStartedAt = this.requestStartedAt
      if (requestStartedAt !== null && typeof outputTokens === 'number') {
        const duration = performance.now() - requestStartedAt
        if (duration > 0 && Number.isFinite(outputTokens)) {
          this.lastResponseTokensPerSecond = Math.max(0, outputTokens) * 1000 / duration
        }
      }
      this.requestStartedAt = null
    }
    if (event.type === 'agent_start') {
      if (this.startingQueuedEntry) {
        this.startingQueuedEntry = false
        if (this.queueRemainderPending) this.attempt(() => this.restoreHeldQueueAfterStart())
      }
      this.subagentGeneration += 1
      this.subagentsRefreshPending = false
      this.startedAt ??= Date.now()
      this.subagents = []
      this.monitorsRefreshPending = false
      this.monitors = []
      this.requestStartedAt = null
      this.lastResponseTokensPerSecond = null
      this.completedWorkingStatus = undefined
      this.activeVerb = chooseWorkingVerb()
      this.activeTurnId = randomUUID()
      this.toolsInFlight.clear()
      this.retryPhase = null
      this.progressAt = Date.now()
      this.answered = false
    }
    if (event.type === 'agent_settled') {
      this.attachedFooter = false
      if (!event.aborted && !this.planActive) void this.refreshFooter()
      const last = this.runtime?.session.messages.at(-1) as { role?: string; stopReason?: string } | undefined
      const failed = last?.role === 'assistant' && last.stopReason === 'error'
      const explicitlyStopped = event.aborted === true && this.explicitStopRequested
      this.explicitStopRequested = false
      if (explicitlyStopped) {
        this.heldQueue = this.orderedQueue([...this.heldQueue, ...this.captureNativeQueue(true)])
        this.queueDispatchEligible = true
      } else if (event.aborted === true || failed) {
        this.queueDispatchEligible = false
      } else if (this.editorQueue !== null || this.heldQueue.length) {
        this.queueDispatchEligible = true
      }
      this.subagentGeneration += 1
      this.transcript.finishBash()
      if (this.startedAt !== null) {
        this.completedWorkingStatus = {
          label: `✻ ${chooseCompletionVerb(this.activeTurnId ?? randomUUID())}`,
          elapsedMs: Math.max(0, Date.now() - this.startedAt),
          tokensPerSecond: this.lastResponseTokensPerSecond
        }
      }
      this.startedAt = null
      this.compacting = null
      this.requestStartedAt = null
      this.activeVerb = undefined
      this.activeTurnId = undefined
      this.toolsInFlight.clear()
      this.retryPhase = null
      this.progressAt = null
      this.answered = false
      void this.refreshSubagents(true)
      void this.refreshMonitors(true)
      queueMicrotask(() => {
        this.drainDeferred()
        this.dispatchManagedQueue()
      })
    }
    if (event.type === 'compaction_start') this.compacting = { since: Date.now(), label: 'Compacting context', position: this.transcript.view().items.length }
    if (event.type === 'compaction_end') {
      this.compacting = null
      this.transcript.bind(this.session)
      if (event.errorMessage) this.notify(event.errorMessage, 'error')
    }
    if (event.type === 'auto_retry_start') {
      this.notify(retryNotice(event.attempt, event.maxAttempts, event.delayMs, event.errorMessage), 'warning')
      this.retryPhase = { attempt: event.attempt, maxAttempts: event.maxAttempts, retryAt: Date.now() + event.delayMs, error: event.errorMessage }
    }
    if (event.type === 'auto_retry_end') this.retryPhase = null
    if (event.type === 'auto_retry_end' && event.finalError) this.notify(event.finalError, 'error')
    if (event.type === 'summarization_retry_scheduled') {
      this.notify(retryNotice(event.attempt, event.maxAttempts, event.delayMs, event.errorMessage), 'warning')
    }
    if (event.type === 'summarization_retry_attempt_start') {
      if (event.source === 'branchSummary') this.notify('Retrying branch summary…')
      else if (this.compacting) this.compacting = { ...this.compacting, label: 'Retrying compaction' }
      else this.notify('Retrying context compaction…')
    }
    if (event.type === 'summarization_retry_finished') this.notify('Summarization retry finished.')
    this.transcript.invalidate()
    this.change()
  }

  /**
   * Follows `/remote-control` while it is on: the status bar group, and the question the person
   * answers when a phone asks to pair. The `/rc` page asks it itself while it is open.
   */
  private watchRemoteControl(): void {
    if (this.remoteWatch || this.stopped) return
    const watch = new AbortController()
    this.remoteWatch = watch
    this.cleanup.push(() => watch.abort())
    void (async () => {
      let revision: number | undefined
      try {
        while (!watch.signal.aborted && !this.stopped) {
          let status: RemoteControlStatus
          try {
            status = await controlCall<RemoteControlStatus>(revision === undefined ? 'terminal.remoteControl.status' : 'terminal.remoteControl.status.wait', { revision }, 25_000, watch.signal)
          } catch {
            if (watch.signal.aborted || this.stopped) return
            revision = undefined
            await new Promise(resolve => setTimeout(resolve, 1000))
            continue
          }
          revision = status.revision
          const state = !status.running ? null : status.devices.some(device => device.connected) ? 'connected' : 'waiting'
          if (state !== this.remoteState) {
            this.remoteState = state
            this.change()
          }
          const request = status.request
          const ui = this.ui
          if (request && ui && !this.remoteAsked.has(request.id) && !this.host.hasOverlay()) {
            this.remoteAsked.add(request.id)
            void ui.confirm('Allow remote control?', `${request.label} wants to control this session: send messages, stop replies, and answer approvals and questions.`)
              .then(allow => controlCall('terminal.remoteControl.confirm', { requestId: request.id, allow }))
              .catch(error => this.notify(error instanceof Error ? error.message : String(error), 'error'))
          }
          if (!status.running && !request) return
        }
      } finally {
        if (this.remoteWatch === watch) this.remoteWatch = undefined
        if (this.remoteState !== null) {
          this.remoteState = null
          this.change()
        }
      }
    })()
  }

  private async watchDecisions(signal: AbortSignal): Promise<void> {
    let revision: number | undefined
    while (!signal.aborted && !this.stopped) {
      try {
        // A plugin's own dialogs reach this window as dialogs (ADR-0083), not as cards in this dock.
        // The harness answers a long poll within 20 s; the margin lets it be briefly busy (a monitor
        // starting, a large workspace scan) without the window reporting an error.
        const snapshot = await controlCall<{ revision: number; requests: TerminalDecision[] }>('terminal.pending.wait', { revision, ownDialogs: true }, 45_000, signal)
        revision = snapshot.revision
        void this.decisions(snapshot.requests)
      } catch (error) {
        if (signal.aborted || this.stopped) return
        // A poll that simply timed out is retried at once; it is not something to tell the person.
        if ((error as { code?: string } | null)?.code === 'timeout') { revision = undefined; continue }
        this.notify(error instanceof Error ? error.message : String(error), 'error')
        revision = undefined
        await new Promise<void>(resolve => {
          const timer = setTimeout(done, 1000)
          function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
          signal.addEventListener('abort', done, { once: true })
          if (signal.aborted) done()
        })
      }
    }
  }

  private async decisions(requests?: TerminalDecision[]): Promise<void> {
    if (!this.runtime || this.stopped) return
    requests ??= await this.runtime.pending()
    this.pendingRequests = requests
    if (this.pendingId && !requests.some(request => request.requestId === this.pendingId)) this.pendingAbort?.abort()
    if (this.pendingBusy) return
    this.pendingBusy = true
    try {
      const request = requests.find(item => !this.dismissedDecisions.has(item.requestId))
      if (!request || this.host.hasOverlay()) return
      const abort = new AbortController()
      this.pendingAbort = abort
      this.pendingId = request.requestId
      this.dismissedDecisions.add(request.requestId)
      if (request.type === 'approval') {
        const choice = await this.chooseApproval(request, abort.signal)
        if (!abort.signal.aborted) await this.runtime.approve(request.requestId, choice.decision, choice.alwaysAllow)
      } else {
        await this.answerQuestionDock(request, requests, abort)
      }
    } catch (error) {
      if (this.pendingId) this.dismissedDecisions.delete(this.pendingId)
      if (!this.stopped) this.notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      this.pendingBusy = false
      this.pendingId = undefined
      this.pendingAbort = undefined
      if (!this.stopped && this.pendingRequests.some(item => !this.dismissedDecisions.has(item.requestId))) {
        setTimeout(() => { void this.decisions(this.pendingRequests) }, 100)
      }
    }
  }

  /** One dock for a question batch. A refused answer stays in the dock with its drafts. */
  private async answerQuestionDock(request: TerminalDecision, requests: readonly TerminalDecision[], abort: AbortController): Promise<void> {
    const questions = (request.batchId
      ? requests.filter(item => item.type === 'question' && item.batchId === request.batchId).sort((a, b) => (a.batchIndex ?? 0) - (b.batchIndex ?? 0))
      : [request]) as QuestionDockQuestion[]
    const dock = new QuestionDockState(questions)
    this.questionDock = dock
    const cancel = () => dock.cancel()
    abort.signal.addEventListener('abort', cancel, { once: true })
    this.change()
    try {
      while (!abort.signal.aborted) {
        const answers = await dock.result
        if (abort.signal.aborted) return
        if (!answers) { await this.runtime!.interrupt(); return }
        const refusal = questionAnswerRefusal(questions, answers)
        if (refusal) { dock.fail(refusal.message, refusal.index); this.change(); continue }
        dock.setSubmitting(true)
        this.change()
        try {
          if (request.batchId) await this.runtime!.answerBatch(request.batchId, answers)
          else await this.runtime!.answer(request.requestId, answers[0]!.answer)
          return
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          // A question that is no longer waiting cannot be repaired in the dock.
          if (/not waiting for an answer|no longer pending|not pending/i.test(message)) {
            if (!this.stopped) this.notify(message, 'error')
            return
          }
          dock.fail(message)
          this.change()
        } finally {
          dock.setSubmitting(false)
        }
      }
    } finally {
      abort.signal.removeEventListener('abort', cancel)
      if (this.questionDock === dock) {
        this.questionDock = undefined
        this.change()
      }
    }
  }

  selectQuestionTab(index: number): void {
    this.input(() => {
      const dock = this.questionDock
      if (!dock) return
      const previous = dock.view
      if (dock.selectQuestion(index) && (previous.activeIndex !== dock.view.activeIndex || previous.focus !== dock.view.focus)) this.change()
    })
  }

  activateQuestionOption(index: number): void {
    this.input(() => {
      if (this.questionDock?.activateOption(index)) this.change()
    })
  }

  focusQuestionNote(label: string): void {
    this.input(() => {
      if (this.questionDock?.focusNote(label)) this.change()
    })
  }

  setQuestionNote(label: string, text: string): void {
    this.input(() => {
      const dock = this.questionDock
      if (!dock) return
      const option = dock.view.options.find(item => item.label === label)
      if (!option || option.note === text) return
      dock.setNote(label, text)
      this.change()
    })
  }

  focusQuestionAnswer(): void {
    this.input(() => {
      if (!this.questionDock || !this.questionDock.view.allowText || this.questionDock.view.focus === 'answer') return
      this.questionDock.setFocus('answer')
      this.change()
    })
  }

  setQuestionText(text: string): void {
    this.input(() => this.onSetQuestionText(text))
  }

  private onSetQuestionText(text: string): void {
    const dock = this.questionDock
    if (!dock || dock.view.text === text) return
    dock.setText(text)
    this.change()
  }

  activateQuestionAction(): void {
    this.input(() => this.onActivateQuestionAction())
  }

  private onActivateQuestionAction(): void {
    if (!this.questionDock) return
    this.questionDock.activateAction()
    this.change()
  }

  private handleQuestionKey(key: KeyInput, data: string): boolean {
    const dock = this.questionDock
    if (!dock) return false
    const view = dock.view
    if (key.name === 'escape') {
      if (view.submitting) return true
      dock.cancel()
      this.questionDock = undefined
      this.change()
      return true
    }
    if (key.name === 'tab') {
      dock.focusNext(key.shift)
      this.change()
      return true
    }
    if (view.focus === 'note' || view.focus === 'answer') return false
    if (data === 'n' && view.focus === 'options' && dock.openFocusedNote()) {
      this.change()
      return true
    }
    // A terminal has no isolated page viewer: a linked sketch opens as source in the reader, never in a browser.
    const linked = view.focus === 'options' ? view.options[view.optionIndex]?.sketchFile : undefined
    if (data === 'o' && linked && this.runtime) {
      const cwd = this.runtime.cwd
      this.attempt(() => this.readFileInReader(resolve(cwd, linked), linked))
      return true
    }
    if (view.focus === 'options') {
      if (key.name === 'up') dock.moveOption(-1)
      else if (key.name === 'down') dock.moveOption(1)
      else if (key.name === 'left') dock.moveQuestion(-1)
      else if (key.name === 'right') dock.moveQuestion(1)
      else if ((key.name === 'return' || key.name === 'enter') && key.ctrl) dock.activateAction()
      else if (key.name === 'return' || key.name === 'enter') {
        const focused = view.options[view.optionIndex]
        if (!view.multiSelect && focused?.selected) dock.activateAction()
        else dock.toggleOption()
      } else if ((key.name === 'space' || data === ' ') && view.multiSelect) dock.toggleOption()
      else if (/^[1-9]$/u.test(data)) {
        const index = Number(data) - 1
        if (index < view.options.length) dock.toggleOption(index)
      } else return this.replyDirectly(dock, key, data)
      this.change()
      return true
    }
    if (view.focus === 'action') {
      if (key.name === 'return' || key.name === 'enter') dock.activateAction()
      else if (key.name === 'left') dock.moveQuestion(-1)
      else if (key.name === 'right') dock.moveQuestion(1)
      else return this.replyDirectly(dock, key, data)
      this.change()
      return true
    }
    return false
  }

  /** Characters not used by question controls begin a free-text answer instead of a hidden chat draft. */
  private replyDirectly(dock: QuestionDockState, key: KeyInput, data: string): boolean {
    if (key.ctrl || key.meta || !data || /[\x00-\x1f\x7f]/u.test(data) || !dock.view.allowText) return false
    dock.setFocus('answer')
    dock.setText(`${dock.view.text}${data}`)
    this.change()
    return true
  }

  private async chooseApproval(request: TerminalDecision, signal: AbortSignal): Promise<{ decision: 'approved' | 'denied'; alwaysAllow: boolean }> {
    if (signal.aborted) return { decision: 'denied', alwaysAllow: false }
    const tool = toolDisplayName(request.target ?? '') || 'action'
    const allowOnce = 'Allow once'
    const alwaysAllow = request.rememberOutside ? 'Always allow outside-project writes' : `Always allow ${tool} everywhere`
    const deny = 'Deny'
    const questionText = [
      request.action?.trim() || `The agent wants to execute ${tool}.`,
      request.rememberOutside
        ? 'Always allow applies to eligible outside-project writes across projects and sessions sharing this local Harness state.'
        : request.rememberable
        ? `Always allow applies to every future ${tool} call in Pi terminal sessions sharing this local Harness state.`
        : 'This approval cannot be saved as a tool grant.'
    ].filter(Boolean).join('\n\n')

    const question: QuestionDockQuestion = {
      ...request,
      type: 'question',
      summary: `Approve ${tool}`,
      question: questionText,
      options: [
        { label: allowOnce, description: 'Only for this call.', recommended: true },
        ...(request.rememberable || request.rememberOutside ? [{ label: alwaysAllow, description: request.rememberOutside ? 'Remember across projects and sessions.' : `Always allow ${tool} everywhere.` }] : []),
        { label: deny, description: 'Deny this action.' }
      ],
      multiSelect: false,
      allowText: false
    }

    const dock = new QuestionDockState([question])
    this.questionDock = dock
    const cancel = () => dock.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    this.change()
    try {
      const answers = await dock.result
      if (signal.aborted || !answers || answers.length === 0) return { decision: 'denied', alwaysAllow: false }
      const selected = answers[0]?.answer.selected[0]
      if (selected === allowOnce) return { decision: 'approved', alwaysAllow: false }
      if (selected === alwaysAllow) return { decision: 'approved', alwaysAllow: true }
      return { decision: 'denied', alwaysAllow: false }
    } finally {
      signal.removeEventListener('abort', cancel)
      if (this.questionDock === dock) {
        this.questionDock = undefined
        this.change()
      }
    }
  }

  private stepThinking(direction: 1 | -1): void {
    const levels = this.session.getAvailableThinkingLevels()
    const next = levels[Math.min(levels.length - 1, Math.max(0, levels.indexOf(this.session.thinkingLevel) + direction))]
    if (!this.session.supportsThinking() || next === undefined || next === this.session.thinkingLevel) return
    this.session.setThinkingLevel(next)
  }

  private extensionShortcut(data: string): boolean {
    const shortcut = [...this.session.extensionRunner.getShortcuts(this.keybindings!.getResolvedBindings()).entries()].find(([key]) => matchesKey(data, key))
    if (!shortcut) return false
    this.attempt(() => shortcut[1].handler(this.session.extensionRunner.createContext()))
    return true
  }

  private clipboardPasteKey(key: KeyInput): boolean {
    const forwardedSuperPaste = Boolean(key.super && key.name === 'v' && !key.ctrl && !key.meta)
    try { return this.keybindings!.matches(key.sequence, 'app.clipboard.pasteImage') || forwardedSuperPaste }
    catch { return forwardedSuperPaste }
  }

  private invalidateFileCompletion(): void {
    this.fileCompletionRequest += 1
    this.fileCompletion = null
  }

  private async openFileCompletion(cursorOffset: number): Promise<void> {
    const request = ++this.fileCompletionRequest
    const source = this.draft
    const result = await completeFilePaths(source, cursorOffset, this.runtime?.cwd ?? process.cwd())
    if (request !== this.fileCompletionRequest || source !== this.draft || this.stopped || this.paletteOpen) return
    this.fileCompletion = result.items.length ? { ...result, source, index: 0 } : null
    this.change()
  }

  private acceptFileCompletion(index = this.fileCompletion?.index): boolean {
    const completion = this.fileCompletion
    const item = completion?.items[index ?? -1]
    if (!completion || !item || completion.source !== this.draft) return false
    const inserted = formatPathCompletion(item.path, this.bashMode)
    const next = `${completion.source.slice(0, completion.start)}${inserted}${completion.source.slice(completion.end)}`
    const cursorOffset = completion.start + inserted.length
    this.invalidateFileCompletion()
    this.setDraftExternal(next, cursorOffset, true)
    return true
  }

  activateFileCompletion(index: number): boolean {
    return this.input(() => {
      const completion = this.fileCompletion
      if (!completion || !Number.isInteger(index) || index < 0 || index >= completion.items.length) return false
      this.fileCompletion = { ...completion, index }
      return this.acceptFileCompletion(index)
    })
  }

  private paletteView(): PaletteView | null {
    if (this.paletteSuppressed) return null
    const slash = /^\/([^\s]*)$/u.exec(this.draft)
    const skill = this.bashMode ? null : skillTokenAt(this.draft, this.paletteCaret ?? this.draft.length)
    if (!this.paletteOpen && (this.bashMode || (!slash && !skill))) return null
    let items: PaletteItem[] = []
    try {
      items = skill && !this.paletteOpen
        ? this.commands?.skills().map(item => ({ id: `$${item.name}`, name: item.name, description: item.description, prefix: '$' as const })) ?? []
        : this.commands?.completions().map(item => ({
            id: `/${item.name}`,
            name: item.name,
            ...(item.aliases?.length ? { aliases: item.aliases } : {}),
            description: item.description
          })) ?? []
    } catch { return null }
    const filter = this.paletteOpen ? this.paletteFilter : skill?.query ?? slash?.[1] ?? ''
    const matched = matchPalette(items, filter)
    if (!matched.length) return null
    const index = Math.min(Math.max(0, this.paletteIndex), matched.length - 1)
    return { items: matched, index }
  }

  activatePaletteItem(index: number): boolean {
    return this.input(() => {
      const palette = this.paletteView()
      if (!palette || !Number.isInteger(index) || index < 0 || index >= palette.items.length) return false
      this.paletteIndex = index
      return this.acceptPalette()
    })
  }

  private acceptPalette(): boolean {
    const palette = this.paletteView()
    const item = palette?.items[palette.index]
    if (!item) return false
    if (item.prefix === '$') return this.insertPalette()
    const preserveDraft = this.paletteOpen && BROWSER_COMMANDS.has(item.name)
    this.paletteOpen = false
    this.paletteSuppressed = true
    this.paletteIndex = 0
    this.draftEpoch += 1
    if (preserveDraft) {
      if (this.commandBusy) { this.notifyCommandBusy(); return true }
      this.commandBusy = true
      const run = this.beginCommand(`/${item.name}`)
      this.attempt(async () => {
        try {
          const command = `/${item.name}`
          if (await this.commands!.execute(command)) this.rememberSlashCommand(command)
        } finally { this.endCommand(run); this.commandBusy = false }
      })
      return true
    }
    this.submit(`/${item.name}`)
    return true
  }

  private insertPalette(): boolean {
    const palette = this.paletteView()
    const item = palette?.items[palette.index]
    if (!item) return false
    this.paletteOpen = false
    this.paletteSuppressed = true
    this.paletteIndex = 0
    const token = this.bashMode ? null : skillTokenAt(this.draft, this.paletteCaret ?? this.draft.length)
    if (token) {
      const tail = this.draft.slice(token.to)
      const suffix = tail === '' ? ' ' : /^[\s.,;:!?)]/u.test(tail) ? '' : ' '
      const inserted = `${item.prefix ?? '$'}${item.name}${suffix}`
      this.setDraftExternal(`${this.draft.slice(0, token.from)}${inserted}${tail}`, token.from + inserted.length)
      return true
    }
    const text = `${item.prefix ?? '/'}${item.name} `
    this.setDraftExternal(text, text.length)
    return true
  }

  private openPalette(): void {
    this.invalidateFileCompletion()
    this.paletteOpen = true
    this.paletteSuppressed = false
    this.paletteFilter = this.draft.startsWith('/') && !/\s/u.test(this.draft) ? this.draft.slice(1) : ''
    this.paletteIndex = 0
    this.draftEpoch += 1
    this.change()
  }

  setDraft(value: string, caret?: number): void {
    if (this.paletteOpen) {
      this.paletteFilter = value.startsWith('/') && !/\s/u.test(value) ? value.slice(1) : value
      this.paletteIndex = 0
      this.paletteSuppressed = false
      this.change()
      return
    }
    let nextCaret = caret
    let modeChanged = false
    if (!this.bashMode) {
      const bash = splitBashDraft(value)
      if (bash.bashMode) {
        modeChanged = true
        this.applyComposerMode('bash')
        if (nextCaret !== undefined) nextCaret = Math.max(0, nextCaret - (value.length - bash.body.length))
      }
      value = bash.body
    }
    if (nextCaret !== undefined) this.paletteCaret = nextCaret
    if (value === this.draft) {
      if (modeChanged) this.change()
      return
    }
    this.resetHistoryBrowse()
    this.invalidateFileCompletion()
    this.draftCursorOffset = null
    this.draft = value
    this.attachments.retain(value)
    if (this.paletteOpen) this.paletteFilter = value.startsWith('/') && !/\s/u.test(value) ? value.slice(1) : value
    this.paletteSuppressed = false
    this.paletteIndex = 0
    this.syncDraft(value)
    this.change()
  }

  setDraftExternal(value: string, cursorOffset?: number, preserveBashMode = false): void {
    this.mouseTail.reset()
    this.resetHistoryBrowse()
    const bash = preserveBashMode ? { body: value, bashMode: this.bashMode } : splitBashDraft(value)
    this.invalidateFileCompletion()
    this.applyComposerMode(bash.bashMode ? 'bash' : this.planMode ? 'plan' : 'normal')
    const body = bash.body
    this.draft = body
    this.paletteCaret = null
    this.attachments.retain(body)
    this.draftCursorOffset = cursorOffset ?? null
    this.draftEpoch += 1
    this.paletteSuppressed = false
    this.paletteIndex = 0
    this.updateCustomEditor(body)
    this.syncDraft(body)
    this.change()
  }

  private switchComposerMode(mode: 'normal' | 'plan' | 'bash'): void {
    this.planMode = mode === 'plan'
    this.bashMode = mode === 'bash'
  }

  private applyComposerMode(mode: 'normal' | 'plan' | 'bash'): void {
    this.switchComposerMode(mode)
    this.change()
  }

  private enterBashMode(body: string): void {
    this.turnFooter.clear()
    this.invalidateFileCompletion()
    this.applyComposerMode('bash')
    this.draft = body
    this.paletteCaret = null
    this.draftCursorOffset = null
    this.draftEpoch += 1
    this.paletteSuppressed = false
    this.paletteIndex = 0
    this.updateCustomEditor(body)
    this.syncDraft(body)
    this.change()
  }

  private exitBashMode(): void {
    this.invalidateFileCompletion()
    this.applyComposerMode('normal')
    this.draftCursorOffset = null
    this.change()
  }

  private clearDraft(): void {
    this.mouseTail.reset()
    this.resetHistoryBrowse()
    this.invalidateFileCompletion()
    this.applyComposerMode(this.planMode ? 'plan' : 'normal')
    const cleared = ''
    this.draft = cleared
    this.attachments.clear()
    this.paletteCaret = null
    this.draftCursorOffset = null
    this.draftEpoch += 1
    this.paletteSuppressed = false
    this.paletteIndex = 0
    this.updateCustomEditor(cleared)
    this.syncDraft(cleared)
    this.change()
  }

  private updateCustomEditor(value: string): void {
    if (!this.customEditor) return
    try { this.customEditor.setText(value) }
    catch (error) { this.notify(`The custom editor could not be updated: ${error instanceof Error ? error.message : String(error)}`, 'error') }
  }

  private syncDraft(text: string): void {
    this.pendingDraft = text.length > 0
    if (this.draftSyncing) return
    this.draftSyncing = true
    this.draftSync = this.flushDraftSync()
  }

  private async flushDraftSync(): Promise<void> {
    try {
      while (this.pendingDraft !== undefined) {
        const dirty = this.pendingDraft
        this.pendingDraft = undefined
        try { await controlCall('terminal.draft', { dirty }) }
        catch (error) { this.notify(String(error), 'error') }
      }
    } finally {
      this.draftSyncing = false
    }
  }

  /** Enter queues a follow-up; modified Enter steers a running reply. */
  submitPrompt(): void {
    this.input(() => this.onSubmitPrompt())
  }

  private onSubmitPrompt(): void {
    this.mouseTail.reset()
    this.submit(this.bashMode ? `!${this.draft}` : this.draft, true)
  }

  private async runBash(text: string): Promise<void> {
    const command = /^\s*!\s*([\s\S]+)$/u.exec(text)?.[1]?.trim()
    if (!command) throw new Error('Enter a Bash command after !.')
    this.transcript.beginBash(command)
    this.change()
    try {
      await this.runtime!.submit(text, false)
    } finally {
      this.transcript.finishBash()
      this.change()
    }
  }

  private submit(draft: string, followUp = false): void {
    if (!draft.trim() || !this.initialized) return
    const { text, images: attached } = this.attachments.expand(draft)
    const images = attached.length ? attached : undefined
    this.footerGeneration += 1
    this.turnFooter.clear()
    if (/^\/plan\s*$/u.test(text)) {
      this.rememberSlashCommand(draft)
      this.enterPlanMode()
      this.clearDraft()
      return
    }
    if (this.commandBusy) { this.notifyCommandBusy(); return }
    const bang = /^\s*!\s*([\s\S]+)$/u.exec(text)
    const bangMode = text.trimStart().startsWith('!')
    if (bangMode && !bang?.[1]?.trim()) { this.notify('Enter a Bash command after !.', 'error'); return }
    const command = text.trimStart().startsWith('/')
    if (images && (command || bangMode)) this.notify('Images are only sent with a message; this one runs without them.', 'warning')
    if (command) this.commandBusy = true
    const run = command ? this.beginCommand(text.trim().split(/\s+/u)[0]!) : null
    const explicitStopCommand = command && text.trim() === '/stop' && !this.session.isIdle
    if (explicitStopCommand) this.explicitStopRequested = true
    this.clearDraft()
    this.attempt(async () => {
      try {
        await this.draftSync
        if (this.stopped) return
        if (command && await this.commands!.execute(text)) {
          this.rememberSlashCommand(draft)
          return
        }
        if (explicitStopCommand) this.explicitStopRequested = false
        if (bangMode) {
          if (this.planBarrierOpen || !this.session.isIdle) {
            this.planBarrierOpen = true
            this.deferredInputs.push({ kind: 'bash', text })
            this.notify('Bash command queued to run by itself after the current response.')
            this.change()
            return
          }
          await this.runBash(text)
          return
        }
        if (this.planMode && !command) {
          this.enqueuePlan(text, images)
          return
        }
        if (this.planBarrierOpen) {
          this.deferredInputs.push({ kind: 'prompt', text, followUp, images })
          this.notify('Message queued to run after the current response.')
          this.change()
          return
        }
        const queued = !this.session.isIdle ? { id: randomUUID(), kind: followUp ? 'followUp' as const : 'steering' as const, text, ...(images ? { images } : {}) } : undefined
        if (queued) (followUp ? this.followUpMetadata : this.steeringMetadata).push(queued)
        if (queued) this.notify(followUp ? 'Follow-up message queued.' : 'Steering message queued.')
        try { await this.runtime!.submit(text, followUp, images) }
        catch (error) {
          if (queued) {
            const metadata = followUp ? this.followUpMetadata : this.steeringMetadata
            const index = metadata.findIndex(entry => entry.id === queued.id)
            if (index >= 0) metadata.splice(index, 1)
          }
          throw error
        }
      } finally {
        if (command) { this.endCommand(run); this.commandBusy = false }
        this.change()
      }
    })
  }

  /** Plan mode on. The draft is left exactly as the person typed it; Super Agent is exclusive with it. */
  private enterPlanMode(): void {
    if (this.statuses.has('super')) this.setSuperMode(false)
    this.applyComposerMode('plan')
  }

  /** Plan mode off. Same draft, normal rules. */
  private leavePlanMode(): void {
    this.applyComposerMode('normal')
  }

  private setSuperMode(on: boolean): void {
    this.attempt(async () => { await this.commands?.execute(`/super ${on ? 'on' : 'off'}`) })
  }

  /** Shift+Tab: Normal, Plan, Super Agent, then Normal again. Bash mode counts as Normal. */
  private cycleExecutionMode(): void {
    if (this.planMode) { this.leavePlanMode(); this.setSuperMode(true) }
    else if (this.statuses.has('super')) this.setSuperMode(false)
    else this.enterPlanMode()
  }

  /** Shows what the last reply left: its Plan draft, its changes and its Next steps (plan-07, next-05). */
  private async refreshFooter(): Promise<void> {
    const generation = this.footerGeneration
    try {
      const footer = await controlCall<{ runId: string | null; planFile?: { path: string; absolutePath: string; title: string | null }; changeSummary?: { files: number; additions: number; deletions: number }; nextSteps?: NextStep[]; nextStepsOffer?: NextStepsOffer; offerRunId?: string }>('terminal.turn.footer')
      if (generation !== this.footerGeneration || this.stopped || !this.session.isIdle) return
      this.turnFooter.show({
        ...(footer.planFile ? { plan: { title: footer.planFile.title ?? 'Plan draft', path: footer.planFile.path, absolutePath: footer.planFile.absolutePath } } : {}),
        ...(footer.changeSummary ? { changes: footer.changeSummary } : {}),
        ...(footer.nextStepsOffer && (footer.offerRunId ?? footer.runId) ? { offer: { ...footer.nextStepsOffer, runId: (footer.offerRunId ?? footer.runId)! } } : {}),
        steps: footer.nextSteps ?? []
      })
      this.change()
    } catch {
      // A host without run records shows no footer.
    }
  }

  /** Opens a file read-only in the terminal's reader. Its text is data, escape sequences included. */
  private async readFileInReader(path: string, title = path): Promise<void> {
    const ui = this.ui
    if (!ui) throw new Error('The terminal is not ready.')
    const text = await readFile(path, 'utf8')
    const page = new TextPage(title, text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu, ''), this.change)
    await ui.custom<void>((tui, _theme, _keys, done) => new PageOverlay({ page, tui, theme: () => ui.theme, close: () => done(undefined), changed: this.change }),
      { overlay: true, overlayOptions: pageOverlayOptions(page.presentation) })
  }

  /** A Next step pressed in the strip: a reply is sent as the person's own message. */
  private actOnStep(action: Exclude<ReturnType<TurnFooter['handle']>, null>): void {
    if (action.kind === 'hide') { this.footerGeneration += 1; this.turnFooter.clear(); this.change(); return }
    if (action.kind === 'open-plan') { this.attempt(() => this.readFileInReader(action.plan.absolutePath, action.plan.path)); return }
    if (action.kind === 'decline') {
      const view = this.turnFooter.view
      const offer = view?.offer
      if (!view || !offer || offer.dismissed) return
      this.attempt(async () => {
        const { runId, offerId } = offer
        await this.dismissNextSteps({ runId, offerId })
        const current = this.turnFooter.view
        if (!current || current.offer?.runId !== runId || current.offer.offerId !== offerId) return
        this.footerGeneration += 1
        this.turnFooter.show({ ...current, offer: { ...offer, dismissed: true }, steps: [] })
        this.change()
      })
      return
    }
    if (action.kind === 'open') {
      const target = action.step.target
      this.attempt(async () => {
        if ('file' in target) {
          const path = nextStepFile(this.runtime?.cwd ?? process.cwd(), target.file)
          if (!path) throw new Error('The offered file is no longer available in this working folder.')
          await this.readFileInReader(path, target.file)
        } else {
          const { scope, paths = [] } = target.changes
          await this.commands!.openChanges(typeof scope === 'object' ? { scope: 'turn', turnId: scope.turn, paths } : { scope: scope ?? 'uncommitted', paths })
        }
      })
      return
    }
    const step = action.step
    if (step.mode === 'plan' && !this.planMode) this.enterPlanMode()
    if (step.mode === 'normal' && this.planMode) this.leavePlanMode()
    if (action.kind === 'fill') { this.setDraftExternal(step.message); return }
    this.footerGeneration += 1
    this.turnFooter.clear()
    this.submit(step.message)
  }

  private dismissNextSteps(target: { runId: string; offerId: string }) {
    return controlCall<typeof target>('terminal.nextSteps.dismiss', target)
  }

  private enqueuePlan(brief: string, images?: TerminalImage[]): void {
    const text = brief.trim()
    if (!text) { this.notify('Use /plan <plan brief>.', 'error'); return }
    if (text === 'review') { this.notify('Unknown /plan subcommand: review. Plans are files now; open the Plan draft from the line under the reply.', 'error'); return }
    const waiting = !this.session.isIdle
    this.planBarrierOpen = true
    this.deferredInputs.push({ kind: 'plan', text, images })
    this.notify(waiting
      ? 'Plan request queued to run by itself after the current response.'
      : 'Plan request queued as an isolated run.')
    this.change()
    this.drainDeferred()
  }

  private drainDeferred(): void {
    if (this.drainingDeferred || !this.planBarrierOpen || !this.runtime || !this.session.isIdle || !this.deferredInputs.length) return
    this.drainingDeferred = true
    void (async () => {
      try {
        while (this.deferredInputs.length && !this.stopped && this.runtime && this.session.isIdle) {
          const next = this.deferredInputs.shift()!
          this.activeDeferredKind = next.kind
          this.change()
          try {
            if (next.kind === 'plan') {
              this.planActive = true
              await this.runtime.submitPlan(next.text, next.images)
              this.planActive = false
              await this.refreshFooter()
            } else if (next.kind === 'bash') {
              await this.runBash(next.text)
            } else {
              await this.runtime.submit(next.text, next.followUp, next.images)
            }
          } catch (error) {
            this.notify(error instanceof Error ? error.message : String(error), 'error')
          } finally {
            if (next.kind === 'plan') this.planActive = false
            this.activeDeferredKind = undefined
          }
        }
      } finally {
        this.drainingDeferred = false
        if (!this.deferredInputs.length && !this.planActive) this.planBarrierOpen = false
        this.change()
        if (this.deferredInputs.length && this.runtime?.session.isIdle) this.drainDeferred()
      }
    })()
  }

  private promptHistory(): string[] {
    const entries: { text: string; timestamp: number; order: number }[] = []
    for (const item of this.transcript.view().items) {
      if (item.kind === 'user' && item.text.trim()) entries.push({ text: item.text, timestamp: item.timestamp, order: entries.length })
      else if (item.kind === 'bash' && item.command.trim()) entries.push({ text: `!${item.command}`, timestamp: item.timestamp, order: entries.length })
    }
    for (const command of this.slashCommandHistory) entries.push({ ...command, order: entries.length })
    return entries
      .sort((left, right) => left.timestamp - right.timestamp || left.order - right.order)
      .map(entry => entry.text)
  }

  private rememberSlashCommand(text: string): void {
    this.slashCommandHistory.push({ text, timestamp: Date.now() })
    if (this.slashCommandHistory.length > 200) this.slashCommandHistory.shift()
  }

  private resetHistoryBrowse(): void {
    this.historyIndex = undefined
    this.historyScratch = undefined
    this.historyBaseMode = undefined
  }

  private historyPrevious(cursorOffset?: number): boolean {
    const history = this.promptHistory()
    if (!history.length) return false
    if (this.historyIndex === undefined) {
      this.historyScratch = {
        draft: this.draft,
        cursorOffset: cursorOffset ?? this.draftCursorOffset ?? this.draft.length,
        mode: this.bashMode ? 'bash' : this.planMode ? 'plan' : 'normal',
        attachments: this.attachments.snapshot()
      }
      this.historyBaseMode = this.planMode ? 'plan' : 'normal'
    }
    const next = this.historyIndex === undefined ? history.length - 1 : Math.max(0, this.historyIndex - 1)
    this.historyIndex = next
    this.setHistoryDraft(history[next] ?? '')
    return true
  }

  private moveComposerCursor(offset: number): void {
    this.draftCursorOffset = offset
    this.draftEpoch += 1
    this.change()
  }

  private setHistoryDraft(value: string): void {
    const parsed = splitBashDraft(value)
    const mode = parsed.bashMode ? 'bash' : this.historyBaseMode ?? 'normal'
    this.invalidateFileCompletion()
    this.applyComposerMode(mode)
    this.draft = parsed.body
    this.attachments.clearForDraft(this.draft)
    this.paletteCaret = null
    this.draftCursorOffset = this.draft.length
    this.draftEpoch += 1
    this.paletteSuppressed = true
    this.paletteIndex = 0
    this.updateCustomEditor(this.draft)
    this.syncDraft(this.draft)
    this.change()
  }

  private restoreHistoryScratch(): void {
    const scratch = this.historyScratch
    this.resetHistoryBrowse()
    if (!scratch) {
      this.setDraftExternal('')
      return
    }
    this.invalidateFileCompletion()
    this.applyComposerMode(scratch.mode)
    this.draft = scratch.draft
    this.attachments.restore(scratch.attachments)
    this.draftCursorOffset = scratch.cursorOffset
    this.draftEpoch += 1
    this.paletteSuppressed = false
    this.paletteIndex = 0
    this.updateCustomEditor(this.draft)
    this.syncDraft(this.draft)
    this.change()
  }

  private historyNext(): void {
    const history = this.promptHistory()
    if (this.historyIndex === undefined) return
    const next = this.historyIndex + 1
    if (next >= history.length) {
      this.restoreHistoryScratch()
      return
    }
    this.historyIndex = next
    this.setHistoryDraft(history[next] ?? '')
  }

  /** Scrolls a visible `/btw` answer from a page key or a wheel over the dock; false when it fits. */
  scrollSideQuestion(direction: 'up' | 'down'): boolean {
    if (!this.sideQuestion?.scrollable) return false
    this.sideQuestion.scroll(direction)
    return true
  }

  handleMouse(event: OpenTuiMouseInput): boolean {
    if (event.type === 'scroll') this.clearHover()
    if (this.stopped || event.type === 'move' || !this.host.hasOverlay()) return false
    return this.input(() => this.host.sendMouseToOverlay(event))
  }

  /** The footer's plan line was clicked: open the Plan draft in the reader. */
  activateFooterPlan(): boolean {
    return this.input(() => {
      const plan = this.turnFooter.view?.plan
      if (this.bashMode || this.host.hasOverlay() || !plan) return false
      this.actOnStep({ kind: 'open-plan', plan })
      return true
    })
  }

  /** A strip step was clicked; Shift-click puts a reply's text in the composer. */
  activateFooterStep(index: number, edit = false): boolean {
    return this.input(() => {
      const step = this.turnFooter.view?.steps[index]
      if (this.bashMode || this.host.hasOverlay() || !step) return false
      this.actOnStep(step.kind === 'open' ? { kind: 'open', step } : step.kind === 'dismiss' ? { kind: 'decline' } : edit || step.send === false ? { kind: 'fill', step } : { kind: 'send', step })
      return true
    })
  }

  handleKey(key: KeyInput): boolean {
    return this.input(() => this.onHandleKey(key))
  }

  private onHandleKey(key: KeyInput): boolean {
    if (this.stopped) return true
    this.clearHover()
    this.statistics = undefined
    if (this.host.hasOverlay()) {
      if (this.clipboardPasteKey(key)) {
        this.attempt(() => this.pasteToOverlay(''))
        return true
      }
      return this.host.sendToOverlay(key.sequence)
    }
    if (this.customEditor) { this.customEditor.handleInput(key.sequence); return true }
    const routed = this.host.emitInput(key.sequence)
    if (routed?.consume) return true
    const data = routed?.data ?? key.sequence
    // The dock renderer owns these keys, before global effort/history shortcuts can consume them.
    if (this.questionDock && (key.name === 'pageup' || key.name === 'pagedown' ||
      (key.ctrl && (key.name === 'home' || key.name === 'end')) ||
      (this.questionDock.view.sketchPreview && key.shift && ['up', 'down', 'left', 'right'].includes(key.name)))) return false
    if (this.handleQuestionKey(key, data)) return true
    // Question editors own their remaining keys; global '?' and '!' shortcuts must not eat input.
    if (this.questionDock && ['note', 'answer'].includes(this.questionDock.view.focus)) return false
    const palette = this.paletteView()
    if (this.turnFooter.view && !palette) {
      const action = this.turnFooter.handle(key, this.draft === '')
      if (action) { this.actOnStep(action); return true }
    }
    if (!this.paletteOpen && key.ctrl && key.name === 'up') { this.historyPrevious(key.cursorOffset); return true }
    if (!this.paletteOpen && key.ctrl && key.name === 'down') { this.historyNext(); return true }
    const plainArrow = !key.ctrl && !key.meta && !key.shift && !key.option && !key.super
    const atDraftEndpoint = this.draft === '' || key.cursorOffset === 0 || key.cursorOffset === this.draft.length
    if (!palette && !this.paletteOpen && !this.fileCompletion && plainArrow && atDraftEndpoint) {
      if (key.name === 'up' && (this.draft === '' || key.cursorOffset !== undefined)) {
        if (this.historyPrevious(key.cursorOffset)) return true
      }
      if (key.name === 'down' && this.historyIndex !== undefined) {
        this.historyNext()
        return true
      }
    }
    if (!palette && !this.paletteOpen && !this.fileCompletion && plainArrow && key.name === 'up' && key.atFirstVisualLine &&
      key.cursorOffset !== undefined && key.cursorOffset > 0) {
      this.moveComposerCursor(0)
      return true
    }
    if (!palette && !this.paletteOpen && !this.fileCompletion && plainArrow && key.name === 'down' && key.atLastVisualLine &&
      key.cursorOffset !== undefined && key.cursorOffset < this.draft.length) {
      this.moveComposerCursor(this.draft.length)
      return true
    }
    if (palette) {
      if (key.name === 'up') { this.paletteIndex = (palette.index - 1 + palette.items.length) % palette.items.length; this.change(); return true }
      if (key.name === 'down') { this.paletteIndex = (palette.index + 1) % palette.items.length; this.change(); return true }
      if (key.name === 'return' || key.name === 'enter') return this.acceptPalette()
      if (key.name === 'tab') return key.shift ? true : this.insertPalette()
      if (key.name === 'escape' || (this.paletteOpen && key.ctrl && key.name === 'c')) {
        this.paletteOpen = false; this.paletteSuppressed = true; this.paletteIndex = 0; this.draftEpoch += 1; this.change(); return true
      }
    }
    if (!this.paletteOpen && !this.bashMode && this.draft.trim() === '' && data.startsWith('!')) {
      this.enterBashMode(data.slice(1))
      return true
    }
    if (!this.paletteOpen && this.bashMode && this.draft === '' && (
      data === '\x7f' || data === '\b' || data === '\x1b[3~' || key.name === 'backspace' || key.name === 'delete'
    )) {
      this.exitBashMode()
      return true
    }
    const fileCompletion = this.fileCompletion
    const unmodified = !key.ctrl && !key.meta && !key.shift && !key.option && !key.super
    if (fileCompletion && key.name === 'tab' && key.shift) {
      this.invalidateFileCompletion()
      this.cycleExecutionMode()
      return true
    }
    if (fileCompletion && unmodified && key.name === 'up') {
      this.fileCompletion = { ...fileCompletion, index: (fileCompletion.index - 1 + fileCompletion.items.length) % fileCompletion.items.length }
      this.change()
      return true
    }
    if (fileCompletion && unmodified && key.name === 'down') {
      this.fileCompletion = { ...fileCompletion, index: (fileCompletion.index + 1) % fileCompletion.items.length }
      this.change()
      return true
    }
    if (fileCompletion && unmodified && (key.name === 'return' || key.name === 'enter' || key.name === 'tab')) return this.acceptFileCompletion()
    if (fileCompletion && unmodified && key.name === 'escape') {
      this.invalidateFileCompletion()
      this.change()
      return true
    }
    if (key.name === 'tab' && !key.shift) {
      if (!this.paletteOpen) this.attempt(() => this.openFileCompletion(key.cursorOffset ?? this.draft.length))
      return true
    }
    if (key.name === 'tab' && key.shift) { this.cycleExecutionMode(); return true }
    if (this.sideQuestion?.scrollable && (key.name === 'pageup' || key.name === 'pagedown')) {
      this.scrollSideQuestion(key.name === 'pageup' ? 'up' : 'down')
      return true
    }
    if (key.name === 'pageup' || key.name === 'pagedown' || (key.ctrl && (key.name === 'home' || key.name === 'end'))) return false
    const is = (action: string): boolean => {
      try { return this.keybindings!.matches(data, action as Parameters<ReturnType<typeof terminalKeybindings>['matches']>[1]) }
      catch { return false }
    }
    if (is('app.commands')) this.openPalette()
    else if (is('app.interrupt')) {
      if (this.sideQuestion?.visible) void this.sideQuestion.dismiss()
      else this.requestUserInterrupt()
    } else if (is('app.clear')) {
      if (this.session.isStreaming) this.requestUserInterrupt()
      else if (this.draft) this.clearDraft()
      else void this.shutdown()
    } else if (is('app.exit') && this.draft === '') void this.shutdown()
    else if (is('app.thinking.cycle')) this.session.cycleThinkingLevel()
    else if (is('app.thinking.increase') || is('app.thinking.decrease')) this.stepThinking(is('app.thinking.increase') ? 1 : -1)
    else if (is('app.thinking.save')) this.session.setThinkingLevel(this.session.thinkingLevel, { persist: true })
    else if (is('app.model.cycleForward') || is('app.model.cycleBackward')) this.attempt(() => this.session.cycleModel(is('app.model.cycleBackward') ? 'backward' : 'forward'))
    else if (is('app.model.select')) this.attempt(() => this.commands!.execute('/model'))
    else if (is('app.tools.expand')) this.ui!.setToolsExpanded(!this.toolsExpanded)
    else if (is('app.thinking.toggle')) {
      const hidden = !this.session.settingsManager.getHideThinkingBlock()
      this.session.settingsManager.setHideThinkingBlock(hidden)
      this.transcript.setThinkingHidden(hidden)
    } else if (is('app.message.steer')) {
      const editor = this.customEditor as (EditorComponent & { getExpandedText?(): string }) | undefined
      this.submit(editor?.getExpandedText?.() ?? (this.bashMode ? `!${this.draft}` : this.draft), false)
    }
    else if (is('app.message.dequeue')) {
      const pending = this.orderedQueue([...this.heldQueue, ...this.captureNativeQueue(true)])
      const deferred = this.deferredInputs.map(input => input.kind === 'plan' ? `/plan ${input.text}` : input.text)
      if (pending.some(entry => entry.images?.length) || this.deferredInputs.some(input => input.kind !== 'bash' && input.images?.length)) this.notify('Images on queued messages were dropped; paste them again.', 'warning')
      this.heldQueue = []
      this.queueDispatchEligible = false
      this.deferredInputs = []
      this.planBarrierOpen = this.planActive || this.activeDeferredKind === 'plan'
      this.setDraftExternal([...pending.map(entry => entry.text), ...deferred, this.draft].filter(Boolean).join('\n'))
    } else if (is('app.editor.external')) this.attempt(() => this.externalEditor())
    else if (is('app.sideQuestion.expand') && this.sideQuestion?.visible) this.sideQuestion.toggleExpanded()
    else if (is('app.message.copy')) {
      if (this.sideQuestion?.visible) this.attempt(() => this.sideQuestion!.copyAnswer())
      else this.attempt(() => this.commands!.execute('/copy'))
    }
    // Cmd+V arrives as a key only in terminals that forward it; most paste on their own.
    else if (is('app.clipboard.pasteImage') || (key.super && key.name === 'v' && !key.ctrl && !key.meta)) this.attempt(() => this.pasteClipboard())
    else if (is('app.suspend')) this.attempt(() => this.suspend())
    else if (is('app.session.new')) this.attempt(() => this.commands!.execute('/new'))
    else if (data === '?' && this.draft === '') this.notify(this.hotkeys())
    else if (this.dropMouseReportTail(key, data)) return true
    else if (!this.extensionShortcut(data)) return false
    this.change()
    return true
  }

  /**
   * A mouse report split across the input parser's timeout arrives as printable keys. Drop it once it
   * is complete instead of typing it into the draft; anything that does not line up stays text.
   */
  private dropMouseReportTail(key: KeyInput, data: string): boolean {
    const match = this.mouseTail.push(data)
    if (!match) return false
    if (!match.inserted) {
      this.change()
      return true
    }
    const caret = key.cursorOffset ?? this.draft.length
    const start = caret - match.inserted.length
    const at = start >= 0 && this.draft.slice(start, caret) === match.inserted
      ? start
      : this.draft.endsWith(match.inserted) ? this.draft.length - match.inserted.length : -1
    if (at < 0) return false
    this.setDraftExternal(this.draft.slice(0, at) + this.draft.slice(at + match.inserted.length), at)
    return true
  }

  /** Asks the harness (which caches the answer for a day) whether npm has a newer version. */
  private async checkForUpdate(): Promise<void> {
    let status: UpdateStatus
    try { status = await controlCall<UpdateStatus>('terminal.update.status', {}, 10_000) }
    catch { return } // An older harness without the method, or no registry: say nothing.
    if (this.stopped) return
    this.update = status
    // The welcome header shows it; a resumed conversation has no header, so it gets one notice.
    if (status.state === 'available' && this.transcript.view().hasUserMessages) this.notify(`Update available: ${status.latest}. Run /update to install it.`)
    this.change()
  }

  private hotkeys(): string {
    return [
      'Tab files/folders · Shift+Tab plan mode', 'Shift+↑/↓ effort · /effort · Ctrl+K commands', 'Ctrl+O expand details · Ctrl+T thinking',
      'Ctrl+L model', 'Ctrl+N new session', '↑/↓ at either draft endpoint browse older/newer history · Ctrl+↑/↓ anywhere',
      'Enter send or queue · Cmd/Ctrl/Alt+Enter steer · Esc dismisses btw or stops reply', 'Ctrl+C clear or quit · Ctrl+D quit',
      'PgUp/PgDn transcript or a long btw answer · Alt+M/Ctrl+] btw full page'
    ].join('\n')
  }

  /** The frame of the working spinner, which the working line and the subagent roster share. */
  private workingSpinnerFrame(since: number): string {
    const indicator = this.ui?.state?.workingIndicator
    const frames = indicator?.frames ?? getWorkingSpinnerFrames(process.env.TERM)
    return spinnerFrameAt(Date.now() - since, frames, indicator?.intervalMs ?? SPINNER_INTERVAL_MS)
  }

  /** The run's real phase when the verb would hide it: a wait, a long tool, a quiet model, a retry. */
  private phaseLabel(): string | null {
    return workingPhase({ now: Date.now(), tools: this.toolsInFlight, subagents: this.subagents, monitors: this.monitors, retry: this.retryPhase, progressAt: this.progressAt, answered: this.answered })
  }

  /** The waiting command, once it has waited long enough to need a row and while no page covers the composer. */
  private visibleCommand(): NonNullable<typeof this.commandRun> | null {
    const run = this.commandRun
    return run && Date.now() - run.since >= COMMAND_STATUS_DELAY_MS && !this.host.hasOverlay() ? run : null
  }

  private working(): OpenTuiView['working'] {
    // A compaction during a run keeps the run's clock; a /compact while idle starts its own.
    const command = this.visibleCommand()
    const since = this.startedAt ?? this.compacting?.since ?? command?.since ?? null
    const active = since !== null
    const badge = monitorBadge(this.monitors)
    if (!active && this.completedWorkingStatus) {
      return { active: false, frame: '', monitorBadge: badge?.label ?? null, ...this.completedWorkingStatus }
    }
    const paused = Boolean(badge && (badge.paused || (this.toolsInFlight.size > 0 && [...this.toolsInFlight.values()].every(tool => tool.name === 'monitor' || tool.name === 'monitor_wait'))))
    const state = this.ui?.state
    const label = !active
      ? ''
      : this.compacting
        ? this.compacting.label
        : command && this.startedAt === null
          ? `${command.label}${command.cancellable ? ' (Esc cancels)' : ''}`
        : state?.workingVisible === false ? '' : state?.workingMessage ?? this.phaseLabel() ?? this.activeVerb ?? 'Working…'
    const elapsedMs = since !== null ? Math.max(0, Date.now() - since) : null
    const frame = since !== null ? (paused ? '⏸' : this.workingSpinnerFrame(since)) : ''
    return {
      active,
      paused,
      monitorBadge: badge?.label ?? null,
      frame,
      label,
      elapsedMs,
      // A /compact while idle has no response rate of its own; a parked monitor spends 0 tok/s.
      tokensPerSecond: paused ? 0 : (this.startedAt !== null ? this.lastResponseTokensPerSecond : null)
    }
  }

  private componentLines(component: Mounted | undefined, width: number): AnsiLine[] | undefined {
    if (!component) return undefined
    try { return parseAnsi(component.render(Math.max(1, width)).join('\n')) }
    catch (error) { return parseAnsi(`Component could not be drawn: ${error instanceof Error ? error.message : String(error)}`) }
  }

  /** The session's snapshot and token totals; reused between the deltas of one streamed message. */
  private sessionStatistics(): NonNullable<OpenTuiApplication['statistics']> {
    const now = performance.now()
    if (this.startedAt !== null && this.statistics && now - this.statistics.at < STATISTICS_INTERVAL_MS) return this.statistics
    const snapshot = this.runtime?.snapshot()
    let inputTokens = 0
    let outputTokens = 0
    let cache: CacheUsage = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0 }
    try {
      const stats = this.session.getSessionStats()
      const usage = stats.tokens
      inputTokens = (usage.input ?? 0) + (usage.cacheRead ?? 0)
      outputTokens = usage.output ?? 0
      cache = recentCacheUsage(this.session.messages)
    } catch { /* A session being replaced has no statistics for a frame. */ }
    return this.statistics = { at: now, snapshot, inputTokens, outputTokens, cache }
  }

  view(): OpenTuiView {
    const { snapshot, inputTokens, outputTokens, cache } = this.sessionStatistics()
    const transcript = this.transcript.view()
    const items: readonly TranscriptItem[] = this.compacting
      ? [...transcript.items.slice(0, this.compacting.position), { kind: 'compacting', id: 'live-compaction', label: this.compacting.label }, ...transcript.items.slice(this.compacting.position)]
      : transcript.items
    const width = Math.max(20, this.host.columns - 4)
    const above: AnsiLine[][] = []
    const below: AnsiLine[][] = []
    for (const widget of this.widgets.values()) {
      const lines = this.componentLines(widget.component, width)
      if (lines) (widget.placement === 'belowEditor' ? below : above).push(lines)
    }
    const sideQuestionDock = this.componentLines(this.sideQuestionDock, width)
    return {
      remoteControl: this.remoteState,
      update: this.update?.state === 'available' ? this.update.latest ?? null : null,
      goal: goalFooter(this.runtime?.goal?.get() ?? null),
      // Single-line notices can accompany the welcome; multiline output such as /help takes over the transcript.
      home: !transcript.hasMultilineNotice && items.every(item => item.kind === 'notice'),
      sessionName: snapshot?.name,
      cwd: snapshot?.cwd ?? process.cwd(),
      branch: this.branch,
      account: snapshot?.account?.label,
      model: snapshot?.model,
      thinking: snapshot?.thinkingLevel ?? 'off',
      inputTokens,
      outputTokens,
      cache,
      subscription: snapshot?.subscription ?? false,
      items,
      hasUserMessages: transcript.hasUserMessages,
      slashCommandNames: this.currentSlashCommandNames(),
      skillNames: this.currentSkillNames(),
      draft: this.paletteOpen ? this.paletteFilter : this.draft,
      draftEpoch: this.draftEpoch,
      draftCursorOffset: this.draftCursorOffset,
      attachments: this.attachments.labels(),
      insertion: this.insertion,
      bashMode: this.bashMode,
      planMode: this.planMode,
      turnFooter: !this.bashMode ? this.turnFooter.view : null,
      // The dock renders above, so its overflow is known before this view is read.
      sideQuestionScrollable: this.sideQuestion?.scrollable ?? false,
      sideQuestionDock,
      questionDock: this.questionDock?.view ?? null,
      pendingMessages: [
        ...this.queueEntries().map(entry => ({ kind: entry.kind, text: entry.text })),
        ...this.deferredInputs.map(input => ({ kind: input.kind, text: input.text }))
      ],
      working: { ...this.working(), sessionName: snapshot?.name },
      statuses: [...this.statuses.values()],
      toast: this.toastMessage ?? null,
      linkHint: this.hover?.hint ?? (this.imageHovered ? IMAGE_HINT : null),
      palette: this.paletteView(),
      fileCompletion: this.fileCompletion,
      overlay: this.host.overlay(),
      customEditor: this.customEditor ? this.componentLines(this.customEditor as Mounted, width) : undefined,
      header: this.componentLines(this.header, width),
      footer: this.componentLines(this.footer, width),
      widgets: { above, below },
      subagents: subagentRoster(this.subagents, width, this.workingSpinnerFrame(this.startedAt ?? Date.now())),
      monitors: monitorsRoster(this.monitors, width, this.workingSpinnerFrame(this.startedAt ?? Date.now())),
      toolsExpanded: this.toolsExpanded,
      presence: this.presenceView()
    }
  }

  private presenceRunning(): string[] {
    return [...this.toolsInFlight.values()].map(tool => tool.name).filter(isPresenceTool)
  }

  /** Reads the session's latest presence cue while a browser or desktop tool runs, and a little after. */
  private pollPresence(now: number): void {
    const running = this.presenceRunning().length > 0
    if (running) this.presenceEndedAt = now
    const wanted = running || now - this.presenceEndedAt <= PRESENCE_LINGER_MS
    if (!wanted || this.presencePolling || now - this.presencePolledAt < 250) return
    this.presencePolling = true
    this.presencePolledAt = now
    void controlCall<{ config?: { terminal?: unknown }; cue?: Record<string, unknown> | null }>('terminal.presence', {}, 5_000)
      .then(result => {
        this.presenceOn = result?.config?.terminal !== false
        const cue = result?.cue
        if (cue && (cue.phase === 'start' || cue.phase === 'end') && typeof cue.kind === 'string' && typeof cue.label === 'string' && typeof cue.where === 'string') {
          const next: PresenceCueView = { phase: cue.phase, kind: cue.kind as PresenceCueView['kind'], label: cue.label, where: cue.where, ...(typeof cue.ok === 'boolean' ? { ok: cue.ok } : {}) }
          const same = this.presenceCue && JSON.stringify(this.presenceCue.cue) === JSON.stringify(next)
          if (!same) this.presenceCue = { cue: next, at: Date.now() }
        }
      })
      // An older harness has no presence call: the glow still follows the tool rows.
      .catch(() => undefined)
      .finally(() => { this.presencePolling = false })
  }

  private presenceView(): OpenTuiView['presence'] {
    if (!this.presenceOn || process.env.NO_COLOR) return null
    const now = Date.now()
    const running = this.presenceRunning()
    const line = presenceLineText({ cue: this.presenceCue?.cue ?? null, cueAt: this.presenceCue?.at ?? 0, running, now })
    if (!line && running.length === 0) return null
    return { line, glow: presenceGlow(now) }
  }

  /** A bracketed paste from the terminal (Cmd+V, drag and drop) reaching the composer or an overlay. */
  paste(text: string): void {
    this.attempt(() => this.host.hasOverlay() ? this.pasteToOverlay(text) : this.handlePaste(text))
  }

  private async pasteToOverlay(text: string): Promise<void> {
    let payload = text
    if (!payload) payload = await this.readClipboardText() ?? ''
    const normalized = normalizeDialogPaste(payload)
    if (normalized) this.host.sendPasteToOverlay(normalized)
  }

  private async readClipboardText(): Promise<string | null> {
    return (await loadPiAdapter()).readClipboardText()
  }

  private async handlePaste(text: string): Promise<void> {
    // Terminals paste nothing when the clipboard holds only an image, so read it ourselves.
    if (!text.trim()) return this.pasteClipboard()
    const paths = parsePastedImagePaths(text, existsSync)
    if (paths) return this.attachImageFiles(paths)
    this.pasteText(text)
  }

  private async pasteClipboard(): Promise<void> {
    const adapter = await loadPiAdapter()
    const files = await adapter.readClipboardFilePaths()
    if (files?.length) {
      if (files.some(file => /[\x00-\x1f\x7f]/u.test(file))) throw new Error('Clipboard file paths contain control characters.')
      const images = files.filter(file => imageMimeTypeForPath(file))
      const others = files.filter(file => !imageMimeTypeForPath(file))
      if (images.length) await this.attachImageFiles(images)
      if (others.length) this.insert(others.join('\n'))
      return
    }
    const image = await adapter.readClipboardImage()
    if (image) return this.attachImage(image.bytes, image.mimeType)
    const text = await adapter.readClipboardText()
    if (text?.trim()) {
      const paths = parsePastedImagePaths(text, existsSync)
      if (paths) return this.attachImageFiles(paths)
      this.pasteText(text)
    }
  }

  private pasteText(text: string): void {
    const normalized = text.replace(/\r\n?/gu, '\n')
    if (!isLargePaste(normalized) || this.customEditor) { this.insert(normalized); return }
    this.insert(this.attachments.addText(normalized).label)
  }

  private async attachImageFiles(paths: string[]): Promise<void> {
    const staged = await stageClipboardFiles(paths)
    if (staged.cleanup) this.cleanup.push(staged.cleanup)
    for (const path of staged.paths) {
      const mimeType = imageMimeTypeForPath(path)
      if (!mimeType) continue
      await this.attachImage(await readFile(path), mimeType)
    }
  }

  private async attachImage(bytes: Uint8Array, mimeType: string): Promise<void> {
    if (this.customEditor) throw new Error('This editor does not take images.')
    if (this.bashMode) throw new Error('Images cannot be attached to a Bash command.')
    const model = this.session.model
    if (model && !model.input.includes('image')) throw new Error(`${model.name || model.id} does not accept images. Choose another model with /model.`)
    const resized = await resizeImage(bytes, mimeType)
    if (!resized && bytes.byteLength > MAX_UNRESIZED_IMAGE_BYTES) throw new Error('The image is too large to send.')
    const item = this.attachments.addImage(resized?.data ?? Buffer.from(bytes).toString('base64'), resized?.mimeType ?? mimeType)
    this.insert(`${item.label} `)
  }

  /** Inserts at the composer's cursor; the composer reports the new draft back. */
  private insert(text: string): void {
    if (!text) return
    this.mouseTail.reset()
    if (this.customEditor?.getExpandedText) {
      const editor = this.customEditor as { insertTextAtCursor?(value: string): void }
      if (editor.insertTextAtCursor) { editor.insertTextAtCursor(text); this.change(); return }
    }
    if (this.customEditor) { this.setDraftExternal(`${this.customEditor.getText()}${text}`); return }
    this.insertion = { epoch: (this.insertion?.epoch ?? 0) + 1, text }
    this.change()
  }

  /** Opens a file in the person's editor with the renderer suspended, and returns once it closes. */
  private async editFile(file: string): Promise<void> {
    const editor = process.env.VISUAL || process.env.EDITOR
    if (!editor) throw new Error('Set VISUAL or EDITOR to open an external editor.')
    const renderer = this.renderer
    if (!renderer) throw new Error('The terminal renderer is not ready.')
    await renderer.suspend()
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.env.SHELL || '/bin/sh', ['-c', `${editor} "$1"`, 'harness-editor', file], { stdio: 'inherit' })
        child.once('error', reject)
        child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Editor exited with ${code}.`)))
      })
    } finally {
      await renderer.resume()
    }
  }

  private async externalEditor(): Promise<void> {
    const directory = await mkdtemp(join(tmpdir(), 'harness-editor-'))
    const file = join(directory, 'prompt.md')
    try {
      await writeFile(file, this.customEditor?.getExpandedText?.() ?? this.draft, { mode: 0o600 })
      await this.editFile(file)
      this.setDraftExternal(await readFile(file, 'utf8'))
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  private async suspend(): Promise<void> {
    if (process.platform === 'win32') throw new Error('Suspending is unavailable on Windows.')
    if (!this.renderer) throw new Error('The terminal renderer is not ready.')
    await this.renderer.suspend()
    process.kill(process.pid, 'SIGTSTP')
  }

  shutdown(): Promise<void> {
    return this.closing ??= (async () => {
      const protect = (action: () => void | Promise<void>) => {
        try {
          const result = action()
          if (result instanceof Promise) result.catch(error => { this.failure ??= error instanceof Error ? error : new Error(String(error)) })
        } catch (error) { this.failure ??= error instanceof Error ? error : new Error(String(error)) }
      }
      this.stopped = true
      // A command still waiting (an npm install, say) must not outlive the terminal.
      this.commandRun?.controller.abort()
      this.mouseTail.reset()
      this.decisionWatch?.abort()
      if (this.toastTimer) clearTimeout(this.toastTimer)
      this.toastTimer = undefined
      if (this.publishTimer) clearTimeout(this.publishTimer)
      this.publishTimer = undefined
      protect(() => this.pendingAbort?.abort())
      protect(() => { this.questionDock?.cancel(); this.questionDock = undefined })
      protect(() => { void this.sideQuestion?.dismiss() })
      protect(() => this.ui?.dispose())
      try { await this.runtime?.dispose() }
      catch (error) { this.failure ??= error instanceof Error ? error : new Error(String(error)) }
      finally {
        for (const cleanup of this.cleanup.splice(0)) {
          try { await cleanup() }
          catch (error) { this.failure ??= error instanceof Error ? error : new Error(String(error)) }
        }
        protect(() => this.transcript.clear())
        protect(() => this.release(this.header))
        protect(() => this.release(this.footer))
        for (const widget of this.widgets.values()) protect(() => this.release(widget.component))
        this.widgets.clear()
        protect(() => this.release(this.sideQuestionDock))
        this.sideQuestionDock = undefined
        protect(() => this.release(this.customEditor as Mounted | undefined))
        protect(() => this.host.dispose())
        try { this.stopHandler?.() }
        catch (error) { this.failure ??= error instanceof Error ? error : new Error(String(error)) }
        this.finish()
      }
    })()
  }
}

export function runOpenTuiFrontend(args: string[]): OpenTuiApplication {
  return new OpenTuiApplication(args)
}
