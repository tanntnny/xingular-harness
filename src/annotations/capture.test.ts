import { createServer, type Server } from 'node:http'
import { mkdtempSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { NotesBridge } from './bridge'
import { AnnotationCapture } from './capture'

// A real headless browser stands in for the person's browser. Skipped where none can start.
let server: Server
let url = ''
let chromiumAttempt: { channel?: string } | null = null
beforeAll(async () => {
  server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html')
    const bridge = new URL(_request.url ?? '/', 'http://x').searchParams.get('bridge')
    response.end(`<title>Notes test</title><p>Hello capture world.</p><button id="go">Save</button>${bridge ? `<script src="${bridge}"></script>` : ''}`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/page`
  const { chromium } = await import('playwright-core')
  for (const attempt of [{ channel: 'chrome' }, {}]) {
    try {
      const probe = await chromium.launch({ headless: true, ...attempt })
      await probe.close()
      chromiumAttempt = attempt
      break
    } catch {
      chromiumAttempt = null
    }
  }
}, 60_000)
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

const stub = (windows: () => Array<{ id: string; url: string; title: string; lastSeen: number }>): NotesBridge => ({ list: windows, start: async () => ({ port: 1, token: 't', scriptUrl: 'http://127.0.0.1:1/x.js', snippet: '' }), current: () => null, close: async () => undefined }) as unknown as NotesBridge

describe('waiting for a page', () => {
  it('lists connected pages, most recently seen first, and returns at once when one is there', async () => {
    const capture = new AnnotationCapture({ stateDir: tmpdir(), bridge: stub(() => [{ id: 'w1', url: 'http://a/', title: 'A', lastSeen: 1 }, { id: 'w2', url: 'http://b/', title: '', lastSeen: 2 }]) })
    expect(capture.pages().map(page => page.id)).toEqual(['bridge:w2', 'bridge:w1'])
    expect(capture.pages()[0]).toMatchObject({ kind: 'bridge', windowId: 'w2', title: 'http://b/' })
    expect((await capture.waitForPages(5000)).length).toBe(2)
  })

  it('waits for a page that connects later', async () => {
    let windows: Array<{ id: string; url: string; title: string; lastSeen: number }> = []
    const capture = new AnnotationCapture({ stateDir: tmpdir(), waitPollMs: 5, bridge: stub(() => windows) })
    setTimeout(() => { windows = [{ id: 'w1', url: 'http://a/', title: 'A', lastSeen: 1 }] }, 40)
    expect((await capture.waitForPages(2000)).map(page => page.windowId)).toEqual(['w1'])
  })

  it('returns nothing on a timeout and stops early when asked', async () => {
    const capture = new AnnotationCapture({ stateDir: tmpdir(), waitPollMs: 5, bridge: stub(() => []) })
    const started = Date.now()
    expect(await capture.waitForPages(60)).toEqual([])
    expect(Date.now() - started).toBeLessThan(1000)
    expect(await capture.waitForPages(60_000, () => true)).toEqual([])
  })

  it('refuses any target but the bridge', async () => {
    const capture = new AnnotationCapture({ stateDir: tmpdir(), bridge: stub(() => []) })
    await expect(capture.attach('s1', { kind: 'cdp' } as never)).rejects.toThrow('page bridge')
  })
})

describe('the page bridge', () => {
  it('captures in a page that loaded its script, as untrusted data', async (context) => {
    if (!chromiumAttempt) context.skip()
    const stateDir = mkdtempSync(join(tmpdir(), 'harness-capture-'))
    const bridge = new NotesBridge({ stateDir })
    const capture = new AnnotationCapture({ stateDir, bridge })
    const { chromium } = await import('playwright-core')
    const app = await chromium.launch({ headless: true, ...chromiumAttempt! })
    try {
      const attached = await capture.attach('s1', { kind: 'bridge', name: 'My app' })
      expect(attached.bridge.snippet).toContain(attached.bridge.scriptUrl)
      // Without the token the script is refused.
      expect((await fetch(attached.bridge.scriptUrl.replace(/token=\w+/, 'token=bad'))).status).toBe(403)
      const appPage = await app.newPage()
      await appPage.goto(`${url}?bridge=${encodeURIComponent(attached.bridge.scriptUrl)}`)
      expect((await capture.waitForPages(10_000)).length).toBe(1)
      await capture.inspect('s1')
      await appPage.click('#go')
      await appPage.keyboard.type('Via the bridge')
      await appPage.keyboard.press('Control+Enter')
      expect(await capture.next('s1')).toMatchObject({ app: { kind: 'bridge', name: 'My app' }, result: { body: 'Via the bridge' } })
      // The same port and token come back after a restart, so the page's script tag stays valid.
      await capture.close()
      const restarted = new NotesBridge({ stateDir })
      expect(await restarted.start()).toMatchObject({ port: attached.bridge.port, token: attached.bridge.token })
      await restarted.close()
    } finally {
      await app.close()
    }
  }, 60_000)
})
