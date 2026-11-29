import type { TerminalPage } from './page'
import { Waiting } from './busy'
import type { TerminalCommandHost } from './commands'
import { DoctorPage } from './pages/doctorPage'
import { AccountsPage } from './pages/accountsPage'
import { BrowserPage } from './pages/browserPage'
import { PluginsPage } from './pages/pluginsPage'
import { LogPage, formatRunEventLog } from './pages/logPage'
import { PermissionsPage } from './pages/permissionsPage'
import { SettingsPage } from './pages/settingsPage'
import { TrajectoryPage } from './pages/trajectoryPage'
import { WorktreesPage } from './pages/worktreesPage'
import { SubagentsPage } from './pages/subagentsPage'
import { MonitorsPage } from './pages/monitorsPage'
import { FilesPage } from './pages/filesPage'
import { AgentsPage } from './pages/agentsPage'
import { UsagePage } from './pages/usagePage'
import { ContextPage, type ContextTab } from './pages/contextPage'
import { RemoteControlPage } from './pages/remoteControlPage'
import { FollowUpQueuePage } from './pages/followUpQueuePage'
import { createSettingsModel } from './settingsModel'
import { VariantPage } from './pages/variantPage'
import { CasesPage } from './pages/casesPage'
import { ArtifactsPage } from './pages/artifactsPage'
import { ChangesPage, type ChangesPageScope } from './pages/changesPage'

type ChangesPageOptionsCall = import('./pages/changesPage').ChangesPageOptions['call']

export type CommandPageId = 'doctor' | 'accounts' | 'permissions' | 'plugins' | 'hub' | 'components' | 'settings' | 'trajectory' | 'log' | 'harness' | 'prompt' | 'skills' | 'connections' | 'tools' | 'variant' | 'worktree' | 'subagents' | 'monitors' | 'files' | 'agents' | 'usage' | 'context' | 'remote-control' | 'follow-up' | 'cases' | 'artifacts' | 'changes'

/**
 * Construct one independent full-screen page for a slash command. Every Harness call a page makes shows
 * as a wait in its header once it takes a moment, with what it is doing (INV-TUI-9).
 */
export function createCommandPage(host: TerminalCommandHost, id: CommandPageId, options: Parameters<typeof buildCommandPage>[3] = {}): TerminalPage {
  const waiting = new Waiting(host.changed)
  const page = buildCommandPage(host, waiting.wrap(host.control), id, options, waiting)
  if (!page.working) page.working = () => waiting.label
  return page
}

/** Construct one independent full-screen page for a slash command. */
function buildCommandPage(host: TerminalCommandHost, call: TerminalCommandHost['control'], id: CommandPageId, options: { runId?: string; url?: string; usageTab?: 'analysis' | 'limit' | 'accounts'; usagePeriod?: 'today' | '7d' | '30d' | 'all'; contextTab?: ContextTab; pluginTab?: 'discovery' | 'installed' | 'marketplaces' | 'trust' | 'proposals'; caseQuery?: string; changes?: { scope: ChangesPageScope; paths: string[] }; close?(): void; navigate?(id: CommandPageId, runId?: string): void; showText?(title: string, text: string): Promise<void>; variant?: { manageVersions(): Promise<void>; compareVersions(from: string, to: string): Promise<void>; refine(argument: string): Promise<void>; showText(title: string, text: string): Promise<void> } }, waiting: Waiting): TerminalPage {
  const theme = () => host.ui.theme
  const notify = (message: string, type?: string) => host.ui.notify(message, type === 'error' || type === 'warning' ? type : 'info')
  switch (id) {
    case 'follow-up':
      return new FollowUpQueuePage({ editor: host.followUpQueue(), theme, changed: host.changed, close: options.close ?? (() => {}) })
    case 'remote-control':
      return new RemoteControlPage({ theme, call, changed: host.changed, copy: host.copyText, notify })
    case 'context':
      return new ContextPage({
        theme, call, changed: host.changed,
        initialTab: options.contextTab ?? 'details', initialRunId: options.runId,
        runs: host.trajectory.list, readDetails: runId => call('terminal.trajectory.details', { runId }) as Promise<import('./pages/contextPage').RunDetails>,
        openTrajectory: runId => options.navigate?.('trajectory', runId),
        openVariant: () => options.navigate?.('harness'),
        compact: () => waiting.run('Compacting the conversation…', async () => { await host.session().compact?.() }),
        confirm: (title, message) => host.ui.confirm(title, message)
      })
    case 'usage':
      return new UsagePage({ theme, call, changed: host.changed, initialTab: options.usageTab === 'limit' ? 'limits' : options.usageTab === 'accounts' ? 'accounts' : 'analysis', ...(options.usagePeriod ? { initialPeriod: options.usagePeriod } : {}) })
    case 'doctor':
      return new DoctorPage({ theme, call, confirm: host.ui.confirm.bind(host.ui), select: host.ui.select.bind(host.ui), changed: host.changed,
        selection: () => {
          const model = host.runtime().snapshot().model
          return { model: model ? `${model.provider}/${model.id}` : null, tools: host.session().getActiveToolNames() }
        }
      })
    case 'accounts':
      return new AccountsPage({
        theme, call, ui: host.ui,
        session: () => host.runtime().snapshot().account,
        relaunch: host.shutdown, changed: host.changed
      })
    case 'permissions':
      return new PermissionsPage({
        theme, permissions: () => host.runtime().permissions(),
        setFullPermission: enabled => host.runtime().setFullPermission(enabled),
        setGlobalTool: (tool, allowed) => host.runtime().setGlobalTool(tool, allowed),
        activeTools: () => host.session().getActiveToolNames(),
        confirm: (title, message) => host.ui.confirm(title, message), notify, changed: host.changed
      })
    case 'variant':
      return new VariantPage({
        theme, call, changed: host.changed,
        ui: { select: host.ui.select.bind(host.ui), confirm: host.ui.confirm.bind(host.ui), notify },
        manageVersions: options.variant?.manageVersions ?? (async () => {}),
        compareVersions: options.variant?.compareVersions ?? (async () => {}),
        refine: options.variant?.refine ?? (async () => {}),
        showText: options.variant?.showText ?? (async () => {})
      })
    case 'plugins':
    case 'hub':
      return new PluginsPage({
        theme, call, changed: host.changed,
        initialTab: options.pluginTab ?? (id === 'hub' ? 'marketplaces' : undefined),
        navigate: page => options.navigate?.(page),
        ui: { select: host.ui.select.bind(host.ui), confirm: host.ui.confirm.bind(host.ui), notify, input: host.ui.input.bind(host.ui) }
      })
    case 'harness':
    case 'prompt':
    case 'skills':
    case 'connections':
    case 'tools':
    case 'components':
      return new BrowserPage({
        theme, call, changed: host.changed,
        section: id === 'harness' ? 'overview' : id === 'components' ? 'prompt' : id,
        source: 'installed',
        ui: {
          select: host.ui.select.bind(host.ui), confirm: host.ui.confirm.bind(host.ui), notify: host.ui.notify.bind(host.ui), input: host.ui.input.bind(host.ui),
          secretInput: (title, placeholder) => {
            const ui = host.ui as typeof host.ui & { secretInput?: typeof host.ui.input }
            if (!ui.secretInput) throw new Error('Masked credential entry is unavailable in this host.')
            return ui.secretInput(title, placeholder)
          }
        },
        runtime: () => ({ skills: host.session().resourceLoader.getSkills().skills,
          tools: host.session().getAllTools(), activeTools: host.session().getActiveToolNames(), skillCommands: host.session().settingsManager.getEnableSkillCommands() }),
        permissions: () => host.runtime().permissions(), setGlobalTool: (tool, allowed) => host.runtime().setGlobalTool(tool, allowed),
        ...(host.editFile ? { edit: host.editFile.bind(host) } : {}),
        useSkill: name => {
          const draft = host.ui.getEditorText()
          host.setEditorText(`$${name}${draft ? ' ' + draft : ' '}`)
          options.close?.()
        }
      })
    case 'changes':
      return new ChangesPage({
        theme, call: call as ChangesPageOptionsCall, changed: host.changed,
        ui: { notify, input: host.ui.input.bind(host.ui) },
        send: text => host.run(text),
        ...(options.close ? { close: options.close } : {}),
        ...(options.changes ? { scope: options.changes.scope, paths: options.changes.paths } : {})
      })
    case 'worktree':
      return new WorktreesPage({
        theme, call, changed: host.changed, relaunch: host.shutdown,
        ui: { select: host.ui.select.bind(host.ui), confirm: host.ui.confirm.bind(host.ui), notify: host.ui.notify.bind(host.ui), input: host.ui.input.bind(host.ui) }
      })
    case 'files':
      return new FilesPage({
        theme, call, changed: host.changed,
        showText: options.showText ?? (async () => {}),
        ...(host.editFile ? { edit: host.editFile.bind(host) } : {}),
        notify
      })
    case 'cases':
      return new CasesPage({
        theme, call, changed: host.changed,
        showText: options.showText ?? (async () => {}),
        confirm: (title, message) => host.ui.confirm(title, message),
        notify,
        ...(options.caseQuery ? { initialQuery: options.caseQuery } : {})
      })
    case 'artifacts':
      return new ArtifactsPage({
        theme, call, changed: host.changed,
        showText: options.showText ?? (async () => {}),
        ui: { select: host.ui.select.bind(host.ui), confirm: host.ui.confirm.bind(host.ui), notify: host.ui.notify.bind(host.ui), input: host.ui.input.bind(host.ui) },
        ...(host.editFile ? { edit: host.editFile.bind(host) } : {}),
        cwd: () => host.cwd(),
        ...(options.caseQuery ? { initialQuery: options.caseQuery } : {})
      })
    case 'settings':
      return new SettingsPage({ theme, ...createSettingsModel(host), notify, changed: host.changed })
    case 'trajectory':
      return new TrajectoryPage({
        theme, runs: host.trajectory.list, read: host.trajectory.read, copy: host.copyText,
        initialRunId: options.runId || undefined, openContext: runId => options.navigate?.('context', runId), notify, changed: host.changed
      })
    case 'subagents':
      return new SubagentsPage({ theme, snapshot: host.subagents, changed: host.changed })
    case 'monitors':
      return new MonitorsPage({
        theme,
        snapshot: () => host.monitors?.() ?? [],
        ...(host.stopMonitor ? { stop: (monitorId: string) => host.stopMonitor!(monitorId) } : {}),
        changed: host.changed
      })
    case 'agents':
      return new AgentsPage({
        theme, call, changed: host.changed, ...(host.editFile ? { edit: host.editFile.bind(host) } : {}),
        ui: { select: host.ui.select.bind(host.ui), confirm: host.ui.confirm.bind(host.ui), notify: host.ui.notify.bind(host.ui), input: host.ui.input.bind(host.ui) }
      })
    case 'log':
      return new LogPage({
        theme, changed: host.changed,
        load: async () => {
          const [diagnostics, runs] = await Promise.all([host.logs.read(), host.trajectory.list()])
          const snapshots = await Promise.all(runs.map(run => host.trajectory.read(run.id)))
          return [
            { title: 'Diagnostics', text: diagnostics || 'No Harness diagnostics have been captured by this host.' },
            { title: 'Run Events', text: formatRunEventLog(snapshots) }
          ]
        }
      })
  }
}
