import type { CaseSaveResult } from '../../cases/contracts'
import { BUILTIN_PLUGIN_REGISTRY } from '../../plugins/builtin'
import type { Plugin } from '../../plugins/types'
import type { CommandPageId } from './commandPages'
import type { TerminalCommandHost } from './commands'
import { manageDesktop } from './desktopCommand'
import { manageGoogle } from './googleCommand'

type PageOptions = { runId?: string; url?: string; usageTab?: 'analysis' | 'limit' | 'accounts'; usagePeriod?: 'today' | '7d' | '30d' | 'all'; caseQuery?: string }
type OpenPage = (id: CommandPageId, options?: PageOptions) => Promise<void>
type Handler = (argument: string) => Promise<void>
type VariantCommands = { variant(argument: string): Promise<void>; refine(argument: string): Promise<void> }

/** The message `/annotate:` sends: the person's own words, and the skill that carries the workflow. */
export function annotatePrompt(argument: string): string {
  const request = argument.trim()
  return [
    'Start live annotation of my running app, here in this conversation.',
    '',
    'Load the `annotate-live` skill with skill_load and follow it in order.',
    'Inject the toolbar script into this project, tell me which address to open, and connect to the page that loads it. Ask me only if several entry files or several connected pages make the choice ambiguous.',
    `What I typed after /annotate: ${request ? request : '(nothing: annotate this project\'s dev page)'}`
  ].join('\n')
}

/** Switches the optional Annotate live capability on everywhere when it is off, and says so. */
async function switchAnnotateOn(host: TerminalCommandHost): Promise<void> {
  const plugins = await host.control<Plugin[]>('plugins.list')
  const plugin = plugins.find(candidate => candidate.id === 'annotations')
  if (!plugin) throw new Error('Annotate live is not available in this Harness.')
  if (plugin.contributions.find(item => item.kind === 'command' && item.name === 'open')?.state !== 'off') return
  await host.control('plugins.attach', { id: 'annotations', everywhere: true })
  host.ui.notify('Switched on Annotate live everywhere. Turn it off in /plugins.', 'info')
}

/** Terminal adapters for commands declared by Harness-owned feature plugins. */
export function createBuiltinPluginCommandHandlers(host: TerminalCommandHost, openPage: OpenPage, variantCommands: VariantCommands = { variant: async () => {}, refine: async () => {} }): Map<string, Handler> {
  const handlers = new Map<string, Handler>([
    ['annotations:open', async argument => {
      // Typing the command is the person's own choice to switch Annotate live on; it is then an ordinary message.
      await switchAnnotateOn(host)
      await host.run(annotatePrompt(argument))
    }],
    ['desktop:manage', async () => manageDesktop(host)],
    ['google-workspace:manage', async () => manageGoogle(host)],
    ['usage:analysis', async argument => {
      const period = argument.trim().toLowerCase()
      if (period && !['today', '7d', '30d', 'all'].includes(period)) {
        host.ui.notify('Use /usage:analysis today, 7d, 30d or all.', 'error')
        return
      }
      await openPage('usage', { usageTab: 'analysis', ...(period ? { usagePeriod: period as 'today' | '7d' | '30d' | 'all' } : {}) })
    }],
    ['usage:limit', async () => openPage('usage', { usageTab: 'limit' })],
    ['usage:accounts', async () => openPage('usage', { usageTab: 'accounts' })],
    ['variant-management:manage', async () => openPage('variant')],
    ['variant-management:refine', async argument => variantCommands.refine(argument)],
    ['session-meta:save', async argument => {
      const snapshot = host.runtime().snapshot()
      const typed = argument.trim()
      const note = typed || (await host.ui.input('Save this conversation as a case', ''))?.trim() || ''
      if (!note) {
        host.ui.notify('A case needs a note: what went wrong or what to remember. Use /session-meta:save <note>.', 'info')
        return
      }
      const saved = await host.withStatus('Saving the case…', () => host.control<CaseSaveResult>('terminal.cases.save', {
        sessionId: snapshot.sessionId,
        ...(snapshot.nativeSessionId ? { nativeSessionId: snapshot.nativeSessionId } : {}),
        note
      }))
      const count = saved.case.runs.length
      host.ui.notify(`Saved case ${saved.case.id} with ${count} settled run${count === 1 ? '' : 's'}.${saved.runningExcluded ? ' The reply in progress is not included.' : ''} /session-meta: reads it.`, 'info')
    }],
    ['artifacts:open', async argument => openPage('artifacts', { caseQuery: argument.trim() || undefined })],
    ['artifacts:share', async argument => {
      host.ui.notify('Choose an artifact and press enter, then Share on network.', 'info')
      await openPage('artifacts', { caseQuery: argument.trim() || undefined })
    }],
    ['artifacts:new', async argument => {
      const [type = '', ...rest] = argument.trim().split(/\s+/)
      const title = rest.join(' ').trim()
      if (!type || !title) {
        host.ui.notify('Use /artifacts:new <doc|slides|sheet|design|data|whiteboard|web> <title>.', 'info')
        return
      }
      const record = await host.control<{ id: string; title: string }>('terminal.artifacts.create', { type, title })
      host.ui.notify(`Created "${record.title}" (${record.id}). /artifacts: opens the list.`, 'info')
    }],
    ['session-meta:list', async argument => openPage('cases', { caseQuery: argument.trim() || undefined })],
    ['session-meta:remove', async argument => {
      const typed = argument.trim()
      const id = typed || (await host.ui.input('Case id to remove', ''))?.trim() || ''
      if (!id) return
      if (!await host.ui.confirm('Remove this case?', 'The case note and its frozen transcript move to trash. The run records stay.')) return
      await host.control('terminal.cases.remove', { id })
      host.ui.notify(`Removed ${id}. Its runs are unchanged.`, 'info')
    }],
    ['session-meta:sweep', async argument => {
      const focus = argument.trim()
      await host.run([
        'Sweep the saved session cases and propose fixes.',
        '',
        'Load the `case-sweep` skill with skill_load and follow it in order.',
        `Focus: ${focus || 'all saved cases'}.`,
        'Use cases_list and cases_read for the evidence; write the report under outputs/diagnoses and one proposal per pattern. Do not edit product code.'
      ].join('\n'))
    }]
  ])
  const commands = BUILTIN_PLUGIN_REGISTRY.commands()
  for (const command of commands) {
    if (!handlers.has(`${command.pluginId}:${command.name}`)) throw new Error(`No terminal handler for built-in plugin command ${command.pluginId}:${command.name}.`)
  }
  return handlers
}
