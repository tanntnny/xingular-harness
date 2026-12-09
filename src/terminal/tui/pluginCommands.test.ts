import { expect, test, vi } from 'vitest'

import type { TerminalCommandHost } from './commands'
import { createBuiltinPluginCommandHandlers } from './pluginCommands'

test('every built-in plugin command has a terminal handler, including usage', () => {
  const opened: string[] = []
  const host = {
    ui: {
      notify: () => {},
      theme: {}
    }
  } as unknown as TerminalCommandHost
  const handlers = createBuiltinPluginCommandHandlers(host, async (id, options) => {
    opened.push(`${id}:${options?.usageTab ?? ''}`)
  })
  expect([...handlers.keys()].sort()).toEqual(['annotations:open', 'artifacts:new', 'artifacts:open', 'artifacts:share', 'desktop:manage', 'google-workspace:manage', 'session-meta:list', 'session-meta:remove', 'session-meta:save', 'session-meta:sweep', 'usage:accounts', 'usage:analysis', 'usage:limit', 'variant-management:manage', 'variant-management:refine'])
})

test('the usage commands open the page on the matching tab', async () => {
  const opened: string[] = []
  const host = { ui: { notify: () => {}, theme: {} } } as unknown as TerminalCommandHost
  const handlers = createBuiltinPluginCommandHandlers(host, async (id, options) => {
    opened.push(`${id}:${options?.usageTab ?? ''}`)
  })
  await handlers.get('usage:analysis')!('')
  await handlers.get('usage:limit')!('')
  await handlers.get('usage:accounts')!('')
  expect(opened).toEqual(['usage:analysis', 'usage:limit', 'usage:accounts'])
})

const annotatePlugin = (state: 'on' | 'off') => ({ id: 'annotations', contributions: [{ kind: 'command', name: 'open', state }] })

test('/annotate: is an ordinary message that loads the skill and keeps what the person typed', async () => {
  const run = vi.fn(async () => {})
  const control = vi.fn(async (method: string) => (method === 'plugins.list' ? [annotatePlugin('on')] : {}))
  const host = { ui: { notify: vi.fn(), theme: {} }, run, control } as unknown as TerminalCommandHost
  const handlers = createBuiltinPluginCommandHandlers(host, async () => { throw new Error('no page opens') })
  await handlers.get('annotations:open')!('  the checkout page on localhost:5173  ')
  expect(run).toHaveBeenCalledTimes(1)
  const text = (run.mock.calls[0] as unknown as [string])[0]
  expect(text).toContain('`annotate-live` skill')
  expect(text).toContain('the checkout page on localhost:5173')
  // Already on: nothing is switched.
  expect(control).not.toHaveBeenCalledWith('plugins.attach', expect.anything())
})

test('/annotate: switches the optional capability on everywhere when it is off, says so, then runs the message', async () => {
  const order: string[] = []
  const notify = vi.fn()
  const run = vi.fn(async () => { order.push('run') })
  const control = vi.fn(async (method: string, params?: unknown) => {
    order.push(method)
    if (method === 'plugins.list') return [annotatePlugin('off')]
    expect(params).toEqual({ id: 'annotations', everywhere: true })
    return {}
  })
  const host = { ui: { notify, theme: {} }, run, control } as unknown as TerminalCommandHost
  await createBuiltinPluginCommandHandlers(host, async () => {}).get('annotations:open')!('')
  expect(order).toEqual(['plugins.list', 'plugins.attach', 'run'])
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('Switched on Annotate live'), 'info')
  expect((run.mock.calls[0] as unknown as [string])[0]).toContain('Inject the toolbar script into this project')
  expect((run.mock.calls[0] as unknown as [string])[0]).toContain('Ask me only if several entry files or several connected pages')
})

test('/annotate: does not start a message when the capability cannot be switched on', async () => {
  const run = vi.fn(async () => {})
  const control = vi.fn(async (method: string) => { if (method === 'plugins.list') return [annotatePlugin('off')]; throw new Error('Annotate live is switched by the application that provides it.') })
  const host = { ui: { notify: vi.fn(), theme: {} }, run, control } as unknown as TerminalCommandHost
  await expect(createBuiltinPluginCommandHandlers(host, async () => {}).get('annotations:open')!('')).rejects.toThrow(/provides it/)
  expect(run).not.toHaveBeenCalled()
})

test('saves the current conversation as a case with its native history id', async () => {
  const calls: Array<[string, unknown]> = []
  const notify = vi.fn()
  const host = {
    ui: { notify, theme: {}, input: vi.fn(async () => 'a note from the prompt') },
    runtime: () => ({ snapshot: () => ({ sessionId: 's1', nativeSessionId: 'n1' }) }),
    withStatus: async (_label: string, work: (signal: AbortSignal) => Promise<unknown>) => work(new AbortController().signal),
    control: vi.fn(async (method: string, params?: unknown) => {
      calls.push([method, params])
      return { case: { id: 'case-1', runs: [{}, {}, {}] }, runningExcluded: true }
    })
  } as unknown as TerminalCommandHost
  const handlers = createBuiltinPluginCommandHandlers(host, async () => {})
  await handlers.get('session-meta:save')!('  The agent ignored the plan.  ')
  expect(calls).toEqual([['terminal.cases.save', { sessionId: 's1', nativeSessionId: 'n1', note: 'The agent ignored the plan.' }]])
  expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('case-1'), 'info')
  expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('reply in progress'), 'info')
})

test('opens the cases page with a filter, and starts the case sweep in the conversation', async () => {
  const opened: Array<[string, unknown]> = []
  const run = vi.fn(async () => {})
  const host = { ui: { notify: vi.fn(), theme: {} }, run } as unknown as TerminalCommandHost
  const handlers = createBuiltinPluginCommandHandlers(host, async (id, options) => { opened.push([id, options]) })
  await handlers.get('session-meta:list')!(' plan mode ')
  expect(opened).toEqual([['cases', { caseQuery: 'plan mode' }]])
  await handlers.get('session-meta:sweep')!('plan mode')
  expect(run).toHaveBeenCalledWith(expect.stringContaining('case-sweep'))
  expect(run).toHaveBeenCalledWith(expect.stringContaining('Focus: plan mode'))
})

test('removes a case only after confirmation', async () => {
  const calls: Array<[string, unknown]> = []
  const notify = vi.fn()
  const confirm = vi.fn(async () => true)
  const host = {
    ui: { notify, theme: {}, confirm, input: vi.fn(async () => '') },
    control: vi.fn(async (method: string, params?: unknown) => { calls.push([method, params]); return { id: 'case-1' } })
  } as unknown as TerminalCommandHost
  const handlers = createBuiltinPluginCommandHandlers(host, async () => {})
  await handlers.get('session-meta:remove')!('case-1')
  expect(confirm).toHaveBeenCalled()
  expect(calls).toEqual([['terminal.cases.remove', { id: 'case-1' }]])
  expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('Removed case-1'), 'info')
})
