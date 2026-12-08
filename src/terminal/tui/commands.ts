import { formatInspection, formatSection } from '../../presets/format'
import { changesArguments, type ChangesSelection } from './pages/changesPage'
import type { PresetInspection } from '../../presets/inspect'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { SessionManager, type AgentSession, type ExtensionUIContext } from '@earendil-works/pi-coding-agent'
import { CORE_COMMANDS, coreCommand } from '../../commands/registry'
import { commandRoutes, promptCommandAvailable } from '../../commands/routes'
import { BUILTIN_PLUGIN_REGISTRY } from '../../plugins/builtin'
import type { Plugin } from '../../plugins/types'
import { pluginCommandPrefix } from '../../plugins/commandPrefix'
import { PageOverlay } from './pageOverlay'
import { ModelPicker } from './modelPicker'
import { TreePicker } from './treePicker'
import { createCommandPage, type CommandPageId } from './commandPages'
import { pageOverlayOptions } from './dialogGeometry'
import type { SessionStatusEntry } from '../../sessions/sessionStatus'
import type { SessionPin } from '../../sessions/pins'
import { ResumeSessionsPage } from './sessionPicker'
import type { SkillEntry } from './skillInvocation'
import type { TerminalRuntime } from './runtime'
import type { TerminalTrajectoryRun, TerminalTrajectorySnapshot } from '../trajectory'
import type { TodoEntry } from '../opentui/model'
import type { TerminalSubagentActivity } from '../subagentMonitor'
import type { MonitorSnapshot } from '../../monitor/monitors'
import { groupTerminalCommands, type TerminalCommandCompletion, type TerminalCommandHelpGroup } from '../commandHelp'
import { createBuiltinPluginCommandHandlers } from './pluginCommands'
import { TextPage } from './pages/textPage'
import { createVariantCommands } from './variantCommands'
import type { UpdateStatus } from '../../update/check'
import { updateStatusText } from '../../update/cli'
import { installUpdate } from '../../update/install'
export type { TerminalCommandCompletion } from '../commandHelp'

export type FollowUpQueueEntry = { id: string; kind: 'steering' | 'followUp'; text: string; hasImages: boolean }

export type FollowUpQueueEditor = {
  entries(): readonly FollowUpQueueEntry[]
  edit(id: string): Promise<void>
  sendNext(): Promise<void>
  remove(id: string): void
  close(): void
}

export interface TerminalCommandHost {
  session(): AgentSession
  followUpQueue(): FollowUpQueueEditor
  /** Navigation is scope checked by the Harness runtime adapter. */
  runtime(): Pick<TerminalRuntime, 'newSession' | 'switchSession' | 'fork' | 'importFromJsonl' | 'reload' | 'navigateTree' | 'installationDeviceId' | 'permissions' | 'setFullPermission' | 'setGlobalTool' | 'snapshot' | 'interrupt'>
  /** The protected `accounts.*`, `plugins.*` and `hub.*` calls of this session, made with its control key. */
  /** Protected Harness calls made with this session's control key. */
  control: <T = unknown>(method: string, params?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>
  /**
   * Names what the running command waits for, as a status row with the time it has taken (INV-TUI-9).
   * With `cancellable`, Esc fires the signal `work` receives; without it, Esc says the command cannot stop.
   */
  withStatus: <T>(label: string, work: (signal: AbortSignal) => Promise<T>, options?: { cancellable?: boolean }) => Promise<T>
  ui: ExtensionUIContext
  cwd(): string
  branch(): string | null
  sessionDirectory(): string
  refresh(): void
  changed(): void
  showHelp(groups: TerminalCommandHelpGroup[]): void
  /** The latest todo list of this reply, or an empty list. */
  todo(): Promise<readonly TodoEntry[]>
  showTodo(items: readonly TodoEntry[]): void
  plan(brief: string): void
  /** Switches the composer's plan mode, for `/plan on|off|toggle` and when Super Agent takes over. */
  setPlanMode(mode: 'on' | 'off' | 'toggle'): void
  /** Sends a person's text as a normal reply in this conversation. */
  run(text: string): Promise<void>
  /** Runs `/goal` and returns the text to show (ADR-0072). */
  goal(argument: string): Promise<string>
  /** Optional handler for `/super` (Super Agent mode). */
  super?(argument: string): Promise<string>
  /** Asks a side question in its own tool-free session; empty text dismisses the one showing. */
  btw(question: string): Promise<void>
  shutdown(): void
  setEditorText(text: string): void
  copyText(text: string): Promise<void>
  suspend?(): Promise<void>
  /** Opens a file in the person's editor and resolves once the editor closes. */
  editFile?(path: string): Promise<void>
  hotkeys?(): string
  /** Shares an update check with the welcome header. */
  updateFound?(status: UpdateStatus): void
  /** Follow `/remote-control` after it starts: the status bar, and pairing requests. */
  watchRemoteControl?(): void
  logs: { read(): Promise<string> }
  subagents(): readonly TerminalSubagentActivity[]
  monitors?(): readonly MonitorSnapshot[]
  stopMonitor?(monitorId: string): Promise<unknown>
  trajectory: {
    list(): Promise<TerminalTrajectoryRun[]>
    read(runId: string, afterSequence?: number): Promise<TerminalTrajectorySnapshot>
  }
}

const TERMINAL_DESCRIPTIONS: Record<string, string> = {
  skills: 'Inspect and use skills (reusable instructions); discover more',
  mcp: 'Manage MCP servers and their tools',
  plugins: 'Manage plugin bundles, packages, trust and settings',
  marketplace: 'Browse Marketplace and manage catalog installs'
}

const BUILTINS: TerminalCommandCompletion[] = CORE_COMMANDS.map((command) => ({
  name: command.name,
  ...('aliases' in command ? { aliases: [...command.aliases] } : {}),
  description: TERMINAL_DESCRIPTIONS[command.name] ?? command.description,
  group: command.group
}))

const COMMAND_ALIASES = new Map(BUILTINS.flatMap(command => (command.aliases ?? []).map(alias => [alias, command.name] as const)))
const CORE_PROMPT_NAMES = new Set([...BUILTINS.map(command => command.name), ...COMMAND_ALIASES.keys()])

const LEGACY_BUILTIN_COMMAND_ALIASES = new Map<string, string>([
  ['doctor:doctor', 'doctor'], ['plugin:doctor', 'doctor'],
  ['worktrees:worktree', 'worktree'], ['plugin:worktree', 'worktree'],
  ['history:trajectory', 'trajectory'], ['plugin:trajectory', 'trajectory'],
  ['subagents:subagents', 'subagents'], ['plugin:subagents', 'subagents'],
  ['subagents:agents', 'agents'], ['plugin:agents', 'agents']
])

export function createTerminalCommands(host: TerminalCommandHost) {
  const notify = (text: string) => host.ui.notify(text, 'info')
  const choose = async <T>(title: string, items: T[], label: (item: T, index: number) => string) => {
    const labels = items.map(label)
    const selected = await host.ui.select(title, labels)
    return selected === undefined ? undefined : items[labels.indexOf(selected)]
  }
  /** The skills this session may be asked to use, each invoked as `$name`. Off with the "Skill commands" setting. */
  const skills = (): SkillEntry[] => {
    const session = host.session()
    if (!session.settingsManager.getEnableSkillCommands()) return []
    return session.resourceLoader.getSkills().skills.map((skill) => ({ name: skill.name, description: skill.description }))
  }
  let builtinPlugins: Plugin[] | undefined
  let superModeActive = false
  let pluginRefreshAt = 0
  const refreshBuiltinPlugins = (): void => {
    if (Date.now() - pluginRefreshAt < 1_000) return
    pluginRefreshAt = Date.now()
    void host.control<Plugin[]>('plugins.list').then(plugins => {
      builtinPlugins = plugins
      host.changed()
    }).catch(() => { builtinPlugins = undefined; host.changed() })
  }
  const builtinCommandEnabled = (command: { pluginId: string; name: string }): boolean => {
    const contribution = builtinPlugins?.find(plugin => plugin.id === command.pluginId)?.contributions.find(item => item.kind === 'command' && item.name === command.name)
    return command.pluginId === 'variant-management' ? contribution?.state === 'on' : contribution?.state !== 'off'
  }
  const requireVariantManagement = async (): Promise<void> => {
    builtinPlugins = await host.control<Plugin[]>('plugins.list')
    const manage = { pluginId: 'variant-management', name: 'manage' }
    if (!builtinCommandEnabled(manage)) throw new Error('Variant management is disabled or unavailable.')
  }
  const guardedVariantControl: typeof host.control = async (method, params) => {
    if (['terminal.variant.switch', 'terminal.variant.restore', 'terminal.variant.tag', 'terminal.variant.untag', 'terminal.variant.revert', 'terminal.refine.prepare', 'terminal.refine.start', 'terminal.refine.adopt', 'terminal.refine.recoverLegacy'].includes(method)) await requireVariantManagement()
    return host.control(method, params)
  }
  const showText = async (title: string, text: string): Promise<void> => {
    await host.ui.custom<void>((tui, _theme, _keys, done) => {
      const page = new TextPage(title, text, host.changed)
      return new PageOverlay({ page, tui, theme: () => host.ui.theme, close: () => done(undefined), changed: host.changed })
    }, { overlay: true, overlayOptions: pageOverlayOptions('fullscreen') })
  }

  async function openPage(id: CommandPageId, options: { runId?: string; url?: string; usageTab?: 'analysis' | 'limit' | 'accounts'; usagePeriod?: 'today' | '7d' | '30d' | 'all'; contextTab?: 'details' | 'request' | 'growth'; caseQuery?: string; changes?: ChangesSelection } = {}) {
    let close = () => {}
    const page = createCommandPage(host, id, {
      ...options,
      showText,
      ...(id === 'variant' ? { variant: { manageVersions: () => variantCommands.variant(''), compareVersions: (from, to) => variantCommands.variant(`diff ${from} ${to}`), refine: argument => variantCommands.refine(argument), showText } } : {}),
      close: () => close(), navigate: (target, runId) => { close(); setTimeout(() => void openPage(target, { runId }), 0) }
    })
    await host.ui.custom<void>((tui, _theme, _keys, done) => {
      close = () => done(undefined)
      return new PageOverlay({ page, tui, theme: () => host.ui.theme, close, changed: host.changed })
    }, { overlay: true, overlayOptions: pageOverlayOptions(page.presentation) })
  }

  const variantCommands = createVariantCommands({
    session: () => host.session(), control: guardedVariantControl, withStatus: (label, work) => host.withStatus(label, work), ui: host.ui,
    shutdown: () => host.shutdown(), showText
  })

  const pluginHandlers = createBuiltinPluginCommandHandlers(host, openPage, variantCommands)
  const pluginCommands = BUILTIN_PLUGIN_REGISTRY.commands()
  const builtinPrefixes = new Map(pluginCommands.map(command => [command.prefix, command.pluginId]))
  const prefixCache = new WeakMap<object, string>()
  type ExtensionCommand = ReturnType<AgentSession['extensionRunner']['getRegisteredCommands']>[number]
  const extensionCommands = () => {
    return commandRoutes(host.session().extensionRunner.getRegisteredCommands().map(command => {
      const source = command.sourceInfo
      let prefix = prefixCache.get(source)
      if (!prefix) {
        prefix = pluginCommandPrefix(source)
        prefixCache.set(source, prefix)
      }
      const owner = source.origin === 'package'
        ? `package:${source.baseDir ?? source.source}`
        : `extension:${source.path}`
      return { ...command, prefix, owner, path: source.path }
    }))
  }
  const coreCommandNames = (session: AgentSession): Set<string> => new Set([
    ...BUILTINS.flatMap(command => [command.name, ...(command.aliases ?? [])]),
    ...session.resourceLoader.getPrompts().prompts.map(prompt => prompt.name)
  ])

  const runBuiltinPluginCommand = async (command: typeof pluginCommands[number], argument: string) => {
    try {
      if (command.pluginId === 'variant-management') builtinPlugins = await host.control<Plugin[]>('plugins.list')
      // Annotate live switches itself on when typed (pluginCommands.ts); every other plugin stays off until enabled.
      if (command.pluginId !== 'annotations' && !builtinCommandEnabled(command)) {
        host.ui.notify('The Variant plugin is disabled. Enable it in /plugins and reopen the terminal to use its commands.', 'info')
        return
      }
      const handler = pluginHandlers.get(`${command.pluginId}:${command.name}`)
      if (!handler) throw new Error(`No terminal handler for built-in plugin command ${command.pluginId}:${command.name}.`)
      await handler(argument)
      host.refresh()
    } catch (error) { host.ui.notify(error instanceof Error ? error.message : String(error), 'error') }
  }

  const runExtensionCommand = async (registered: ExtensionCommand, argument: string, route: string) => {
    try {
      const command = host.session().extensionRunner.getCommand(registered.invocationName)
      if (!command) throw new Error(`Plugin command /${route} is no longer registered. Reload trusted resources.`)
      await command.handler(argument, host.session().extensionRunner.createCommandContext())
      host.refresh()
    } catch (error) { host.ui.notify(error instanceof Error ? error.message : String(error), 'error') }
  }

  const runNamespacedCommand = async (typedName: string, argument: string): Promise<boolean> => {
    const separator = typedName.indexOf(':')
    if (separator < 1) return false
    const prefix = typedName.slice(0, separator)
    const name = typedName.slice(separator + 1)
    if (prefix === 'plugin') {
      host.ui.notify(`Unknown plugin command: /${typedName}. Use its owner-qualified command.`, 'error')
      return true
    }
    if (host.session().resourceLoader.getPrompts().prompts.some(prompt => prompt.name === typedName)) return false
    const builtin = name ? BUILTIN_PLUGIN_REGISTRY.command(prefix, name) : BUILTIN_PLUGIN_REGISTRY.defaultCommand(prefix)
    const extensions = extensionCommands()
    const isBuiltinPrefix = builtinPrefixes.has(prefix)
    const isExtensionPrefix = extensions.ownersByPrefix.has(prefix)
    if (!builtin && !isBuiltinPrefix && !isExtensionPrefix) return false
    if (builtin) {
      const competitors = extensions.routes.get(`${prefix}:${builtin.name}`) ?? []
      if (competitors.length) {
        host.ui.notify(`Extension command /${prefix}:${builtin.name} from ${competitors.map(command => command.sourceInfo.path).join(', ')} is unavailable because the prefix belongs to built-in ${builtin.pluginId}.`, 'error')
      }
      await runBuiltinPluginCommand(builtin, argument)
      return true
    }
    if (extensions.conflictingPrefixes.has(prefix)) {
      host.ui.notify(`Plugin prefix /${prefix}: is ambiguous or reserved. Owners: ${extensions.conflictingPrefixes.get(prefix)!.join(', ')}.`, 'error')
      return true
    }
    if (!name) {
      host.ui.notify(`Plugin /${prefix}: has no default command. Use /help to list its commands.`, 'error')
      return true
    }
    const matches = extensions.routes.get(`${prefix}:${name}`) ?? []
    if (matches.length > 1) {
      host.ui.notify(`Plugin command /${prefix}:${name} is ambiguous. Registered by: ${matches.map(command => command.sourceInfo.path).join(', ')}.`, 'error')
      return true
    }
    if (matches.length === 1) {
      await runExtensionCommand(matches[0]!, argument, `${prefix}:${name}`)
      return true
    }
    host.ui.notify(`Unknown plugin command: /${typedName}. Use /help to list the commands.`, 'error')
    return true
  }

  const legacyAliases = (): string[] => {
    const session = host.session()
    const coreNames = coreCommandNames(session)
    return [...LEGACY_BUILTIN_COMMAND_ALIASES.keys()].filter(name => !name.startsWith('plugin:') && !coreNames.has(name))
  }

  const completions = (): TerminalCommandCompletion[] => {
    refreshBuiltinPlugins()
    const session = host.session()
    const prompts = session.resourceLoader.getPrompts().prompts
    const commands = new Map(BUILTINS.map(command => [command.name, command]))
    for (const command of pluginCommands) {
      if (command.rootOnly || !builtinCommandEnabled(command)) continue
      const invocation = `${command.prefix}:${command.name}`
      commands.set(invocation, { name: invocation, description: command.description, group: 'Plugins' })
    }
    for (const module of BUILTIN_PLUGIN_REGISTRY.modules) {
      const defaultCommand = module.defaultCommand && BUILTIN_PLUGIN_REGISTRY.defaultCommand(module.commandPrefix ?? module.descriptor.id)
      if (defaultCommand && builtinCommandEnabled(defaultCommand)) {
        const invocation = `${defaultCommand.prefix}:`
        commands.set(invocation, { name: invocation, description: defaultCommand.description, group: 'Plugins' })
      }
    }
    const extensions = extensionCommands()
    for (const [route, matches] of extensions.routes) {
      const prefix = route.slice(0, route.indexOf(':'))
      if (matches.length !== 1 || extensions.conflictingPrefixes.has(prefix)) continue
      if (BUILTIN_PLUGIN_REGISTRY.command(prefix, matches[0]!.name)) continue
      commands.set(route, { name: route, description: matches[0]!.description, group: 'Plugins' })
    }
    const extensionNames = new Set(extensions.byName.keys())
    for (const prompt of prompts) {
      if ((prompt.name.includes(':') || promptCommandAvailable(prompt.name, new Set([...commands.keys(), ...COMMAND_ALIASES.keys()]), extensionNames)) && !commands.has(prompt.name)) commands.set(prompt.name, { name: prompt.name, description: prompt.description, group: 'Prompts' })
    }
    return [...commands.values()]
  }

  async function execute(text: string): Promise<boolean> {
    const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text.trim())
    if (!match) return false
    const typedName = match[1]!
    const argument = match[2]?.trim() ?? ''
    const legacyBuiltin = typedName.startsWith('plugin:') ? undefined : LEGACY_BUILTIN_COMMAND_ALIASES.get(typedName)
    if (!legacyBuiltin && await runNamespacedCommand(typedName, argument)) return true
    const session = host.session()
    const name = coreCommand(legacyBuiltin ?? typedName)?.name ?? legacyBuiltin ?? typedName
    const builtin = BUILTINS.find(item => item.name === name)
    if (!builtin) {
      // A skill is offered as $name; the typed /skill:name form still reaches the SDK, which expands it.
      if (skills().some(skill => `skill:${skill.name}` === name)) return false
      const prompt = session.resourceLoader.getPrompts().prompts.some(item => item.name === name)
      if (prompt && (name.includes(':') || promptCommandAvailable(name, CORE_PROMPT_NAMES, new Set(extensionCommands().byName.keys())))) return false
      host.ui.notify(`Unknown command: /${name}. Use /help to list commands.`, 'error')
      return true
    }
    try {
      switch (name) {
        case 'help': host.showHelp(groupTerminalCommands(completions())); break
        case 'plan': {
          const lower = argument.toLowerCase()
          if (!argument) { host.setPlanMode('on'); break }
          if (lower === 'on' || lower === 'off' || lower === 'toggle') { host.setPlanMode(lower); break }
          host.plan(argument)
          break
        }
        case 'goal': host.ui.notify(await host.goal(argument), 'info'); break
        case 'super': {
          if (host.super) {
            host.ui.notify(await host.super(argument), 'info')
            break
          }
          const lower = argument.toLowerCase()
          if (!argument || lower === 'toggle' || lower === 'on' || lower === 'off') {
            superModeActive = lower === 'on' ? true : lower === 'off' ? false : !superModeActive
            if (superModeActive) host.setPlanMode('off')
            host.ui.setStatus('super', superModeActive ? 'super' : undefined)
            notify(superModeActive
              ? 'Super Agent mode enabled: heavy tasks delegate to non-blocking background subagents.'
              : 'Super Agent mode disabled.')
            break
          }
          await host.run(`[Super Agent Mode: Stay responsive in the main session and delegate heavy multi-step work via spawn_subagent with background: true.]\n\n${argument}`)
          break
        }
        case 'space':
        case 'preset': {
          // `/space` (and its old name `/preset`) shows or switches the space: Chat, Code or Bench (spaces-04).
          const choices = [
            { id: 'chat', label: 'Chat — Everyday Q&A, research, interactive cards & visuals' },
            { id: 'code', label: 'Code — Software engineering, local repo & shell' },
            { id: 'bench', label: 'Bench — Inspect, edit, version and experiment on every agent' }
          ]
          const spaceOf = (word: string): string | null => word === 'bench' || word === 'workbench' ? 'workbench' : word === 'office' ? 'chat' : ['chat', 'code'].includes(word) ? word : null
          let target = argument.toLowerCase()
          const [first, ...restWords] = target.split(/\s+/)
          if (first === 'agents' || first === 'fork') {
            // A space's agents, and a fork of the current one (spaces-06).
            if (first === 'fork') {
              const name = argument.split(/\s+/).slice(1).join(' ').trim()
              if (!name) throw new Error('Use /space fork <name>, for example /space fork Tutor.')
              const agent = await host.withStatus('Making the agent…', () => host.control<{ scope: string; name: string }>('terminal.space.fork', { name }))
              notify(`Made ${agent.name} (${agent.scope}). It has its own history; the agent it came from is unchanged.`)
              break
            }
            const agents = await host.control<{ scope: string; name: string; default: boolean; head: string | null }[]>('terminal.space.agents')
            await showText('Agents in this space', agents.map(agent => `${agent.name}${agent.default ? ' (default)' : ''} · ${agent.scope} · ${agent.head?.slice(0, 8) ?? 'no version'}`).join('\n'))
            break
          }
          if (first === 'inspect') {
            const words = restWords.filter(Boolean)
            const view = words.includes('prompt') ? 'prompt' : 'breakdown'
            const named = words.map(spaceOf).find(Boolean)
            const sectionWords = words.filter(word => word !== 'prompt' && !spaceOf(word))
            const inspected = await host.withStatus('Reading the space…', () => host.control<PresetInspection>('terminal.preset.inspect', named ? { preset: named } : {}))
            if (sectionWords.length) {
              const one = formatSection(inspected, sectionWords.join(' '))
              if (!one) throw new Error(`No section named "${sectionWords.join(' ')}". Type /space inspect to list them.`)
              await showText(`${inspected.preset.label} · ${one.title}`, one.text)
              break
            }
            await showText(`${inspected.preset.label}${view === 'prompt' ? ': system prompt' : ''}`, formatInspection(inspected, view))
            break
          }
          if (!target) {
            const state = await host.control<{ preset?: string; label?: string }>('terminal.space.state').catch(() => ({ preset: 'code', label: 'Code' }))
            const picked = await choose(`Space (current: ${state.label ?? state.preset ?? 'Code'})`, [...choices, { id: 'inspect', label: 'Inspect — what the current space tells the model' }], item => item.label)
            if (!picked) break
            if (picked.id === 'inspect') {
              const inspected = await host.withStatus('Reading the space…', () => host.control<PresetInspection>('terminal.preset.inspect', {}))
              await showText(inspected.preset.label, formatInspection(inspected))
              break
            }
            target = picked.id
          }
          const space = spaceOf(target)
          if (!space) throw new Error('Use /space chat, /space code or /space bench.')
          const result = await host.withStatus(`Switching to ${target}…`, () =>
            host.control<{ preset: string; label?: string; switching: boolean; build?: string | null }>('terminal.space.switch', { space })
          )
          const label = result.label ?? space
          host.ui.setStatus('space', label)
          if (!result.switching) {
            notify(`Already in ${label}${result.build ? ` (build ${result.build})` : ''}.`)
            break
          }
          notify(`Switching to ${label}${result.build ? `, build ${result.build}` : ''}…`)
          host.shutdown()
          break
        }
        case 'quit': host.shutdown(); break
        case 'btw': await host.btw(argument); break
        case 'stop': {
          if (session.isIdle) throw new Error('Nothing is running.')
          await host.runtime().interrupt()
          break
        }
        case 'new': await host.withStatus('Starting a new conversation…', () => host.runtime().newSession()); break
        case 'session': {
          let path = argument
          let status: SessionStatusEntry | undefined
          if (!path) {
            const selected = await host.ui.custom<{ path: string; status?: SessionStatusEntry } | undefined>((tui, _theme, _keys, done) => {
              const page = new ResumeSessionsPage({
                theme: () => host.ui.theme,
                cwd: () => host.cwd(),
                branch: () => host.branch(),
                listSessions: signal => SessionManager.list(host.cwd(), host.sessionDirectory(), undefined, signal),
                statuses: async (nativeSessionIds, signal) => {
                  const reply = await host.control<{ sessions: SessionStatusEntry[] }>('terminal.sessions.status', { nativeSessionIds, sessionDir: host.sessionDirectory() })
                  return signal.aborted ? [] : reply.sessions
                },
                pause: async entry => { if (entry.sessionId) await host.control('terminal.sessions.pause', { sessionId: entry.sessionId }) },
                end: async entry => { if (entry.sessionId) await host.control('terminal.sessions.end', { sessionId: entry.sessionId }) },
                pins: async (nativeSessionIds, signal) => {
                  const reply = await host.control<{ pins: SessionPin[] }>('terminal.sessions.pins.list', { nativeSessionIds, sessionDir: host.sessionDirectory() })
                  return signal.aborted ? [] : reply.pins
                },
                setPin: async (sessionId, pinned, catalog) => {
                  await host.control('terminal.sessions.pins.set', { sessionId, pinned, catalog, sessionDir: host.sessionDirectory() })
                },
                select: (selectedPath, selectedStatus) => done({ path: selectedPath, ...(selectedStatus ? { status: selectedStatus } : {}) }),
                cancel: () => done(undefined),
                changed: host.changed
              })
              return new PageOverlay({ page, tui, theme: () => host.ui.theme, close: () => done(undefined), changed: host.changed })
            }, { overlay: true, overlayOptions: pageOverlayOptions('fullscreen') })
            if (!selected) break
            path = selected.path
            status = selected.status
          }
          // A conversation by its file, or by the session id its runs record (ADR-0083).
          const target = sessionFileFor(path, host.cwd(), host.sessionDirectory())
          const within = relative(host.sessionDirectory(), target)
          if (within === '..' || within.startsWith('../') || within.startsWith('..\\') || isAbsolute(within)) {
            throw new Error('Resume sessions from this account history folder.')
          }
          await host.withStatus('Opening the conversation…', () => host.runtime().switchSession(target))
          // The history already holds the interrupted turn; the next message carries on from it.
          if (status?.resumable && (status.status === 'paused' || status.status === 'interrupted')) {
            host.ui.notify(`Reopened a ${status.status} reply. Send a message such as "continue" to pick it up.`, 'info')
          }
          break
        }
        case 'fork': {
          const message = await choose('Fork before message', session.getUserMessagesForForking(), (item, index) => `${index + 1}. ${item.text.replace(/\s+/g, ' ').slice(0, 160)}`)
          if (message) {
            const result = await host.withStatus('Forking the conversation…', () => host.runtime().fork(message.entryId))
            if (!result.cancelled && result.selectedText) host.setEditorText(result.selectedText)
          }
          break
        }
        case 'clone': {
          const leaf = session.sessionManager.getLeafId()
          if (!leaf) throw new Error('Nothing to clone yet')
          const result = await host.withStatus('Cloning the conversation…', () => host.runtime().fork(leaf, { position: 'at' }))
          if (!result.cancelled) { host.setEditorText(''); notify('Cloned to new session') }
          break
        }
        case 'history': {
          const tree = session.sessionManager.getTree()
          if (!tree.length) throw new Error('No entries in this session')
          const selected = await host.ui.custom<string | undefined>((tui, _theme, keys, done) => new TreePicker({
            theme: () => host.ui.theme, tui, matches: (data, action) => keys.matches(data, action as never),
            tree, currentLeafId: session.sessionManager.getLeafId(), initialFilterMode: session.settingsManager.getTreeFilterMode(),
            select: done, cancel: () => done(undefined),
            copy: text => { void host.copyText(text).catch(error => host.ui.notify(String(error), 'error')) },
            editLabel: (_entryId, current) => host.ui.editor('Label (empty to remove)', current),
            labelChanged: (entryId, label) => { session.sessionManager.appendLabelChange(entryId, label) },
            changed: host.changed
          }), { overlay: true, overlayOptions: pageOverlayOptions() })
          if (selected && selected !== session.sessionManager.getLeafId()) {
            const summarize = await host.ui.confirm('Navigate session', 'Summarize the abandoned branch before navigating?')
            const result = await host.withStatus(summarize ? 'Summarizing the abandoned branch…' : 'Moving to that point…', () => host.runtime().navigateTree(selected, { summarize }))
            if (!result.cancelled && result.editorText) host.setEditorText(result.editorText)
          }
          break
        }
        case 'effort': {
          const levels = session.getAvailableThinkingLevels()
          const level = argument || await host.ui.select('Thinking effort', levels)
          if (!level) break
          if (!levels.includes(level as AgentSession['thinkingLevel'])) throw new Error(`Available thinking levels: ${levels.join(', ')}`)
          session.setThinkingLevel(level as AgentSession['thinkingLevel'], { persist: true })
          break
        }
        case 'thinking': {
          const settings = session.settingsManager
          const current = settings.getHideThinkingBlock()
          const mode = argument.toLowerCase()
          if (mode && mode !== 'show' && mode !== 'hide') throw new Error('Use /thinking, /thinking show, or /thinking hide.')
          const hidden = mode ? mode === 'hide' : !current
          if (hidden !== current) settings.setHideThinkingBlock(hidden)
          notify(`Thinking blocks ${hidden ? 'hidden' : 'shown'}.`)
          break
        }
        case 'model': {
          const provider = session.settingsManager.getDefaultProvider()
          const id = session.settingsManager.getDefaultModel()
          const selected = await host.ui.custom<{ model: NonNullable<AgentSession['model']>; persist: boolean } | undefined>((tui, _theme, _keys, done) =>
            new ModelPicker({
              theme: () => host.ui.theme, tui, runtime: session.modelRuntime, current: session.model, scoped: session.scopedModels,
              defaultModel: provider && id ? { provider, id } : undefined, initialSearch: argument || undefined,
              select: (model, persist) => done({ model, persist }), cancel: () => done(undefined), changed: host.changed
            }), { overlay: true, overlayOptions: pageOverlayOptions() })
          if (selected) await session.setModel(selected.model, { persist: selected.persist })
          break
        }
        case 'settings': await openPage('settings'); break
        case 'doctor': await openPage('doctor'); break
        case 'worktree': await openPage('worktree'); break
        case 'changes': await openPage('changes', { changes: changesArguments(argument) }); break
        case 'follow-up': await openPage('follow-up'); break
        case 'trajectory': await openPage('trajectory', { runId: argument }); break
        case 'todo': {
          const items = await host.todo()
          if (!items.length) notify('No todo list in this reply yet. The agent writes one with TodoWrite for multi-step work.')
          else host.showTodo(items)
          break
        }
        case 'subagents': await openPage('subagents'); break
        case 'monitors': await openPage('monitors'); break
        case 'files': await openPage('files'); break
        case 'agents': await openPage('agents'); break
        case 'permissions': await openPage('permissions'); break
        case 'accounts': await openPage('accounts'); break
        case 'harness': await openPage('harness'); break
        case 'skills': await openPage('skills'); break
        case 'mcp': await openPage('connections'); break
        case 'tools': await openPage('tools'); break
        case 'plugins': await openPage('plugins'); break
        case 'marketplace': await openPage('hub'); break
        case 'prompt': await openPage('prompt'); break
        case 'name': {
          const name = argument || await host.ui.input('Session name', session.sessionName)
          if (name !== undefined) session.setSessionName(name)
          break
        }
        case 'log': await openPage('log'); break
        case 'context': await openPage('context', { contextTab: argument === 'growth' ? 'growth' : argument === 'request' ? 'request' : 'details' }); break
        case 'remote-control': {
          const choice = argument.toLowerCase()
          if (choice === 'local' || choice.startsWith('local ')) {
            if (choice === 'local') {
              const grant = await host.control<{ id: string; token: string; url: string }>('terminal.sessionShare.grant')
              await host.copyText(JSON.stringify(grant))
              notify(`Session share credentials copied. Stop with /rc local stop ${grant.id}`)
            } else {
              const match = /^local\s+stop\s+([a-f0-9]{32})$/.exec(choice)
              if (!match) throw new Error('Use /rc local or /rc local stop <id>.')
              const result = await host.control<{ stopped: boolean }>('terminal.sessionShare.stop', { id: match[1] })
              notify(result.stopped ? 'Session share stopped.' : 'Session share not found.')
            }
            break
          }
          if (choice === 'off' || choice === 'stop') {
            await host.withStatus('Stopping remote control…', () => host.control('terminal.remoteControl.stop'))
            notify('Remote control stopped.')
            break
          }
          if (choice && !['tailscale', 'lan', 'wifi', 'wi-fi'].includes(choice)) throw new Error('Use /remote-control, /remote-control off, /remote-control tailscale or /remote-control lan.')
          await host.withStatus('Starting remote control…', () => host.control('terminal.remoteControl.start', { interface: choice === 'tailscale' ? 'tailscale' : choice ? 'lan' : 'auto' }))
          host.watchRemoteControl?.()
          await openPage('remote-control')
          break
        }
        case 'compact': await session.compact(argument || undefined); break
        case 'reload': await host.withStatus('Reloading plugins, skills and MCP servers…', () => host.runtime().reload()); notify('Trusted resources reloaded'); break
        case 'copy': {
          const response = session.getLastAssistantText()
          if (!response) throw new Error('No assistant response to copy yet')
          await host.copyText(response)
          notify('Copied last assistant response')
          break
        }
        case 'export': {
          const output = argument || await host.ui.input('Export path (.html or .jsonl)', 'session.html')
          if (!output) break
          const path = resolve(host.cwd(), output)
          notify(`Exported to ${path.endsWith('.jsonl') ? session.exportToJsonl(path) : await host.withStatus('Exporting the conversation…', () => session.exportToHtml(path, { themeName: host.ui.theme.name }))}`)
          break
        }
        case 'hotkeys': notify(host.hotkeys?.() ?? 'Keyboard bindings are managed by the terminal application.'); break
        case 'update': {
          const status = await host.withStatus('Checking for updates…', signal => host.control<UpdateStatus>('terminal.update.status', { fresh: true }, signal), { cancellable: true })
          host.updateFound?.(status)
          if (status.state !== 'available' || argument === 'check') { host.ui.notify(updateStatusText(status), status.state === 'unknown' ? 'warning' : 'info'); break }
          if (!await host.ui.confirm('Update available', `Install Xingular Harness ${status.latest} with npm? (You have ${status.current}.)\n\nRuns: npm install -g @xingular/harness@${status.latest}`)) { notify('Nothing was installed.'); break }
          host.refresh()
          const result = await host.withStatus(`Installing ${status.latest} with npm…`, signal => installUpdate(status, { signal }), { cancellable: true })
          if (result.ok) notify(`Installed ${result.version}. Quit and reopen xagent to use it.`)
          else if (result.output.startsWith('Cancelled')) notify('Update cancelled. Nothing was changed by this terminal; npm may have left a partial install, so run /update again.')
          else host.ui.notify(`npm could not install the update${result.output ? `: ${result.output.split('\n').slice(-3).join(' ')}` : ''}. Try by hand: npm install -g @xingular/harness@${status.latest}`, 'error')
          break
        }
      }
      host.refresh()
    } catch (error) { host.ui.notify(error instanceof Error ? error.message : String(error), 'error') }
    return true
  }
  return { execute, completions, skills, legacyAliases, openChanges: (changes: ChangesSelection) => openPage('changes', { changes }) }
}

/** The history file a `/session` argument names: a path, or the session id in a file's header. */
export function sessionFileFor(argument: string, cwd: string, sessionDirectory: string): string {
  const named = resolve(cwd, argument)
  if (existsSync(named) || /[\\/]|\.jsonl$/u.test(argument)) return named
  try {
    for (const name of readdirSync(sessionDirectory)) {
      if (!name.endsWith('.jsonl')) continue
      const file = join(sessionDirectory, name)
      const header = JSON.parse(readFileSync(file, 'utf8').split('\n', 1)[0]) as { type?: string; id?: string }
      if (header.type === 'session' && header.id === argument) return file
    }
  } catch {
    // An unreadable folder or header names nothing.
  }
  return named
}
