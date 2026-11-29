import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'

import { DEFAULT_BROWSER_CONFIG } from '../browser/config'
import { NetworkPolicy } from '../browser/network'
import { UNTRUSTED_NOTICE } from '../world/untrusted'
import { browseTool } from './browseTool'
import { findObscuraBinary, HeadlessEngine, type HeadlessElementInfo, type HeadlessTab } from './headless'

const engines: HeadlessEngine[] = []
afterEach(async () => {
  while (engines.length) await engines.pop()!.close()
})

describe('HeadlessEngine.renderPublicPage', () => {
  it('refuses private and loopback addresses before invoking Obscura', async () => {
    let invoked = false
    const engine = new HeadlessEngine({
      config: () => ({ ...DEFAULT_BROWSER_CONFIG, allowPrivate: true }),
      obscuraBin: '/fake/obscura',
      runObscuraFetch: async () => { invoked = true; return '<p>nope</p>' }
    })
    engines.push(engine)
    await expect(engine.renderPublicPage('http://127.0.0.1:3000/secret')).rejects.toThrow('not a public address')
    expect(invoked).toBe(false)
  })

  it('uses Obscura CLI without --allow-private-network for public pages', async () => {
    let seenArgs: string[] = []
    const engine = new HeadlessEngine({
      config: () => DEFAULT_BROWSER_CONFIG,
      publicNetwork: new NetworkPolicy(() => DEFAULT_BROWSER_CONFIG, async () => ['93.184.216.34']),
      obscuraBin: '/fake/obscura',
      runObscuraFetch: async (_bin, args) => {
        seenArgs = args
        return '<html><head><title>Public</title></head><body><h1>Rendered Article</h1><p>This is plenty of rendered body text from V8 execution.</p></body></html>'
      }
    })
    engines.push(engine)
    const rendered = await engine.renderPublicPage('https://example.com/spa')
    expect(rendered.engine).toBe('obscura')
    expect(rendered.title).toBe('Public')
    expect(rendered.markdown).toContain('# Rendered Article')
    expect(seenArgs).not.toContain('--allow-private-network')
    expect(seenArgs).toContain('fetch')
  })
})

describe('web_browse tool', () => {
  function fakeTab(): HeadlessTab & { clicked: string[]; typed: Array<{ ref: string; text: string }> } {
    let currentUrl = 'about:blank'
    let html = '<html><head><title>Init</title></head><body><p>Hello world</p></body></html>'
    const clicked: string[] = []
    const typed: Array<{ ref: string; text: string }> = []
    const elements: Record<string, HeadlessElementInfo> = {
      e1: { tag: 'button', type: 'button', name: 'go', id: 'go', autocomplete: '', ariaLabel: 'Go', placeholder: '' },
      e2: { tag: 'input', type: 'password', name: 'pass', id: 'pw', autocomplete: 'current-password', ariaLabel: 'Password', placeholder: '' },
      e3: { tag: 'input', type: 'text', name: 'query', id: 'q', autocomplete: '', ariaLabel: 'Search', placeholder: '' }
    }
    const tab: HeadlessTab & { clicked: string[]; typed: Array<{ ref: string; text: string }> } = {
      id: 'default',
      engine: 'obscura',
      generation: 0,
      refs: new Map(),
      refsGeneration: -1,
      refMode: 'dom',
      clicked,
      typed,
      url: () => currentUrl,
      title: async () => 'Demo',
      goto: async (u) => { currentUrl = u; tab.generation += 1; return { status: 200, url: u, title: 'Demo' } },
      content: async () => html,
      snapshot: async () => {
        tab.refs = new Map([
          ['e1', 'button "Go" [ref=e1]'],
          ['e2', 'textbox "Password" [ref=e2]'],
          ['e3', 'textbox "Search" [ref=e3]']
        ])
        tab.refsGeneration = tab.generation
        return { url: currentUrl, title: 'Demo', tree: '- button "Go" [ref=e1]\n- textbox "Password" [ref=e2]\n- textbox "Search" [ref=e3]', refs: tab.refs, refMode: 'dom' }
      },
      screenshot: async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      elementInfo: async (ref) => elements[ref]!,
      click: async (ref) => { clicked.push(ref); html = '<html><body><p>After click</p></body></html>' },
      type: async (ref, text) => { typed.push({ ref, text }) },
      press: async () => undefined,
      scroll: async () => undefined,
      wait: async () => undefined,
      evaluate: async (expr) => ({ ok: true, expr }),
      close: async () => undefined
    }
    return tab
  }

  it('opens and reads in one call, enforces ref freshness, and refuses password fields', async () => {
    const tab = fakeTab()
    const engine = new HeadlessEngine({ config: () => DEFAULT_BROWSER_CONFIG, obscuraBin: null })
    engines.push(engine)
    engine.tabFor = async () => tab
    const tool = browseTool(engine, 'sess-1')

    expect(tool.planModeSafe?.({ action: 'read' })).toBe(true)
    expect(tool.planModeSafe?.({ action: 'click' })).toBe(false)

    const read = await tool.execute({ action: 'read', url: 'https://example.com/' }) as string
    expect(read.startsWith(UNTRUSTED_NOTICE)).toBe(true)
    expect(read).toContain('Hello world')

    // Click before snapshot fails with stale/missing ref error.
    expect(await tool.execute({ action: 'click', ref: 'e1' })).toContain('changed since its last snapshot')

    const snap = await tool.execute({ action: 'snapshot' }) as string
    expect(snap).toContain('[ref=e1]')

    // Password fields are always refused in Tier 2.
    expect(await tool.execute({ action: 'type', ref: 'e2', text: 'hunter2' })).toContain('Refused: password')
    expect(tab.typed).toHaveLength(0)

    // Normal text field & click succeed.
    await tool.execute({ action: 'type', ref: 'e3', text: 'hello' })
    expect(tab.typed).toEqual([{ ref: 'e3', text: 'hello' }])
    await tool.execute({ action: 'click', ref: 'e1' })
    expect(tab.clicked).toEqual(['e1'])

    const shot = await tool.execute({ action: 'screenshot' }) as { text: string; image: { mimeType: string } }
    expect(shot.image.mimeType).toBe('image/jpeg')
  })
})

describe('vendored Obscura live integration', () => {
  const bin = findObscuraBinary()
  it.skipIf(!bin)('renders JS, snapshots, clicks, and screenshots a local page via Obscura CDP', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html><head><title>Obscura Live</title></head><body><h1>Tier 2</h1><button id="btn" onclick="document.getElementById(\'msg\').textContent=\'clicked-42\'">Run</button><div id="msg">ready</div><script>document.getElementById("msg").textContent="hydrated";</script></body></html>')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    const url = `http://127.0.0.1:${address.port}/`
    const engine = new HeadlessEngine({ config: () => ({ ...DEFAULT_BROWSER_CONFIG, allowPrivate: true }), obscuraBin: bin! })
    engines.push(engine)
    const tool = browseTool(engine, 'live-test')
    try {
      const read = await tool.execute({ action: 'read', url }) as string
      expect(read).toContain('(obscura)')
      expect(read).toContain('hydrated')

      const snap = await tool.execute({ action: 'snapshot' }) as string
      const match = /button "Run" \[ref=(e\d+)\]/.exec(snap)
      expect(match?.[1]).toBeTruthy()

      await tool.execute({ action: 'click', ref: match![1] })
      const after = await tool.execute({ action: 'read' }) as string
      expect(after).toContain('clicked-42')

      const shot = await tool.execute({ action: 'screenshot' }) as { text: string; image: { data: string; mimeType: string } }
      expect(shot.image.mimeType).toBe('image/jpeg')
      expect(shot.image.data.length).toBeGreaterThan(200)
    } finally {
      await engine.close()
      server.close()
    }
  }, 20_000)
})
