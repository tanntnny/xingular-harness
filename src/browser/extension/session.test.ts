import { describe, expect, it, vi } from 'vitest'

import type { ActiveRun } from '../../sessions/registry'
import type { ToolSpec } from '../../tools/types'
import type { WorldContext } from '../../world/world'
import { DEFAULT_BROWSER_CONFIG } from '../config'
import { NetworkPolicy } from '../network'
import { browserTools } from '../tools'
import type { BrowserExtensionBridge } from './bridge'
import { BraveBrowserSession } from './session'

function setup(options: { connected?: boolean; tabs?: Record<string, unknown>[]; networkConfig?: typeof DEFAULT_BROWSER_CONFIG; preview?: unknown } = {}) {
  let generation = 0
  const operations: Record<string, unknown>[] = []
  const bridge = {
    status: () => ({ state: options.connected === false ? 'waiting' : 'connected', paired: true, connected: options.connected !== false, paused: false, port: 38671, lastSeenAt: Date.now() }),
    request: vi.fn(async (operation: Record<string, unknown>) => {
      operations.push(operation)
      if (options.connected === false) throw new Error('Brave is not connected. Connect the extension in Browser settings; nothing was done.')
      switch (operation.op) {
        case 'tabs.list': return { ok: true, value: options.tabs ?? [{ tabId: 7, url: 'https://example.org/', title: 'Example', generation, active: true }] }
        case 'page.snapshot':
          generation += 1
          return { ok: true, value: { generation, nodes: [
            { nodeId: 'root', role: 'rootWebArea', name: '', childIds: ['ignored-wrapper'] },
            { nodeId: 'ignored-wrapper', parentId: 'root', role: 'none', name: '', childIds: ['button', 'password'], ignored: true },
            { nodeId: 'button', parentId: 'ignored-wrapper', role: 'button', name: 'Continue', backendDOMNodeId: 101, childIds: [] },
            { nodeId: 'password', parentId: 'ignored-wrapper', role: 'textbox', name: 'Password', backendDOMNodeId: 102, childIds: [] }
          ] } }
        case 'tabs.activate': return { ok: true, value: null }
        case 'page.text': return { ok: true, value: { title: 'Example', text: 'Visible page text' } }
        case 'page.element': return { ok: true, value: null }
        case 'page.containsText': return { ok: true, value: true }
        case 'page.preview':
          if (options.preview === undefined) return { ok: false, error: 'Unknown browser operation.' }
          return { ok: true, value: options.preview }
        default: throw new Error(`Unexpected browser operation: ${String(operation.op)}`)
      }
    })
  }
  const network = new NetworkPolicy(() => options.networkConfig ?? DEFAULT_BROWSER_CONFIG, async () => ['93.184.216.34'])
  const session = new BraveBrowserSession({ bridge: bridge as unknown as BrowserExtensionBridge, network, idleMs: 60_000, onIdle: () => undefined })
  const run = { runId: 'r1', sessionId: 's1', requestApproval: vi.fn(async () => 'approved') } as unknown as ActiveRun
  const context: WorldContext = { run, caller: {}, attended: true, subagent: false, sessionKey: 's1', cwd: '/tmp' }
  const tools = browserTools(context, () => session)
  const call = async (name: string, input: Record<string, unknown> = {}): Promise<string> => {
    const result = await tools.find((tool: ToolSpec) => tool.name === name)!.execute(input)
    return typeof result === 'string' ? result : result.text
  }
  const raw = (name: string, input: Record<string, unknown> = {}) => tools.find((tool: ToolSpec) => tool.name === name)!.execute(input)
  return { bridge, call, raw, operations, session, setGeneration: (value: number) => { generation = value } }
}

const ref = (snapshot: string, name: string): string => {
  const line = snapshot.split('\n').find(candidate => candidate.includes(name))
  const found = line && /\[ref=([a-z0-9]+)\]/.exec(line)?.[1]
  if (!found) throw new Error(`No ref for ${name} in ${snapshot}`)
  return found
}

describe('Brave browser session adapter', () => {
  it('uses shared snapshots and actions against the paired extension', async () => {
    const { call, operations, session } = setup()
    const snapshot = await call('browser_snapshot')
    const button = ref(snapshot, 'Continue')
    expect(snapshot).toContain('Tab b7: https://example.org/')
    expect(await call('browser_click', { ref: button })).toContain('Clicked')
    expect(operations.some(operation => operation.op === 'page.element' && operation.method === 'click' && operation.backendDOMNodeId === 101)).toBe(true)
    await session.close()
  })

  it('attaches the host\'s stored image of the page to an action that changed it, never the bytes', async () => {
    const preview = { id: '2f0b1c9e-6a3c-4d57-9b7e-0a1b2c3d4e5f', name: 'Page', mimeType: 'image/jpeg' }
    const { call, raw, operations, session } = setup({ preview })
    const button = ref(await call('browser_snapshot'), 'Continue')
    const result = await raw('browser_click', { ref: button })
    expect(typeof result === 'string' ? '' : result.attachments).toEqual([preview])
    expect(JSON.stringify(result)).not.toContain('base64')
    // A read changes nothing, so it asks for no image.
    const before = operations.filter(operation => operation.op === 'page.preview').length
    await call('browser_read')
    expect(operations.filter(operation => operation.op === 'page.preview').length).toBe(before)
    await session.close()
  })

  it('drops a preview the host describes wrongly, and stops asking a host that keeps none', async () => {
    const wrong = setup({ preview: { id: '', name: 'Page' } })
    const wrongButton = ref(await wrong.call('browser_snapshot'), 'Continue')
    const wrongResult = await wrong.raw('browser_click', { ref: wrongButton })
    expect(typeof wrongResult).toBe('string')
    await wrong.session.close()

    const none = setup()
    const button = ref(await none.call('browser_snapshot'), 'Continue')
    await none.call('browser_click', { ref: button })
    await none.call('browser_click', { ref: button }).catch(() => undefined)
    expect(none.operations.filter(operation => operation.op === 'page.preview').length).toBe(1)
    await none.session.close()
  })

  it('rejects refs after another snapshot generation and never fills sensitive fields', async () => {
    const { call, operations, setGeneration, session } = setup()
    const snapshot = await call('browser_snapshot')
    const button = ref(snapshot, 'Continue')
    setGeneration(2)
    expect(await call('browser_click', { ref: button })).toContain('changed since its last snapshot')
    const fresh = await call('browser_snapshot')
    const password = ref(fresh, 'Password')
    expect(await call('browser_type', { ref: password, text: 'not-a-secret' })).toContain('Ask the user to fill it themselves')
    expect(operations.some(operation => operation.op === 'page.element')).toBe(false)
    await session.close()
  })

  it('keeps the agent on its own tab when the person brings another one to the front', async () => {
    const tabs = [
      { tabId: 7, url: 'https://example.org/', title: 'Example', generation: 0, active: false },
      { tabId: 8, url: 'https://example.org/two', title: 'Second', generation: 0, active: true }
    ]
    const { call, operations, session } = setup({ tabs })
    await session.refresh()
    // The agent works in tab 7 while the person has tab 8 in front.
    await session.select('b7')
    // The person reads tab 8 again; the agent's next call that names no tab still acts on 7.
    tabs[0].active = true
    tabs[1].active = false
    await call('browser_read')
    expect(operations.filter(operation => operation.op === 'page.text').at(-1)?.tabId).toBe(7)
    await session.close()
  })

  it('refuses disconnected Brave without switching to an isolated browser', async () => {
    const { call, operations, session } = setup({ connected: false })
    expect(await call('browser_tabs')).toContain('Brave is not connected')
    expect(operations.every(operation => operation.op === 'tabs.list')).toBe(true)
    await session.close()
  })

  it('filters tabs rejected by the shared browser network policy', async () => {
    const unallowedSite = { tabId: 8, url: 'https://other.example/', title: 'Other', generation: 0, active: true }
    const { session } = setup({ tabs: [unallowedSite], networkConfig: { ...DEFAULT_BROWSER_CONFIG, allowedDomains: ['example.org'] } })
    await session.refresh()
    expect(session.list()).toEqual([])
    await session.close()
  })
})
