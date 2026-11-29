// What the Settings page lists and how a choice is applied. Values and actions belong to the Pi session.
import type { AgentSession, ExtensionUIContext } from '@earendil-works/pi-coding-agent'

import type { TerminalSettingItem } from './pages/settingsPage'

export interface SettingsModelHost {
  session(): AgentSession
  ui: ExtensionUIContext
  control<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>
  hotkeys?(): string
  refresh(): void
}

interface BrowserSettings {
  backend: 'isolated' | 'brave'
  allowPrivate: boolean
}

interface ExtensionSettings {
  state: 'stopped' | 'pairing' | 'waiting' | 'connected' | 'paused'
  paired: boolean
  connected: boolean
  paused: boolean
}

interface WorkSliceSettings {
  maxCompactions: number
}

interface PresenceSettings {
  browser: boolean
  desktop: boolean
  terminal: boolean
}

/** The agent-presence switches: where a person sees the agent work. */
const PRESENCE_ROWS: readonly { key: keyof PresenceSettings; label: string; description: string }[] = [
  { key: 'browser', label: 'Browser overlay', description: 'While the agent works in a page you can see, show a blue edge glow, its cursor gliding to each element, a highlight on the element and a ripple on clicks. Never in screenshots the agent takes.' },
  { key: 'desktop', label: 'Desktop cursor', description: 'While the agent operates a desktop app, draw its cursor, a ripple and an outline on the element in a click-through layer. Your own pointer never moves.' },
  { key: 'terminal', label: 'Terminal glow', description: 'Give running browser and desktop tools a blue glow here, with a line saying what the agent is doing.' }
]
const presenceId = (key: keyof PresenceSettings): string => `presence.${key}`

const COMPACTION_LIMIT_ID = 'workSlice.maxCompactions'
const BROWSER_BACKEND_ID = 'browser.backend'
const BROWSER_CONNECTION_ID = 'browser.connection'
const PRIVATE_ACCESS_ID = 'browser.allowPrivate'
const GROUP_ORDER = ['Theme', 'Agent effects', 'Display', 'Images', 'Thinking', 'Recovery', 'Editor', 'Queues', 'Commands', 'Terminal', 'Keyboard', 'Compaction', 'Connection', 'Network']

export function createSettingsModel(host: SettingsModelHost) {
  let browserSettings: BrowserSettings | null = null
  let extensionSettings: ExtensionSettings | null = null
  let workSliceSettings: WorkSliceSettings | null = null
  let presenceSettings: PresenceSettings | null = null
  let pairingCode: string | null = null

  const booleans = (session: AgentSession) => {
    const settings = session.settingsManager
    return [
      ['Auto compaction', () => session.autoCompactionEnabled, (value: boolean) => session.setAutoCompactionEnabled(value)],
      ['Auto retry', () => session.autoRetryEnabled, (value: boolean) => session.setAutoRetryEnabled(value)],
      ['Show images', () => settings.getShowImages(), (value: boolean) => settings.setShowImages(value)],
      ['Resize images', () => settings.getImageAutoResize(), (value: boolean) => settings.setImageAutoResize(value)],
      ['Block images', () => settings.getBlockImages(), (value: boolean) => settings.setBlockImages(value)],
      ['Skill commands', () => settings.getEnableSkillCommands(), (value: boolean) => settings.setEnableSkillCommands(value)],
      ['Hide thinking', () => settings.getHideThinkingBlock(), (value: boolean) => settings.setHideThinkingBlock(value)],
      ['Hardware cursor', () => settings.getShowHardwareCursor(), (value: boolean) => settings.setShowHardwareCursor(value)],
      ['Terminal progress', () => settings.getShowTerminalProgress(), (value: boolean) => settings.setShowTerminalProgress(value)]
    ] as const
  }
  const locations = [
    ['Context', 'Compaction'], ['Model', 'Recovery'], ['Appearance', 'Images'], ['Appearance', 'Images'],
    ['Context', 'Images'], ['Interaction', 'Commands'], ['Appearance', 'Display'], ['Interaction', 'Editor'],
    ['Interaction', 'Terminal'], ['Model', 'Thinking'], ['Interaction', 'Queues'], ['Interaction', 'Queues'],
    ['Appearance', 'Theme'], ['Interaction', 'Keyboard']
  ] as const
  const descriptions = [
    'Compact the context automatically when the session approaches its limit.', 'Retry eligible provider failures automatically.',
    'Display actual image content returned by tools.', 'Resize image attachments before provider requests.',
    'Block image attachments in provider requests.', 'Expose commands for the skills loaded in this session.',
    'Collapse assistant thinking blocks in the transcript.', 'Display the terminal hardware cursor for editing and input methods.',
    'Report active work through supported terminal progress controls.', 'Reasoning effort for the current model.',
    'Delivery mode for messages that steer an active run.', 'Delivery mode for messages queued after a run.',
    'Theme loaded from the trusted resource catalog.', 'View the current application keyboard bindings.'
  ]
  /** One line per setting, `Label: value`; its position is the setting's id. */
  const options = (session: AgentSession): string[] => [
    ...booleans(session).map(([label, get]) => `${label}: ${get() ? 'on' : 'off'}`),
    `Thinking: ${session.thinkingLevel}`, `Steering: ${session.steeringMode}`, `Follow-up: ${session.followUpMode}`,
    `Theme: ${host.ui.theme.name}`, 'Keyboard controls'
  ]

  function items(): TerminalSettingItem[] {
    const result: TerminalSettingItem[] = options(host.session()).map((option, index) => {
      const split = option.indexOf(':')
      return { id: String(index), tab: locations[index]![0], group: locations[index]![1], label: split < 0 ? option : option.slice(0, split), value: split < 0 ? '' : option.slice(split + 1).trim(), description: descriptions[index] }
    })
    if (workSliceSettings) {
      result.push({
        id: COMPACTION_LIMIT_ID,
        tab: 'Context',
        group: 'Compaction',
        label: 'Compactions per reply',
        value: workSliceSettings.maxCompactions === 0 ? 'Unlimited' : String(workSliceSettings.maxCompactions),
        description: 'Next tool call ends reply at this count. Failures count. 0 removes only this guard. Separate from Auto compaction.'
      })
    }
    if (browserSettings) {
      result.push({
        id: BROWSER_BACKEND_ID,
        tab: 'Browser',
        group: 'Connection',
        label: 'Browser backend',
        value: browserSettings.backend === 'brave' ? 'Brave profile' : 'Isolated browser',
        description: 'Choose the browser the agent controls. Brave uses your existing signed-in profile and only sites you allow in the extension; Incognito is excluded. The extension does not request history or cookie permissions or export cookies. A disconnect never switches to the other backend.'
      })
      result.push({
        id: BROWSER_CONNECTION_ID,
        tab: 'Browser',
        group: 'Connection',
        label: 'Brave extension',
        value: extensionSettings?.state ?? 'Checking',
        description: pairingCode
          ? `Enter pairing code ${pairingCode} in the extension popup. It expires in five minutes.`
          : extensionSettings?.state === 'connected'
            ? 'Connected to Brave. Use the in-page badge to pause or stop control.'
            : extensionSettings?.paired
              ? 'The extension is paired and waiting. Open its toolbar popup to reconnect, or select this row to reset pairing.'
              : 'Select this row to start the loopback bridge and get a one-time pairing code.'
      })
      result.push({
        id: PRIVATE_ACCESS_ID,
        tab: 'Browser',
        group: 'Network',
        label: 'Private address access',
        value: browserSettings.allowPrivate ? 'On' : 'Off',
        description: 'This device-wide setting lets agent browsing reach localhost and private networks.'
      })
    }
    if (presenceSettings) {
      for (const row of PRESENCE_ROWS) {
        result.push({ id: presenceId(row.key), tab: 'Appearance', group: 'Agent effects', label: row.label, value: presenceSettings[row.key] ? 'On' : 'Off', description: row.description })
      }
    }
    return result.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group))
  }

  async function load(): Promise<void> {
    const [config, extension, workSlice, presence] = await Promise.all([
      host.control<BrowserSettings>('terminal.browser.config'),
      host.control<ExtensionSettings>('terminal.browser.extension.status'),
      host.control<WorkSliceSettings>('terminal.workSlice.settings.get'),
      // An older harness has no presence settings: the page shows the rest.
      host.control<{ config?: PresenceSettings }>('terminal.presence').catch(() => null)
    ])
    if (!config || typeof config.allowPrivate !== 'boolean' || !['isolated', 'brave'].includes(config.backend)) throw new Error('The Harness returned invalid browser settings.')
    if (!extension || typeof extension.connected !== 'boolean' || typeof extension.paired !== 'boolean' || !['stopped', 'pairing', 'waiting', 'connected', 'paused'].includes(extension.state)) throw new Error('The Harness returned invalid Brave extension status.')
    if (!workSlice || !Number.isSafeInteger(workSlice.maxCompactions) || workSlice.maxCompactions < 0) throw new Error('The Harness returned invalid compaction guard settings.')
    browserSettings = { backend: config.backend, allowPrivate: config.allowPrivate }
    extensionSettings = extension
    workSliceSettings = { maxCompactions: workSlice.maxCompactions }
    presenceSettings = validPresence(presence?.config)
    if (extension.paired) pairingCode = null
  }

  async function apply(id: string): Promise<void> {
    if (id === COMPACTION_LIMIT_ID) {
      if (!workSliceSettings) return
      const value = await host.ui.input('Compactions per reply', String(workSliceSettings.maxCompactions))
      if (value === undefined) return
      const maxCompactions = Number(value.trim())
      if (!/^\d+$/u.test(value.trim()) || !Number.isSafeInteger(maxCompactions) || maxCompactions < 0) throw new Error('Enter a non-negative whole number; 0 means no compaction limit.')
      const saved = await host.control<WorkSliceSettings>('terminal.workSlice.settings.update', { maxCompactions })
      if (!saved || !Number.isSafeInteger(saved.maxCompactions) || saved.maxCompactions < 0) throw new Error('The Harness returned invalid compaction guard settings.')
      workSliceSettings = { maxCompactions: saved.maxCompactions }
      host.refresh()
      return
    }

    const presenceRow = PRESENCE_ROWS.find(row => presenceId(row.key) === id)
    if (presenceRow) {
      if (!presenceSettings) return
      const saved = validPresence(await host.control<PresenceSettings>('terminal.presence.configure', { [presenceRow.key]: !presenceSettings[presenceRow.key] }))
      if (!saved) throw new Error('The Harness returned invalid agent effect settings.')
      presenceSettings = saved
      host.refresh()
      return
    }

    if (id === BROWSER_BACKEND_ID) {
      if (!browserSettings) return
      const selected = await host.ui.select('Browser backend', ['Isolated browser', 'Brave profile'])
      const backend = selected === 'Brave profile' ? 'brave' : selected === 'Isolated browser' ? 'isolated' : null
      if (!backend || backend === browserSettings.backend) return
      if (backend === 'brave' && !await host.ui.confirm(
        'Use your Brave profile?',
        'The agent can see and control normal tabs on sites you explicitly allow in the extension. Your signed-in pages may contain private information. The extension requires Brave’s debugger permission but does not request history or cookie permissions or export cookies. Incognito is never available, and a disconnect will not switch browsers automatically.'
      )) return
      const saved = await host.control<BrowserSettings>('terminal.browser.configure', { backend })
      if (!saved || saved.backend !== backend) throw new Error('The Harness did not save the browser backend.')
      browserSettings = { ...browserSettings, backend: saved.backend }
      extensionSettings = await host.control<ExtensionSettings>('terminal.browser.extension.status')
      host.refresh()
      return
    }

    if (id === BROWSER_CONNECTION_ID) {
      if (!extensionSettings) return
      let start = false
      if (extensionSettings.paired) {
        const action = await host.ui.select('Brave extension', ['Keep waiting', 'Stop and pair again'])
        if (action === 'Stop and pair again') {
          await host.control('terminal.browser.extension.stop')
          extensionSettings = await host.control<ExtensionSettings>('terminal.browser.extension.status')
          start = true
        } else if (action === 'Keep waiting') {
          const result = await host.control<{ status: ExtensionSettings; pairingCode?: string }>('terminal.browser.extension.start')
          extensionSettings = result.status
          pairingCode = result.pairingCode ?? null
        }
      } else start = true
      if (start) {
        const result = await host.control<{ status: ExtensionSettings; pairingCode?: string }>('terminal.browser.extension.start')
        extensionSettings = result.status
        pairingCode = result.pairingCode ?? null
        if (pairingCode) host.ui.notify(`Pair the Brave extension with code ${pairingCode}.`, 'info')
      }
      host.refresh()
      return
    }

    if (id === PRIVATE_ACCESS_ID) {
      if (!browserSettings) return
      const allowPrivate = !browserSettings.allowPrivate
      if (allowPrivate && !await host.ui.confirm(
        'Allow private network addresses?',
        'This device-wide setting lets pages opened by agent browsing reach localhost and private networks.'
      )) return
      const saved = await host.control<BrowserSettings>('terminal.browser.configure', { allowPrivate })
      if (!saved || typeof saved.allowPrivate !== 'boolean') throw new Error('The Harness returned invalid browser settings.')
      browserSettings = { ...browserSettings, allowPrivate: saved.allowPrivate }
      host.refresh()
      return
    }

    const session = host.session()
    const index = Number(id)
    const switches = booleans(session)
    const selected = options(session)[index]
    if (selected === undefined) return
    if (index < switches.length) {
      const [, get, set] = switches[index]!
      set(!get())
    } else if (selected.startsWith('Thinking:')) {
      const level = await host.ui.select('Thinking effort', session.getAvailableThinkingLevels())
      if (level) session.setThinkingLevel(level as AgentSession['thinkingLevel'], { persist: true })
    } else if (selected.startsWith('Steering:') || selected.startsWith('Follow-up:')) {
      const mode = await host.ui.select('Queue delivery', ['all', 'one-at-a-time'])
      if (mode === 'all' || mode === 'one-at-a-time') {
        if (selected.startsWith('Steering:')) session.setSteeringMode(mode)
        else session.setFollowUpMode(mode)
      }
    } else if (selected.startsWith('Theme:')) {
      const theme = await host.ui.select('Theme', host.ui.getAllThemes().map(item => item.name))
      if (theme) {
        const result = host.ui.setTheme(theme)
        if (!result.success) throw new Error(result.error)
        session.settingsManager.setTheme(theme)
      }
    } else host.ui.notify(host.hotkeys?.() ?? 'Use /help for commands. Keyboard bindings are managed by the terminal application.', 'info')
    host.refresh()
  }

  return { items, apply, load }
}

function validPresence(value: unknown): PresenceSettings | null {
  const record = value as Partial<PresenceSettings> | null | undefined
  return record && typeof record.browser === 'boolean' && typeof record.desktop === 'boolean' && typeof record.terminal === 'boolean'
    ? { browser: record.browser, desktop: record.desktop, terminal: record.terminal }
    : null
}
