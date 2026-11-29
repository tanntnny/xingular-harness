import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Browser } from 'playwright-core'

import type { RemoteAddress } from '../../remote/addresses'
import { LocalArtifactStore } from '../store'
import { artifactMethods } from '../serverMethods'
import { artifactShareMethods } from './methods'
import { GUESS_LIMIT } from './server'
import { ArtifactSharing, type ArtifactSharingOptions } from './service'

const person = { kind: 'person' as const }
const LAN: RemoteAddress = { kind: 'lan', address: '192.168.1.20', family: 'IPv4', interface: 'en0' }
const TAILNET: RemoteAddress = { kind: 'tailscale', address: '100.101.102.103', family: 'IPv4', interface: 'utun4' }

const PAGE = '<!doctype html><html><head><link rel="stylesheet" href="style.css"><script type="module" src="app.js"></script></head><body><h1 id="t">Hello</h1><img id="i" src="assets/dot.png"><script>document.body.dataset.inline = "ran"</script></body></html>'
const DOT = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

interface Reply { status: number; headers: Record<string, string | string[] | undefined>; body: string }

/** A raw request, so a test can send any Host, Origin, method or unfolded path. */
function call(url: string, options: { method?: string; host?: string; origin?: string } = {}): Promise<Reply> {
  const target = new URL(url)
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: target.hostname, port: target.port, path: url.replace(/^http:\/\/[^/]+/, ''), method: options.method ?? 'GET', headers: { host: options.host ?? target.host, ...(options.origin ? { origin: options.origin } : {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
}

describe('artifact sharing', () => {
  let root: string
  let stateDir: string
  let store: LocalArtifactStore
  let sharing: ArtifactSharing
  let addresses: RemoteAddress[]
  const opened: ArtifactSharing[] = []

  const open = (options: ArtifactSharingOptions = {}): ArtifactSharing => {
    const made = new ArtifactSharing({ stateDir, store: () => store, options: { addresses: () => addresses, bindHost: '127.0.0.1', port: 0, ...options } })
    opened.push(made)
    return made
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'harness-share-'))
    stateDir = join(root, 'state')
    addresses = [LAN]
    store = new LocalArtifactStore(() => root, (id) => { void sharing?.artifactChanged(id) })
    sharing = open()
  })
  afterEach(async () => {
    await Promise.all(opened.splice(0).map((made) => made.close()))
    rmSync(root, { recursive: true, force: true })
  })

  const web = () => store.create({ type: 'web', title: 'Demo', files: [
    { path: 'index.html', text: PAGE },
    { path: 'style.css', text: 'h1 { color: rgb(1, 2, 3) }' },
    { path: 'app.js', text: 'document.body.dataset.module = "ran"; fetch("/x").then(() => { document.body.dataset.fetch = "allowed" }, () => { document.body.dataset.fetch = "refused" })' },
    { path: 'assets/dot.png', data: DOT },
    { path: 'second.html', text: '<p>two</p>' },
    { path: 'icon.svg', text: '<svg xmlns="http://www.w3.org/2000/svg"/>' }
  ], author: person })

  it('share-01: makes a link on the network address and mirrors it on the record', async () => {
    const artifact = await web()
    const methods = artifactShareMethods(() => sharing)
    const share = await methods['artifacts.share.create']!({ id: artifact.id }) as Awaited<ReturnType<ArtifactSharing['create']>>
    expect(share).toMatchObject({ artifactId: artifact.id, interface: 'lan', address: '192.168.1.20', scope: 'network' })
    expect(share.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/s\/[A-Za-z0-9_-]{43}\/$/)
    const record = await store.get(artifact.id)
    expect(record.sharedWith).toEqual([`link:${share.shareId}`])
    expect(record.revision).toBe(artifact.revision)
    expect(record.updatedAt).toBe(artifact.updatedAt)
    const listed = await sharing.list(artifact.id)
    expect(listed).toEqual([share])
    const token = share.url!.split('/')[4]!
    expect(JSON.stringify(listed).split(token).length - 1).toBe(1)
    expect(statSync(join(stateDir, 'artifact-shares.json')).mode & 0o777).toBe(0o600)
  })

  it('names the real address in a link when no test host is set', async () => {
    const free = open({ bindHost: undefined, addresses: () => [{ kind: 'lan', address: '127.0.0.1', family: 'IPv4', interface: 'lo0' }] })
    const artifact = await web()
    const share = await free.create(artifact.id)
    expect(share.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/s\//)
    expect((await call(share.url!)).status).toBe(200)
  })

  it('share-02: serves the page, its files and the file list, each sandboxed', async () => {
    const artifact = await web()
    const { url } = await sharing.create(artifact.id)
    const main = await call(url!)
    expect(main.status).toBe(200)
    expect(main.body).toBe(PAGE)
    for (const path of ['', 'style.css', 'second.html', 'icon.svg', '_files']) {
      const reply = await call(url + path)
      const policy = String(reply.headers['content-security-policy'])
      expect(policy).toContain('sandbox')
      expect(policy).toContain("frame-ancestors 'none'")
      expect(reply.headers['referrer-policy']).toBe('no-referrer')
    }
    expect(String(main.headers['content-security-policy'])).toMatch(/^sandbox allow-scripts/)
    expect(String(main.headers['content-security-policy'])).toContain("connect-src 'none'")
    const module = await call(`${url}app.js`, { origin: 'null' })
    expect(module.status).toBe(200)
    expect(module.headers['content-type']).toContain('text/javascript')
    const image = await call(`${url}assets/dot.png`, { origin: 'null' })
    expect(image.headers['content-type']).toBe('image/png')
    const list = await call(`${url}_files`)
    const read = await store.read(artifact.id)
    for (const file of read.files) expect(list.body).toContain(`>${file.path}<`)
    expect(list.body).not.toContain('<script')
    const download = await call(`${url}style.css?download=1`)
    expect(download.headers['content-disposition']).toContain('attachment')
  })

  it('share-02: shows a read-only page for a type whose main file is not HTML', async () => {
    const doc = await store.create({ type: 'doc', title: 'Notes', files: [{ path: 'doc.md', text: '# Notes\n\nHello <b>there</b>.\n' }], author: person })
    const { url } = await sharing.create(doc.id)
    const page = await call(url!)
    expect(page.status).toBe(200)
    expect(page.headers['content-type']).toContain('text/html')
    expect(page.body).toContain('<h1>Notes</h1>')
    expect(page.body).toContain('doc.md')
    expect(page.body).not.toContain('<b>there</b>')
  })

  it('share-02: a real browser runs the page and its files, and refuses fetch', async (context) => {
    let browser: Browser | null = null
    const { chromium } = await import('playwright-core')
    for (const attempt of [{ channel: 'chrome' }, {}]) {
      try {
        browser = await chromium.launch({ headless: true, ...attempt })
        break
      } catch {
        browser = null
      }
    }
    if (!browser) return context.skip()
    try {
      const artifact = await web()
      const { url } = await sharing.create(artifact.id)
      const page = await browser.newPage()
      await page.goto(url!)
      await page.waitForFunction('document.body.dataset.fetch !== undefined', null, { timeout: 10_000 })
      const seen = await page.evaluate(`({
        inline: document.body.dataset.inline,
        module: document.body.dataset.module,
        fetch: document.body.dataset.fetch,
        color: getComputedStyle(document.getElementById('t')).color,
        image: document.getElementById('i').naturalWidth,
        origin: self.origin
      })`)
      expect(seen).toEqual({ inline: 'ran', module: 'ran', fetch: 'refused', color: 'rgb(1, 2, 3)', image: 1, origin: 'null' })
    } finally {
      await browser.close()
    }
  }, 60_000)

  it('share-03: the same link serves the head revision after an update', async () => {
    const artifact = await web()
    const { url } = await sharing.create(artifact.id)
    await artifactMethods(() => store)['artifacts.update']!({ id: artifact.id, files: [{ path: 'index.html', text: '<p>Changed</p>' }] })
    expect((await call(url!)).body).toBe('<p>Changed</p>')
  })

  it('share-04: stopping kills the link and the last stop closes the port', async () => {
    const artifact = await web()
    const first = await sharing.create(artifact.id)
    const second = await sharing.create(artifact.id)
    await sharing.stop(first.shareId)
    expect((await call(first.url!)).status).toBe(404)
    expect((await call(second.url!)).status).toBe(200)
    expect((await store.get(artifact.id)).sharedWith).toEqual([`link:${second.shareId}`])
    await sharing.stop(second.shareId)
    expect((await store.get(artifact.id)).sharedWith).toEqual([])
    await expect(call(second.url!)).rejects.toThrow()
    await expect(sharing.stop(second.shareId)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('share-05: removing the artifact deletes its shares', async () => {
    const artifact = await web()
    const { url } = await sharing.create(artifact.id)
    await store.remove(artifact.id)
    expect(await sharing.list(artifact.id)).toEqual([])
    await expect(call(url!)).rejects.toThrow()
  })

  it('share-06: no suitable address makes no share and says why', async () => {
    const artifact = await web()
    addresses = []
    await expect(sharing.create(artifact.id)).rejects.toMatchObject({ code: 'remote_unavailable' })
    addresses = [LAN]
    const error = await sharing.create(artifact.id, 'tailscale').then(() => null, (caught: Error) => caught)
    expect(error).toMatchObject({ code: 'remote_unavailable' })
    expect(error!.message).toContain('Tailscale')
    expect(error!.message).not.toContain('remote-control')
    expect(await sharing.list()).toEqual([])
    expect((await store.get(artifact.id)).sharedWith).toEqual([])
  })

  it('share-07: refuses wrong hosts, paths, methods and guessed tokens without reading', async () => {
    const artifact = await web()
    const { url } = await sharing.create(artifact.id)
    const read = vi.spyOn(store, 'read')
    const base = new URL(url!)
    const origin = `${base.protocol}//${base.host}`
    expect((await call(url!, { host: 'evil.example:80' })).status).toBe(421)
    for (const path of ['%2e%2e/secret', './index.html', 'a//b', '.hidden']) expect([path, (await call(url + path)).status]).toEqual([path, 400])
    expect((await call(url!, { method: 'POST' })).status).toBe(405)
    expect((await call(url!, { origin: 'http://evil.example' })).status).toBe(403)
    const wrong = `${origin}/s/${'A'.repeat(43)}/`
    expect((await call(wrong)).status).toBe(404)
    expect(read).not.toHaveBeenCalled()
    for (let index = 1; index < GUESS_LIMIT; index += 1) await call(wrong)
    expect((await call(wrong)).status).toBe(429)
    expect((await call(url!)).status).toBe(429)
  })

  it('redirects a link without its trailing slash', async () => {
    const artifact = await web()
    const { url } = await sharing.create(artifact.id)
    const reply = await call(url!.slice(0, -1))
    expect(reply.status).toBe(308)
    expect(reply.headers.location).toBe(new URL(url!).pathname)
  })

  it('lists the networks a link can be made on', async () => {
    const methods = artifactShareMethods(() => sharing)
    addresses = [TAILNET, LAN, { ...LAN, address: '10.0.0.2' }]
    expect(await methods['artifacts.share.networks']!({})).toEqual({ networks: ['tailscale', 'lan'] })
    addresses = []
    expect(await methods['artifacts.share.networks']!({})).toEqual({ networks: [] })
  })

  it('serves a link only on the network it was made for', async () => {
    addresses = [TAILNET, LAN]
    const artifact = await web()
    const lan = await sharing.create(artifact.id, 'lan')
    const tail = await sharing.create(artifact.id, 'tailscale')
    expect(tail.interface).toBe('tailscale')
    const lanPort = new URL(lan.url!).port
    const crossed = `http://127.0.0.1:${lanPort}${new URL(tail.url!).pathname}`
    expect(lanPort).not.toBe(new URL(tail.url!).port)
    expect((await call(crossed)).status).toBe(404)
  })
})

describe('share-08: links survive a restart', () => {
  let root: string
  let store: LocalArtifactStore
  const made: ArtifactSharing[] = []
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'harness-share-restart-'))
    store = new LocalArtifactStore(() => root)
  })
  afterEach(async () => {
    await Promise.all(made.splice(0).map((sharing) => sharing.close()))
    rmSync(root, { recursive: true, force: true })
  })
  const open = (address: string) => {
    const sharing = new ArtifactSharing({ stateDir: join(root, 'state'), store: () => store, options: { addresses: () => [{ kind: 'lan', address, family: 'IPv4', interface: 'en0' }], bindHost: '127.0.0.1' } })
    made.push(sharing)
    return sharing
  }

  it('serves the same link on the saved port after a restart', async () => {
    const artifact = await store.create({ type: 'web', title: 'Page', files: [{ path: 'index.html', text: '<p>Hi</p>' }], author: { kind: 'person' } })
    const first = open('192.168.1.20')
    const { url } = await first.create(artifact.id)
    await first.close()
    const second = open('192.168.1.20')
    await second.resume()
    expect((await call(url!)).body).toBe('<p>Hi</p>')
    expect((await second.list())[0]!.url).toBe(url)
  })

  it('lists the new address and port when they changed', async () => {
    const artifact = await store.create({ type: 'web', title: 'Page', files: [{ path: 'index.html', text: '<p>Hi</p>' }], author: { kind: 'person' } })
    const first = open('192.168.1.20')
    const { url } = await first.create(artifact.id)
    await first.close()
    const blocker = createServer()
    await new Promise<void>((resolve) => blocker.listen(Number(new URL(url!).port), '127.0.0.1', resolve))
    try {
      const second = open('10.0.0.7')
      await second.resume()
      const [share] = await second.list()
      expect(share!.address).toBe('10.0.0.7')
      expect(new URL(share!.url!).port).not.toBe(new URL(url!).port)
      expect(new URL(share!.url!).pathname).toBe(new URL(url!).pathname)
      expect((await call(share!.url!)).status).toBe(200)
      expect((blocker.address() as AddressInfo).port).toBe(Number(new URL(url!).port))
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()))
    }
  })
})
