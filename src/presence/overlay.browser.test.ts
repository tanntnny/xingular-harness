// The overlay in a real page, through the isolated browser's tools. Skipped when Chrome is missing.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { Bus, type Notice } from '../core/bus'
import type { ActiveRun } from '../sessions/registry'
import type { ToolSpec } from '../tools/types'
import { DEFAULT_BROWSER_CONFIG } from '../browser/config'
import { browserPart } from '../browser/index'
import { NetworkPolicy } from '../browser/network'
import type { Launcher } from '../browser/session'
import { Presence } from './presence'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let server: Server
let base = ''
let available = true

beforeAll(async () => {
  server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<!doctype html><html><body><title>Shop</title><h1>Shop</h1><input aria-label="Search"><button onclick="this.textContent=\'Done\'">Go</button></body></html>')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  try {
    const { chromium } = await import('playwright-core')
    await (await chromium.launch({ channel: 'chrome', headless: true })).close()
  } catch {
    available = false
  }
})

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve))
})

// The person asked for a visible window; the test still runs Chrome headless.
const headless: Launcher = async ({ downloads }) => {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ channel: 'chrome', headless: true, downloadsPath: downloads })
  return { context: await browser.newContext({ viewport: { width: 1280, height: 800 } }), browser, attached: false }
}

function setup(headed: boolean) {
  const stateDir = mkdtempSync(join(tmpdir(), 'presence-browser-'))
  writeFileSync(join(stateDir, 'browser.json'), JSON.stringify({ backend: 'isolated', headed }))
  const bus = new Bus()
  const notices: Notice[] = []
  bus.on((notice) => notices.push(notice))
  const presence = new Presence({ stateDir, bus })
  const part = browserPart({ stateDir, launch: headless, presence, network: new NetworkPolicy(() => ({ ...DEFAULT_BROWSER_CONFIG, allowPrivate: true })) })
  const run = { runId: 'r1', sessionId: 's1', requestApproval: async () => 'approved' } as unknown as ActiveRun
  const tools = part.tools({ run, caller: {}, attended: true, subagent: false, sessionKey: 's1', cwd: stateDir, presence })
  const call = async (name: string, input: Record<string, unknown> = {}): Promise<string> => {
    const result = await tools.find((tool: ToolSpec) => tool.name === name)!.execute(input)
    return typeof result === 'string' ? result : result.text
  }
  const page = (): Page => (part.sessions.get('isolated:s1') as unknown as { tabs: Map<string, { page: Page }> }).tabs.get('t1')!.page
  return { part, call, page, notices, presence }
}

const refOf = (snapshot: string, role: string): string => new RegExp(`${role}[^\\n]*\\[ref=(e\\d+)\\]`).exec(snapshot)![1]

describe('presence overlay in the isolated browser', () => {
  it('draws the cursor and highlight on a visible window, out of the snapshot, the text and screenshots', async () => {
    if (!available) return
    const { part, call, page, notices } = setup(true)
    try {
      await call('browser_navigate', { url: base })
      const snapshot = await call('browser_snapshot')
      await call('browser_click', { ref: refOf(snapshot, 'button') })

      const overlay = await page().evaluate(`(() => {
        const host = document.querySelector('[data-agent-presence]')
        return { present: !!host, hidden: host && host.getAttribute('aria-hidden'), shown: !!host && host.style.visibility !== 'hidden', parent: host && host.parentElement && host.parentElement.tagName, button: document.querySelector('button').textContent }
      })()`)
      expect(overlay).toEqual({ present: true, hidden: 'true', shown: true, parent: 'HTML', button: 'Done' })

      const after = await call('browser_snapshot')
      expect(after).not.toContain('Agent is browsing')
      expect(after).not.toContain('Clicking')
      expect(await call('browser_read')).not.toContain('Agent is browsing')
      await call('browser_screenshot')
      expect(await page().evaluate(`document.querySelector('[data-agent-presence]').style.visibility`)).not.toBe('hidden')

      const cues = notices.filter((notice) => notice.type === 'presence.cue')
      expect(cues.map((cue) => `${cue.kind}:${cue.phase}`)).toEqual(['navigate:start', 'navigate:end', 'click:start', 'click:end'])
      expect(cues[2]).toMatchObject({ surface: 'browser', label: 'button “Go”', where: base.replace('http://', ''), sessionId: 's1', runId: 'r1' })
      expect(cues[3]).toMatchObject({ ok: true })
    } finally {
      await part.close()
    }
  })

  it('draws nothing in a headless browser or when the person turned it off, and still says what happens', async () => {
    if (!available) return
    for (const turnOff of [false, true]) {
      const { part, call, page, notices, presence } = setup(turnOff)
      if (turnOff) presence.configure({ browser: false })
      try {
        await call('browser_navigate', { url: base })
        const snapshot = await call('browser_snapshot')
        await call('browser_type', { ref: refOf(snapshot, 'textbox'), text: 'shoes' })
        expect(await page().evaluate(`!!document.querySelector('[data-agent-presence]')`)).toBe(false)
        expect(notices.filter((notice) => notice.type === 'presence.cue').map((cue) => cue.kind)).toEqual(['navigate', 'navigate', 'type', 'type'])
      } finally {
        await part.close()
      }
    }
  })
})
