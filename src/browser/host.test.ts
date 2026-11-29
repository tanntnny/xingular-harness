import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ActiveRun } from '../sessions/registry'
import type { WorldContext } from '../world/world'
import { DEFAULT_BROWSER_CONFIG, writeBrowserConfig } from './config'
import { createBrowserEngine, type BrowserEngine } from './index'
import { NetworkPolicy } from './network'
import type { PresenceSink } from '../presence/presence'
import { PRESENCE_SCRIPT, PRESENCE_VERSION } from '../presence/overlayScript'

const folders: string[] = []
const engines: BrowserEngine[] = []
afterEach(async () => {
  await Promise.all(engines.splice(0).map(engine => engine.close()))
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function setup(options: { host?: boolean; presence?: PresenceSink } = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'xh-host-browser-'))
  folders.push(stateDir)
  const operations: Record<string, unknown>[] = []
  let generation = 0
  const driver = {
    request: vi.fn(async (operation: Record<string, unknown>) => {
      operations.push(operation)
      switch (operation.op) {
        case 'tabs.list': return { ok: true, value: [{ tabId: 3, url: 'https://example.org/', title: 'Example', generation, active: true }] }
        case 'page.snapshot':
          generation += 1
          return { ok: true, value: { generation, nodes: [
            { nodeId: 'root', role: 'rootWebArea', name: '', childIds: ['go'] },
            { nodeId: 'go', parentId: 'root', role: 'button', name: 'Continue', backendDOMNodeId: 11, childIds: [] }
          ] } }
        case 'page.element': return { ok: true, value: null }
        case 'page.navigate': return { ok: true, value: null }
        default: throw new Error(`Unexpected operation ${String(operation.op)}`)
      }
    })
  }
  const hosted = vi.fn(() => driver)
  const network = new NetworkPolicy(() => DEFAULT_BROWSER_CONFIG, async () => ['93.184.216.34'])
  const engine = createBrowserEngine({ stateDir, network, ...(options.host === false ? {} : { host: hosted }), ...(options.presence ? { presence: options.presence } : {}) })
  engines.push(engine)
  const run = { runId: 'r1', sessionId: 's1', requestApproval: vi.fn(async () => 'approved') } as unknown as ActiveRun
  const context = (surface = 'chat'): WorldContext => ({ run, caller: { surface } as WorldContext['caller'], attended: true, subagent: false, sessionKey: 's1', cwd: '/tmp' })
  const call = async (name: string, input: Record<string, unknown> = {}, surface?: string): Promise<string> => {
    const tool = engine.tools(context(surface)).find(candidate => candidate.name === name)!
    const result = await tool.execute(input)
    return typeof result === 'string' ? result : result.text
  }
  return { call, driver, hosted, operations, stateDir, setGeneration: (value: number) => { generation = value } }
}

describe('the host application browser', () => {
  it('is the default browser of a run while nothing was chosen, and answers through the shared tools', async () => {
    const { call, operations, hosted } = setup()
    const snapshot = await call('browser_snapshot')
    expect(hosted).toHaveBeenCalled()
    expect(snapshot).toContain('Tab w3: https://example.org/')
    const ref = /\[ref=([a-z0-9]+)\]/.exec(snapshot.split('\n').find(line => line.includes('Continue')) ?? '')?.[1]
    expect(await call('browser_click', { ref })).toContain('Clicked')
    expect(operations.some(operation => operation.op === 'page.element' && operation.method === 'click' && operation.backendDOMNodeId === 11)).toBe(true)
  })

  it('tells the model whose browser this is, and opens the address through the host', async () => {
    const { call, operations } = setup()
    const opened = await call('browser_navigate', { url: 'https://example.org/next' })
    expect(opened).toContain("person's own built-in browser")
    expect(operations.some(operation => operation.op === 'page.navigate' && operation.url === 'https://example.org/next')).toBe(true)
  })

  it('keeps every snapshot rule: a ref is refused once the page moved on', async () => {
    const { call, driver, setGeneration } = setup()
    const first = await call('browser_snapshot')
    const ref = /\[ref=([a-z0-9]+)\]/.exec(first.split('\n').find(line => line.includes('Continue')) ?? '')?.[1]
    setGeneration(9)
    expect(await call('browser_click', { ref })).toMatch(/changed since its last snapshot|no ref/i)
    expect(driver.request.mock.calls.some(([operation]) => operation.method === 'click')).toBe(false)
  })

  it('yields to a browser a person chose, and the host is then never asked', async () => {
    const { call, hosted, stateDir } = setup()
    writeBrowserConfig(stateDir, { backend: 'isolated' })
    expect(await call('browser_tabs', { op: 'list' })).toContain('No tabs are open yet')
    expect(hosted).not.toHaveBeenCalled()
  })

  it('refuses every call, and switches to nothing, when the host browser is chosen but not connected', async () => {
    const { call, stateDir } = setup({ host: false })
    writeBrowserConfig(stateDir, { backend: 'host' })
    const refused = await call('browser_tabs', { op: 'list' })
    expect(refused).toContain('unsupported by host')
    expect(refused).toContain('Nothing was done')
  })

  it('is not used for a diagnostic probe', async () => {
    const { call, hosted } = setup()
    await call('browser_tabs', { op: 'list' }, 'doctor')
    expect(hosted).not.toHaveBeenCalled()
  })

  it('falls back to the isolated browser only for a host without one, before anything was chosen', async () => {
    const { call } = setup({ host: false })
    expect(await call('browser_tabs', { op: 'list' })).toContain('No tabs are open yet')
  })
})

describe('presence in the host application browser', () => {
  it('hands the host the overlay once, and again when the person switches it off', async () => {
    let on = true
    const presence: PresenceSink = { enabled: () => on, begin: () => () => undefined }
    const { call, operations } = setup({ presence })
    await call('browser_snapshot')
    await call('browser_click', { ref: 'e1' })
    const installs = () => operations.filter(operation => operation.op === 'presence.install')
    expect(installs()).toEqual([{ op: 'presence.install', version: PRESENCE_VERSION, enabled: true, script: PRESENCE_SCRIPT }])
    expect(operations[0]?.op).toBe('presence.install')
    on = false
    await call('browser_snapshot')
    expect(installs().map(operation => operation.enabled)).toEqual([true, false])
  })
})
