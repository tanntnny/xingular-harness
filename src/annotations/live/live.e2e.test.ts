// Annotate live, end to end in a real browser: a page that loads the toolbar script, the real capture and
// bridge, a real git repository with real snapshots, the real monitor helper, and a scripted agent that
// answers through the same operations the tools call. Skipped where no browser can start.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { Browser, Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { defaultSkillPath } from '../../tools/defaultSkills'
import { injectScript, removeScript } from '../autoInject'
import { NotesBridge } from '../bridge'
import { AnnotationCapture } from '../capture'
import { LiveAnnotate } from './service'

let server: Server
let origin = ''
let repo = ''
let stateDir = ''
let app: Browser | null = null
let page: Page
let capture: AnnotationCapture
let live: LiveAnnotate

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
const html = (style = '') => `<!doctype html><title>Demo</title><main><h1 id="t"${style ? ` style="${style}"` : ''}>Hello</h1><p>Body</p></main>`
const protectedHtml = () => html().replace('<title>', `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'"><title>`).replace('</title>', '</title></head><body>') + '</body></html>'
const file = () => join(repo, 'index.html')
const read = () => readFileSync(file(), 'utf8')

beforeAll(async () => {
  const { chromium } = await import('playwright-core')
  for (const attempt of [{ channel: 'chrome' }, {}]) {
    try {
      app = await chromium.launch({ headless: true, ...attempt })
      break
    } catch {
      app = null
    }
  }
  server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html')
    const params = new URL(request.url ?? '/', 'http://x').searchParams
    if (params.has('restrict')) response.setHeader('Content-Security-Policy', "script-src 'self'")
    const bridge = params.get('bridge')
    // The page is whatever is on disk now: Apply and Discard change the file, a reload shows it.
    response.end(`${readFileSync(file(), 'utf8')}${bridge ? `<script src="${bridge}"></script>` : ''}`)
  })
  repo = mkdtempSync(join(tmpdir(), 'annotate-e2e-repo-'))
  writeFileSync(file(), html())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
}, 60_000)

afterAll(async () => {
  await app?.close()
  await new Promise<void>(resolve => server.close(() => resolve()))
  rmSync(repo, { recursive: true, force: true })
})

let bridgeScript = ''

beforeEach(async (context) => {
  if (!app) context.skip()
  const csp = context.task.name.startsWith('on a CSP-protected page')
  writeFileSync(file(), csp ? protectedHtml() : html())
  rmSync(join(repo, '.git'), { recursive: true, force: true })
  git('init', '-q')
  git('config', 'user.email', 't@t.t')
  git('config', 'user.name', 't')
  git('add', '.')
  git('commit', '-qm', 'init')
  stateDir = mkdtempSync(join(tmpdir(), 'annotate-e2e-state-'))
  const bridge = new NotesBridge({ stateDir })
  capture = new AnnotationCapture({ stateDir, bridge })
  live = new LiveAnnotate({ stateDir, capture, pollMs: 40 })
  page = await app!.newPage()
  // The toolbar is built in a closed shadow root; opening it lets the test click its buttons like a person.
  await page.addInitScript(() => {
    const proto = (globalThis as any).Element.prototype
    const native = proto.attachShadow
    proto.attachShadow = function (this: unknown, init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
  })
  const info = await capture.attach('s1', { kind: 'bridge', name: 'Demo' })
  bridgeScript = info.bridge.scriptUrl
  if (csp) expect(injectScript(file(), bridgeScript)).toBeTruthy()
  await page.goto(csp ? origin : `${origin}?bridge=${encodeURIComponent(bridgeScript)}`)
  expect((await capture.waitForPages(10_000)).length).toBe(1)
  await live.open({ sessionId: 's1', runId: 'r1', cwd: repo })
  expect(await live.connect('s1')).toMatchObject({ status: 'connected' })
}, 60_000)

afterEach(async () => {
  await live?.closeAll()
  await capture?.close()
  await page?.close()
  if (stateDir) rmSync(stateDir, { recursive: true, force: true })
})

/** Runs the real helper the way the monitor does and returns the one line it prints. */
function poll(timeoutSeconds = 20): Promise<Record<string, unknown>> {
  const script = join(dirname(defaultSkillPath('annotate-live')), 'scripts', 'annotate-poll.mjs')
  return new Promise((resolve, reject) => {
    const child = spawn('node', [script, live.journalPath('s1'), `--timeout=${timeoutSeconds}`, '--interval=50'], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.once('error', reject)
    child.once('close', () => { try { resolve(JSON.parse(out.trim().split('\n')[0])) } catch (error) { reject(error) } })
  })
}

/** What the person does: point at the heading, say what they want, send. */
async function annotate(comment: string): Promise<void> {
  await page.click('#t')
  await page.keyboard.type(comment)
  await page.keyboard.press('Control+Enter')
}

const shot = (name: string): string => { const dir = join(tmpdir(), 'annotate-e2e-shots'); mkdirSync(dir, { recursive: true }); return join(dir, `${name}.png`) }
const bar = (action: string) => page.locator(`[data-bar-action="${action}"]`)

describe('Annotate live in a real browser', () => {
  it('on a CSP-protected page connects, sends a batch, and restores the policy', async () => {
    const waiting = poll()
    await annotate('Make this heading huge')
    expect(await waiting).toMatchObject({ type: 'batch', batchId: 'b1' })
    await live.closeAll()

    const blocked = page.waitForEvent('console', { predicate: message =>
      /content security policy/i.test(message.text()) && /page-notes\.js/.test(message.text()),
    })
    await page.goto(`${origin}?restrict`)
    await blocked
    expect(await bar('close').count()).toBe(0)

    expect(removeScript(file())).toBeTruthy()
    expect(read()).toBe(protectedHtml())
    await page.goto(origin)
    expect(await page.locator('script[src*="page-notes.js"]').count()).toBe(0)
  }, 30_000)

  it('fixes a batch: the helper wakes the agent, the person reviews Before and After in the toolbar and applies', async () => {
    const waiting = poll()
    await annotate('Make this heading huge')
    const event = await waiting
    expect(event).toMatchObject({ type: 'batch', batchId: 'b1', mode: 'fix' })
    expect((event.notes as { body: string }[])[0].body).toBe('Make this heading huge')

    const begun = await live.begin('s1', event.eventId as string)
    expect(begun).toMatchObject({ batchId: 'b1', before: true, alreadyBegun: false })
    // The agent edits the source with its own tools, then hands the batch over.
    writeFileSync(file(), html('font-size:4rem'))
    expect(await live.ready('s1', 'b1', { summary: 'Bigger heading' })).toEqual({ status: 'review' })

    await expect.poll(() => bar('view-before').isVisible(), { timeout: 10_000 }).toBe(true)
    await bar('view-before').click()
    await expect.poll(() => read(), { timeout: 10_000 }).toBe(html())
    await page.reload()
    expect(await page.locator('#t').getAttribute('style')).toBeNull()
    await expect.poll(() => bar('view-after').isVisible(), { timeout: 10_000 }).toBe(true)
    await bar('view-after').click()
    await expect.poll(() => read(), { timeout: 10_000 }).toBe(html('font-size:4rem'))
    await page.reload()
    expect(await page.locator('#t').getAttribute('style')).toBe('font-size:4rem')

    await bar('review-apply').click()
    await expect.poll(() => live.status('s1').batches[0].status, { timeout: 10_000 }).toBe('applied')
    expect(read()).toBe(html('font-size:4rem'))
  }, 90_000)

  it('Discard puts the page back; an edit the person made meanwhile is never overwritten', async () => {
    const waiting = poll()
    await annotate('Change the heading')
    const event = await waiting
    await live.begin('s1', event.eventId as string)
    writeFileSync(file(), html('color:red'))
    await live.ready('s1', 'b1', { summary: 'Red heading' })
    // The person edits the same file in their editor before deciding.
    writeFileSync(file(), html('color:blue'))
    await expect.poll(() => bar('review-discard').isVisible(), { timeout: 10_000 }).toBe(true)
    await bar('review-discard').click()
    const conflict = await poll()
    expect(conflict).toMatchObject({ type: 'conflict', batchId: 'b1' })
    expect(conflict.files).toEqual(['index.html'])
    expect(read()).toBe(html('color:blue'))
    expect(live.status('s1').batches[0].status).toBe('review')
    // The agent asked the person and acknowledges; the decision is still theirs to make.
    await live.ack('s1', conflict.eventId as string)
  }, 90_000)

  it('releases the second batch only after the first is decided, in order', async () => {
    const first = poll()
    await annotate('First change')
    const one = await first
    await live.begin('s1', one.eventId as string)
    // A second comment is sent while the first is being worked on.
    await page.click('p')
    await page.keyboard.type('Second change')
    await page.keyboard.press('Control+Enter')
    await expect.poll(() => live.status('s1').batches.length, { timeout: 10_000 }).toBe(2)
    expect(live.status('s1').outbox).toEqual([])
    writeFileSync(file(), html('color:green'))
    await live.ready('s1', 'b1', {})
    await expect.poll(() => bar('review-apply').isVisible(), { timeout: 10_000 }).toBe(true)
    await bar('review-apply').click()
    const two = await poll()
    expect(two).toMatchObject({ type: 'batch', batchId: 'b2', previous: [{ batchId: 'b1', decision: 'applied' }] })
    expect((two.notes as { body: string }[])[0].body).toBe('Second change')
  }, 90_000)

  it('survives a restart: the queued batch comes back and the helper repeats it until it is acknowledged', async () => {
    const waiting = poll()
    await annotate('Keep me')
    const event = await waiting
    await live.closeAll()
    const restarted = new LiveAnnotate({ stateDir, capture, pollMs: 40 })
    await restarted.open({ sessionId: 's1', runId: 'r2', cwd: repo })
    expect(restarted.status('s1').batches.map(batch => batch.status)).toEqual(['queued'])
    live = restarted
    const again = await poll()
    expect(again).toMatchObject({ type: 'batch', batchId: 'b1', eventId: event.eventId })
    await restarted.begin('s1', again.eventId as string)
    expect((await restarted.begin('s1', again.eventId as string)).alreadyBegun).toBe(true)
  }, 90_000)

  it('writes three alternatives into the source, lets the person cycle and choose one, then reviews it', async () => {
    const waiting = poll()
    await page.click('#t')
    await page.keyboard.type('Give me options')
    await page.keyboard.press('Alt+Enter')
    await expect.poll(() => bar('toggle-alternatives').isVisible(), { timeout: 10_000 }).toBe(true)
    await bar('toggle-alternatives').click()
    await bar('send-batch').click()
    const event = await waiting
    expect(event).toMatchObject({ type: 'batch', mode: 'alternatives' })
    await live.begin('s1', event.eventId as string)

    const wrapped = `<!doctype html><title>Demo</title><main><div data-annotate-variants><h1 id="t" data-annotate-variant="1">One</h1><h1 data-annotate-variant="2" hidden>Two</h1><h1 data-annotate-variant="3" hidden>Three</h1></div><p>Body</p></main>`
    writeFileSync(file(), wrapped)
    await expect(live.ready('s1', 'b1', { variants: 2 })).rejects.toThrow(/three/)
    expect(await live.ready('s1', 'b1', { variants: 3 })).toEqual({ status: 'variants' })
    await page.reload()
    await expect.poll(() => bar('variant-accept').isVisible(), { timeout: 10_000 }).toBe(true)
    const shown = () => page.evaluate(() => [...(globalThis as any).document.querySelectorAll('[data-annotate-variant]')].filter((node: any) => !node.hidden && node.style.display !== 'none').map((node: any) => node.textContent))
    await expect.poll(shown, { timeout: 10_000 }).toEqual(['One'])
    await bar('variant-2').click()
    await expect.poll(shown, { timeout: 10_000 }).toEqual(['Two'])
    // The toolbar eases its pressed state; let it settle before looking.
    await new Promise(resolve => setTimeout(resolve, 400))
    await page.screenshot({ path: shot('variants') })
    await bar('variant-accept').click()
    const accept = await poll()
    expect(accept).toMatchObject({ type: 'accept', batchId: 'b1', variant: 2 })
    // The agent splices the chosen variant in, removes the wrapper, and hands the result to review.
    writeFileSync(file(), html().replace('Hello', 'Two'))
    await live.ack('s1', accept.eventId as string)
    expect(await live.ready('s1', 'b1', { summary: 'Variant 2' })).toEqual({ status: 'review' })
    await expect.poll(() => bar('review-apply').isVisible(), { timeout: 10_000 }).toBe(true)
    await bar('view-before').click()
    await expect.poll(() => read(), { timeout: 10_000 }).toBe(html())
    await bar('view-after').click()
    await expect.poll(() => read(), { timeout: 10_000 }).toBe(html().replace('Hello', 'Two'))
    // A dev server reloads the page on the file change; do the same and look at what the person sees.
    await page.reload()
    await expect.poll(() => page.locator('#t').textContent(), { timeout: 10_000 }).toBe('Two')
    await expect.poll(() => bar('review-apply').isVisible(), { timeout: 10_000 }).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 400))
    await page.screenshot({ path: shot('review') })
    await bar('review-apply').click()
    await expect.poll(() => live.status('s1').batches[0].status, { timeout: 10_000 }).toBe('applied')
  }, 90_000)
})
