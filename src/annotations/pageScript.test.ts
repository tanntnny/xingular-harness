import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Browser, Page } from 'playwright-core'

import { PAGE_SCRIPT, pageCall, pageReply } from './pageScript'
import { validateTarget } from './store'

// The helper runs in a real page. Without a local Chrome or Playwright Chromium the test is skipped.
let browser: Browser | null = null
let page: Page
beforeAll(async () => {
  const { chromium } = await import('playwright-core')
  for (const attempt of [{ channel: 'chrome' }, {}]) {
    try {
      browser = await chromium.launch({ headless: true, ...attempt })
      break
    } catch {
      browser = null
    }
  }
  if (browser) page = await browser.newPage()
}, 60_000)
afterAll(async () => { await browser?.close() }, 30_000)

const run = async <T>(operation: Parameters<typeof pageCall>[0]): Promise<T> => pageReply<T>(await page.evaluate(pageCall(operation)))

describe('the annotator status indicator', () => {
  it('carries the app orbital working animation instead of coloured status dots', () => {
    expect(PAGE_SCRIPT).toContain('@keyframes xann-orbit-spin')
    expect(PAGE_SCRIPT).toContain('@keyframes xann-orbit-bob')
    expect(PAGE_SCRIPT).not.toContain("'.dot{")
    expect(PAGE_SCRIPT).not.toContain('#f0b04b')
    expect(PAGE_SCRIPT).not.toContain('#3ecf8e')
  })
})

describe('the inspector popover', () => {
  it('offers two buttons, Annotate and Annotate & send', () => {
    expect(PAGE_SCRIPT).toContain('data-action="save">Annotate</button>')
    expect(PAGE_SCRIPT).toContain('data-action="send">Annotate &amp; send</button>')
    expect(PAGE_SCRIPT).not.toContain('data-action="queue"')
  })
})

describe('the page helper in a real page', () => {
  it('captures selected text and an element the person clicks, and reveals them again', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><h1>Title</h1><p id="p">The quick brown fox jumps.</p><p>Another fox here.</p><button aria-label="Save draft">Save</button><input type="password" value="secret"></main>')

    const identity = await run<{ url: string; documentId: string }>({ operation: 'identity' })
    expect(identity.documentId).toMatch(/[0-9a-f-]{36}/)

    const text = await run<null>({ operation: 'begin', kind: 'text', captureId: 'c1' })
    expect(text).toBeNull()
    await page.evaluate(() => {
      const node = (globalThis as any).document.getElementById('p').firstChild
      const range = (globalThis as any).document.createRange()
      range.setStart(node, 4)
      range.setEnd(node, 15)
      const selection = (globalThis as any).getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    })
    const captured = await run<{ target: { kind: string; exact: string } }>({ operation: 'capture', captureId: 'c1' })
    expect(captured.target).toMatchObject({ kind: 'text', exact: 'quick brown' })
    // What the page returned passes the store's own checks.
    expect(validateTarget(captured.target)).toEqual(captured.target)
    expect(await run<{ state: string }>({ operation: 'reveal', target: captured.target })).toEqual({ state: 'matched' })
    expect(await page.locator('[data-harness-annotation-overlay]').count()).toBe(1)

    await run({ operation: 'begin', kind: 'element', captureId: 'c2' })
    await page.click('button')
    const element = await run<{ target: { kind: string; name: string; role: string } }>({ operation: 'capture', captureId: 'c2' })
    expect(element.target).toMatchObject({ kind: 'element', tag: 'button', role: 'button', name: 'Save draft' })

    const ambiguous = { kind: 'text', exact: 'fox', prefix: '', suffix: '', start: 0, end: 3 }
    expect(await run<{ state: string }>({ operation: 'resolve', target: ambiguous })).toMatchObject({ state: 'ambiguous' })
    expect(await run<{ state: string }>({ operation: 'resolve', target: { ...ambiguous, exact: 'wolf' } })).toMatchObject({ state: 'unresolved' })
  }, 60_000)

  it('captures and resolves an empty element through a unique class-aware selector', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><div class="empty-space panel" style="width:120px;height:40px"></div><div class="empty-space panel" style="width:120px;height:40px"></div><section><div style="width:120px;height:40px"></div></section></main>')
    type Next = { active: boolean; result: null | { action: string; body: string; target: { kind: string; tag?: string; name?: string; text?: string; selector?: string } } }
    await run({ operation: 'begin', kind: 'inspect', captureId: 'blank' })
    await page.locator('.empty-space').nth(1).click()
    await page.keyboard.type('Reduce this empty panel spacing')
    await page.keyboard.press('Control+Enter')
    const target = (await run<Next>({ operation: 'next', captureId: 'blank' })).result!.target
    expect(target).toMatchObject({ kind: 'element', tag: 'div', name: '', text: '' })
    expect(target.selector).toContain('.empty-space')
    expect(await page.locator(target.selector!).count()).toBe(1)
    expect(validateTarget(target)).toEqual(target)
    expect(await run<{ state: string }>({ operation: 'resolve', target })).toEqual({ state: 'matched' })

    await page.locator('section > div').click()
    await page.keyboard.type('Keep this empty region aligned')
    await page.keyboard.press('Control+Enter')
    const structural = (await run<Next>({ operation: 'next', captureId: 'blank' })).result!.target
    expect(structural).toMatchObject({ kind: 'element', tag: 'div', name: '', text: '' })
    expect(structural.selector).toContain('>')
    expect(await page.locator(structural.selector!).count()).toBe(1)
    expect(validateTarget(structural)).toEqual(structural)
    expect(await run<{ state: string }>({ operation: 'resolve', target: structural })).toEqual({ state: 'matched' })
    await run({ operation: 'cancel', captureId: 'blank' })
  }, 60_000)

  it('inspects: hover outlines, a click opens the popover, each comment waits for next', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><h1>Title</h1><p id="p">The quick brown fox jumps.</p><button id="go" onclick="window.clicked=(window.clicked||0)+1">Save</button><input id="secret" type="password"></main>')
    type Next = { active: boolean; result: null | { action: string; body: string; target: { kind: string; tag?: string; exact?: string } } }
    await run({ operation: 'begin', kind: 'inspect', captureId: 'i1' })
    expect(await run<Next>({ operation: 'next', captureId: 'i1' })).toMatchObject({ active: true, result: null })

    // Clicking a component picks it; the page's own handler never runs.
    await page.click('#go')
    await page.waitForTimeout(50)
    expect(await page.evaluate(() => (globalThis as any).clicked ?? 0)).toBe(0)
    await page.keyboard.type('Make it primary')
    await page.keyboard.press('Control+Enter')
    const first = await run<Next>({ operation: 'next', captureId: 'i1' })
    expect(first.result).toMatchObject({ action: 'send', body: 'Make it primary', target: { kind: 'element', tag: 'button' } })
    expect(validateTarget(first.result!.target)).toEqual(first.result!.target)
    // Still on for the next pick; a result is returned once.
    expect(await run<Next>({ operation: 'next', captureId: 'i1' })).toMatchObject({ active: true, result: null })

    await page.click('h1')
    await page.keyboard.type('Bigger')
    // There is no queue any more: every shortcut annotates and sends.
    await page.keyboard.press('Control+Shift+Enter')
    expect((await run<Next>({ operation: 'next', captureId: 'i1' })).result).toMatchObject({ action: 'send', body: 'Bigger', target: { kind: 'element', tag: 'h1' } })

    // A drag over text opens the popover on the selection.
    const box = (await page.locator('#p').boundingBox())!
    await page.mouse.move(box.x + 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
    await page.keyboard.type('Reword')
    await page.keyboard.press('Control+Enter')
    const text = (await run<Next>({ operation: 'next', captureId: 'i1' })).result
    expect(text?.target.kind).toBe('text')
    expect(text?.target.exact).toMatch(/^The quick/)

    // Sensitive fields are never picked; Escape closes an open popover without a result.
    await page.click('#secret')
    await page.keyboard.type('nope')
    expect((await run<Next>({ operation: 'next', captureId: 'i1' })).result).toBeNull()
    await page.click('h1')
    await page.keyboard.press('Escape')
    expect((await run<Next>({ operation: 'next', captureId: 'i1' })).result).toBeNull()

    await run({ operation: 'toast', text: 'Sent to the agent' })
    await run({ operation: 'cancel', captureId: 'i1' })
    expect(await run<Next>({ operation: 'next', captureId: 'i1' })).toMatchObject({ active: false })
    expect(await page.locator('[data-harness-annotation-overlay]').count()).toBe(0)
    await page.click('#go')
    expect(await page.evaluate(() => (globalThis as any).clicked)).toBe(1)
  }, 60_000)

  it('delivers a comment and a later toolbar action in order without dropping either', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><button id="target">Save</button></main>')
    await run({ operation: 'begin', kind: 'inspect', captureId: 'ordered' })
    await page.click('#target')
    await page.keyboard.type('Make this primary')
    await page.keyboard.press('Alt+Enter')
    await page.locator('#target').focus()
    await page.keyboard.press('Alt+A')
    const first = await run<{ result: { body: string } | null; command: unknown }>({ operation: 'next', captureId: 'ordered' })
    const second = await run<{ result: unknown; command: { kind: string; active: boolean } | null }>({ operation: 'next', captureId: 'ordered' })
    expect(first.result?.body).toBe('Make this primary')
    expect(first.command).toBeNull()
    expect(second.result).toBeNull()
    expect(second.command).toEqual({ kind: 'pick', active: false })
    await run({ operation: 'cancel', captureId: 'ordered' })
  }, 60_000)

  it('refuses new toolbar actions instead of dropping queued actions when full', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><button id="target">Save</button></main>')
    await run({ operation: 'begin', kind: 'inspect', captureId: 'full' })
    await page.locator('#target').focus()
    for (let index = 0; index < 51; index++) await page.keyboard.press('Alt+A')
    const events: Array<{ command: { kind: string; active: boolean } | null }> = []
    for (let index = 0; index < 51; index++) events.push(await run({ operation: 'next', captureId: 'full' }))
    expect(events.slice(0, 50).map(event => event.command?.active)).toEqual(Array.from({ length: 50 }, (_, index) => index % 2 !== 0))
    expect(events[50].command).toBeNull()
    await run({ operation: 'cancel', captureId: 'full' })
  }, 60_000)

  it('retargets a pick to its parent and back, by chip and by keyboard, without sending anything', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><section id="card"><div id="inner"><button id="go">Save draft</button></div></section></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    type Next = { active: boolean; result: null | { action: string; body: string; target: { kind: string; tag?: string; selector?: string } } }
    const popover = async () => page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      return {
        label: root.querySelector('.what').textContent,
        row: (globalThis as any).getComputedStyle(root.querySelector('.retarget')).display,
        parentDisabled: root.querySelector('[data-retarget="parent"]').disabled,
        childDisabled: root.querySelector('[data-retarget="child"]').disabled
      }
    })
    const clickRetarget = (direction: string) => page.evaluate((which: string) => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      root.querySelector('[data-retarget="' + which + '"]').click()
    }, direction)

    await run({ operation: 'begin', kind: 'inspect', captureId: 'r1' })
    await page.click('#go')
    await page.waitForTimeout(50)
    // The click lands on the innermost element, and moving up starts available while going back does not.
    const picked = await popover()
    expect(picked.label).toContain('<button>')
    expect(picked.row).toBe('flex')
    expect(picked.parentDisabled).toBe(false)
    expect(picked.childDisabled).toBe(true)

    await clickRetarget('parent')
    const parent = await popover()
    expect(parent.label).toContain('<div>')
    expect(parent.childDisabled).toBe(false)
    // Retargeting is not an action: nothing has been submitted yet.
    expect((await run<Next>({ operation: 'next', captureId: 'r1' })).result).toBeNull()

    await page.keyboard.type('Tighten this card')
    await page.keyboard.press('Alt+ArrowUp')
    expect((await popover()).label).toContain('<section>')
    await page.keyboard.press('Alt+ArrowDown')
    expect((await popover()).label).toContain('<div>')

    await page.keyboard.press('Control+Enter')
    const note = (await run<Next>({ operation: 'next', captureId: 'r1' })).result
    expect(note).toMatchObject({ action: 'send', body: 'Tighten this card', target: { kind: 'element', tag: 'div' } })
    expect(note?.target.selector).toContain('inner')
    // The retargeted parent is a target the store accepts, pins and reveal included.
    expect(validateTarget(note!.target)).toEqual(note!.target)
    await run({ operation: 'cancel', captureId: 'r1' })
  }, 60_000)

  it('steps over zero-size wrappers and stops at the top of the page', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><div style="display:contents"><section id="wrap"><div id="outer"><button id="go">Save</button></div></section></div></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    const popover = async () => page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      return {
        label: root.querySelector('.what').textContent,
        toast: root.querySelector('.toast').textContent,
        parentDisabled: root.querySelector('[data-retarget="parent"]').disabled
      }
    })

    await run({ operation: 'begin', kind: 'inspect', captureId: 'r2' })
    await page.click('#go')
    await page.waitForTimeout(50)
    await page.keyboard.press('Alt+ArrowUp')
    expect((await popover()).label).toContain('<div>')
    await page.keyboard.press('Alt+ArrowUp')
    expect((await popover()).label).toContain('<section>')
    // A display:contents wrapper has nothing to outline, so it is stepped over in one move.
    await page.keyboard.press('Alt+ArrowUp')
    expect((await popover()).label).toContain('<main>')
    // There is nothing left above main: the target stays and the reason is shown.
    await page.keyboard.press('Alt+ArrowUp')
    const top = await popover()
    expect(top.toast).toMatch(/top of the page/i)
    expect(top.label).toContain('<main>')
    expect(top.parentDisabled).toBe(true)
    await run({ operation: 'cancel', captureId: 'r2' })
  }, 60_000)

  it('offers no retarget for a text selection', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><p id="plain">The quick brown fox jumps.</p></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    type Next = { active: boolean; result: null | { target: { kind: string; tag?: string } } }
    const popover = async () => page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      return {
        label: root.querySelector('.what').textContent,
        row: (globalThis as any).getComputedStyle(root.querySelector('.retarget')).display
      }
    })

    await run({ operation: 'begin', kind: 'inspect', captureId: 'r3' })
    await page.waitForTimeout(50)

    // A text selection has no element to walk up from, so the row is not offered.
    const box = (await page.locator('#plain').boundingBox())!
    await page.mouse.move(box.x + 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
    await page.waitForTimeout(50)
    expect((await popover()).row).toBe('none')
    await page.keyboard.press('Escape')
    expect((await run<Next>({ operation: 'next', captureId: 'r3' })).result).toBeNull()
    await run({ operation: 'cancel', captureId: 'r3' })
  }, 60_000)

  it('mounts the floating bottom toolbar, lets the page receive clicks when Pick is off, queues prompt batches, and drives Before/After review', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><h1>Title</h1><button id="go" onclick="window.routed=(window.routed||0)+1">Navigate</button></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    type Next = {
      active: boolean
      pickActive?: boolean
      result: null | { action: string; body: string; target: { kind: string; tag?: string } }
      command?: null | { kind: string; pickActive?: boolean; prompt?: string; view?: string }
    }
    await run({
      operation: 'begin',
      kind: 'inspect',
      captureId: 'bar1',
      pickActive: true,
      sync: {
        queued: [{ id: 'n1', label: 'button "Navigate"', body: 'Make it primary', url: 'about:blank', target: { kind: 'element', tag: 'button', role: 'button', name: 'Navigate', text: 'Navigate', context: '', selector: '#go' } }],
        review: null
      }
    })
    expect(await page.evaluate(() => {
      const host = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]')
      return host?.shadowRoot?.querySelector('[data-bar-action="toggle-queue"]')?.textContent ?? ''
    })).toBe('1 queued')

    // Turn Pick off in the floating bottom toolbar: clicking #go now fires the page's own handler while the toolbar stays mounted.
    await page.evaluate(() => {
      const host = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]')
      host.shadowRoot.querySelector('[data-bar-action="toggle-pick"]').click()
    })
    const pickOff = await run<Next>({ operation: 'next', captureId: 'bar1' })
    expect(pickOff).toMatchObject({ active: true, pickActive: false, command: { kind: 'pick', active: false } })
    await page.click('#go')
    expect(await page.evaluate(() => (globalThis as any).routed)).toBe(1)
    expect(await page.locator('[data-harness-annotation-overlay]').count()).toBe(1)

    // Submit an inline prompt + queued batch from the toolbar.
    await page.evaluate(() => {
      const host = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]')
      const input = host.shadowRoot.querySelector('.bar-prompt')
      input.value = 'Use brand blue'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      host.shadowRoot.querySelector('[data-bar-action="send-batch"]').click()
    })
    const batch = await run<Next>({ operation: 'next', captureId: 'bar1' })
    expect(batch.command).toMatchObject({ kind: 'sendBatch', prompt: 'Use brand blue' })

    // Sync a completed review and test Before / Apply actions in the floating toolbar.
    await run({
      operation: 'sync',
      sync: {
        queued: [],
        review: { status: 'review', view: 'after', canToggle: true, changedFiles: 2, noteCount: 1 }
      }
    })
    await page.evaluate(() => {
      const host = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]')
      host.shadowRoot.querySelector('[data-bar-action="view-before"]').click()
    })
    expect((await run<Next>({ operation: 'next', captureId: 'bar1' })).command).toEqual({ kind: 'reviewPreview', view: 'before' })

    await page.evaluate(() => {
      const host = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]')
      host.shadowRoot.querySelector('[data-bar-action="review-apply"]').click()
    })
    expect((await run<Next>({ operation: 'next', captureId: 'bar1' })).command).toEqual({ kind: 'reviewApply' })
    await run({ operation: 'cancel', captureId: 'bar1' })
  }, 60_000)

  it('animates four orbiting blue dots while the agent works, and shows nothing otherwise', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><h1>Title</h1></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    await run({
      operation: 'begin',
      kind: 'inspect',
      captureId: 'orbit1',
      pickActive: true,
      sync: { queued: [], review: { status: 'review', view: 'after', canToggle: true, changedFiles: 1, noteCount: 1 } }
    })
    const read = async () => page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      const indicator = root.querySelector('.bar .state')
      const tracks = [...indicator.querySelectorAll('.orbit')]
      const dots = [...indicator.querySelectorAll('.orbit i')]
      const computed = (node: any) => (globalThis as any).getComputedStyle(node)
      return {
        display: computed(indicator).display,
        statusDots: root.querySelectorAll('.bar .dot').length,
        tracks: tracks.length,
        dots: dots.length,
        animation: [...tracks, ...dots].map(node => computed(node).animationName).join(' '),
        fill: dots.length ? computed(dots[0]).backgroundImage : ''
      }
    })
    // Waiting on a review is readable from the review group alone: no coloured dot.
    const waiting = await read()
    expect(waiting.display).toBe('none')
    expect(waiting.statusDots).toBe(0)

    await run({ operation: 'sync', sync: { queued: [], review: null, agentBusy: true } })
    const working = await read()
    // Flex item: the indicator takes a full block slot beside the groups.
    expect(working.display).toBe('block')
    expect(working.tracks).toBe(4)
    expect(working.dots).toBe(4)
    expect(working.animation).toContain('xann-orbit-spin')
    expect(working.animation).toContain('xann-orbit-bob')
    expect(working.fill).toContain('98, 152, 255')

    // Reduced motion keeps the resting ring of dots without sweeping them.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    expect((await read()).animation).not.toContain('xann-orbit-spin')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await run({ operation: 'cancel', captureId: 'orbit1' })
  }, 60_000)

  it('draws a frosted tray with icon controls, and glides one outline rectangle between components', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main style="font:16px system-ui"><h1 style="margin:40px">Title</h1><button id="go" style="margin:40px;padding:10px 16px">Navigate</button><p id="tail" style="margin:40px">Tail paragraph</p></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    await run({
      operation: 'begin',
      kind: 'inspect',
      captureId: 'look1',
      pickActive: true,
      sync: {
        queued: [{ id: 'n1', label: 'button "Navigate"', body: 'Make it primary', url: 'about:blank', target: { kind: 'element', tag: 'button', role: 'button', name: 'Navigate', text: 'Navigate', context: '', selector: '#go' } }],
        review: null
      }
    })

    const look = await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      const bar = root.querySelector('.bar')
      const style = (globalThis as any).getComputedStyle(bar)
      const buttons = [...root.querySelectorAll('.bar [data-bar-action]')]
      // The Before/After toggle is a two-state preview switch, so it carries labels only.
      const actions = buttons.filter(button => !button.closest('.seg-group'))
      return {
        radius: style.borderTopLeftRadius,
        border: style.borderTopWidth,
        backdrop: style.backdropFilter || style.webkitBackdropFilter,
        alpha: Number((style.backgroundColor.match(/[\d.]+\)$/) ?? ['0)'])[0].replace(')', '')),
        controlRadius: (globalThis as any).getComputedStyle(root.querySelector('[data-bar-action="toggle-pick"]')).borderTopLeftRadius,
        primaryBackground: (globalThis as any).getComputedStyle(root.querySelector('[data-bar-action="send-batch"]')).backgroundColor,
        primaryForeground: (globalThis as any).getComputedStyle(root.querySelector('[data-bar-action="send-batch"]')).color,
        outlineColor: (globalThis as any).getComputedStyle(root.querySelector('.box')).borderTopColor,
        buttons: buttons.length,
        actions: actions.length,
        withIcon: actions.filter(button => button.querySelector('svg[aria-hidden="true"]')).length,
        unnamed: buttons.filter(button => !(button.textContent.trim() || button.getAttribute('aria-label'))).length,
        queueText: root.querySelector('[data-bar-action="toggle-queue"]').textContent
      }
    })
    // Gently rounded, not a pill, borderless, frosted, with the Workspace blue as its accent.
    expect(look.radius).toBe('14px')
    expect(look.border).toBe('0px')
    expect(look.primaryBackground).toBe('rgb(179, 185, 244)')
    expect(look.primaryForeground).toBe('rgb(29, 34, 82)')
    expect(look.outlineColor).toBe('rgb(179, 185, 244)')
    expect(look.controlRadius).toBe('9px')
    expect(look.backdrop).toContain('blur')
    expect(look.alpha).toBeGreaterThan(0.3)
    expect(look.alpha).toBeLessThan(0.9)
    expect(look.buttons).toBeGreaterThan(3)
    expect(look.actions).toBeGreaterThan(5)
    expect(look.withIcon).toBe(look.actions)
    expect(look.unnamed).toBe(0)
    expect(look.queueText).toBe('1 queued')

    type Box = { count: number; top: number; left: number; opacity: string; transition: string; background: string; backgroundImage: string }
    const box = async (): Promise<Box> => page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      const boxes = [...root.querySelectorAll('.box')]
      const rect = boxes[0].getBoundingClientRect()
      const style = (globalThis as any).getComputedStyle(boxes[0])
      return { count: boxes.length, top: rect.top, left: rect.left, opacity: style.opacity, transition: style.transitionDuration, background: style.backgroundColor, backgroundImage: style.backgroundImage }
    })
    const hover = async (selector: string) => {
      const rect = await page.locator(selector).boundingBox()
      await page.mouse.move(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2, { steps: 4 })
      await page.waitForTimeout(220)
      const target = await page.locator(selector).boundingBox()
      return { top: target!.y, left: target!.x, width: target!.width }
    }

    // One rectangle is reused: hovering another component moves it instead of adding a node.
    const first = await hover('#go')
    const before = await box()
    expect(before.count).toBe(1)
    expect(before.opacity).toBe('1')
    expect(before.transition).toContain('0.18s')
    // Border only: the outline never tints what is under it.
    expect(before.backgroundImage).toBe('none')
    expect(before.background).toBe('rgba(0, 0, 0, 0)')
    expect(Math.abs(before.top - first.top)).toBeLessThan(3)
    expect(Math.abs(before.left - first.left)).toBeLessThan(3)

    const second = await hover('#tail')
    const after = await box()
    expect(after.count).toBe(1)
    expect(Math.abs(after.top - second.top)).toBeLessThan(3)
    expect(Math.abs(after.left - second.left)).toBeLessThan(3)
    expect(Math.abs(after.top - before.top)).toBeGreaterThan(10)

    // The glide is presentation only: reduced motion keeps the outline, without the travel.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    expect((await box()).transition).toBe('0s')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await run({ operation: 'cancel', captureId: 'look1' })
  }, 60_000)

  it('lights up the components of the working batch with a moving scan, and holds still under reduced motion', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main style="font:16px system-ui"><button id="save" style="margin:40px;padding:10px 16px">Save</button><button id="cancel" style="margin:40px;padding:10px 16px">Cancel</button></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    const notes = [
      { id: 'n1', body: 'Make it primary', label: 'button "Save"', url: 'about:blank', target: { kind: 'element', tag: 'button', role: 'button', name: 'Save', text: 'Save', context: '', selector: '#save' } },
      { id: 'n2', body: 'Make it secondary', label: 'button "Cancel"', url: 'about:blank', target: { kind: 'element', tag: 'button', role: 'button', name: 'Cancel', text: 'Cancel', context: '', selector: '#cancel' } }
    ]
    await run({ operation: 'begin', kind: 'inspect', captureId: 'live1', pickActive: false, sync: { queued: [], active: notes, agentBusy: true } })
    const read = async () => page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      const boxes = [...root.querySelectorAll('.live-box')]
      const scan = boxes[0]?.querySelector('.scan')
      const computed = (node: any) => (globalThis as any).getComputedStyle(node)
      return {
        layerOn: root.querySelector('.live').classList.contains('on'),
        boxes: boxes.length,
        width: boxes[0] ? Math.round(parseFloat(boxes[0].style.width)) : 0,
        scanAnimation: scan ? computed(scan).animationName : '',
        scanDisplay: scan ? computed(scan).display : 'none'
      }
    })
    await page.waitForTimeout(80)
    const working = await read()
    expect(working.layerOn).toBe(true)
    expect(working.boxes).toBe(2)
    expect(working.width).toBeGreaterThan(40)
    expect(working.scanAnimation).toContain('xann-live-scan')

    // The batch handed back for review no longer counts as working.
    await run({ operation: 'sync', sync: { queued: [], active: null, agentBusy: false } })
    await page.waitForTimeout(250)
    const idle = await read()
    expect(idle.boxes).toBe(0)
    expect(idle.layerOn).toBe(false)

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await run({ operation: 'sync', sync: { queued: [], active: notes, agentBusy: true } })
    await page.waitForTimeout(80)
    const reduced = await read()
    expect(reduced.boxes).toBe(2)
    expect(reduced.scanDisplay).toBe('none')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await run({ operation: 'cancel', captureId: 'live1' })
  }, 60_000)

  it('keeps pins and drawer rows across polls so their entrance never replays', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main style="font:16px system-ui"><button id="go" style="margin:40px;padding:10px 16px">Go</button></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    const note = { id: 'n1', body: 'Make it primary', label: 'button "Go"', url: 'about:blank', target: { kind: 'element', tag: 'button', role: 'button', name: 'Go', text: 'Go', context: '', selector: '#go' } }
    await run({ operation: 'begin', kind: 'inspect', captureId: 'keep1', pickActive: true, sync: { queued: [note], review: null } })
    await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      root.querySelector('[data-bar-action="toggle-queue"]').click()
    })
    await page.waitForTimeout(80)
    const marked = await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      const pin = root.querySelector('.pin')
      const row = root.querySelector('.drawer-item')
      pin.__keepPin = 'yes'
      row.__keepRow = 'yes'
      return { pin: Boolean(pin), row: Boolean(row) }
    })
    expect(marked).toEqual({ pin: true, row: true })
    await run({ operation: 'sync', sync: { queued: [{ ...note }], review: null } })
    await page.waitForTimeout(120)
    const kept = await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      return {
        pin: root.querySelector('.pin').__keepPin,
        row: root.querySelector('.drawer-item').__keepRow,
        pins: root.querySelectorAll('.pin').length,
        rows: root.querySelectorAll('.drawer-item').length
      }
    })
    expect(kept).toEqual({ pin: 'yes', row: 'yes', pins: 1, rows: 1 })
    await run({ operation: 'cancel', captureId: 'keep1' })
  }, 60_000)

  it('morphs the tray to the width of its new controls and clears the inline width', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main style="font:16px system-ui"><p style="margin:40px">Body</p></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    await run({ operation: 'begin', kind: 'inspect', captureId: 'tray1', pickActive: true, sync: { queued: [], review: null } })
    const read = async () => page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      const bar = root.querySelector('.bar')
      return {
        inline: bar.style.width,
        panel: bar.classList.contains('panel'),
        width: Math.round(bar.getBoundingClientRect().width),
        steer: root.querySelector('.steer-group').style.display,
        review: root.querySelector('.review-group').style.display
      }
    })
    const before = await read()
    await run({ operation: 'sync', sync: { queued: [], review: { status: 'review', view: 'after', canToggle: true, changedFiles: 1, noteCount: 1 } } })
    const during = await read()
    expect(during.inline).not.toBe('')
    expect(during.panel).toBe(true)
    expect(during.review).toBe('flex')
    expect(during.steer).toBe('none')
    await page.waitForTimeout(400)
    const settled = await read()
    expect(settled.inline).toBe('')
    expect(settled.panel).toBe(false)
    expect(settled.width).toBeGreaterThan(0)
    expect(settled.width).not.toBe(before.width)

    // Reduced motion: a toolbar mounted with the preference on swaps groups without a measured width.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await run({ operation: 'cancel', captureId: 'tray1' })
    await run({ operation: 'begin', kind: 'inspect', captureId: 'tray2', pickActive: true, sync: { queued: [], review: null } })
    await run({ operation: 'sync', sync: { queued: [], review: { status: 'review', view: 'after', canToggle: true, changedFiles: 1, noteCount: 1 } } })
    const reduced = await read()
    expect(reduced.inline).toBe('')
    expect(reduced.panel).toBe(false)
    expect(reduced.review).toBe('flex')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await run({ operation: 'cancel', captureId: 'tray2' })
  }, 60_000)

  it('answers Send at once with the working orbit, one sweep and the queued pins leaving', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main style="font:16px system-ui"><button id="go" style="margin:40px;padding:10px 16px">Go</button></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    const note = { id: 'n1', body: 'Make it primary', label: 'button "Go"', url: 'about:blank', target: { kind: 'element', tag: 'button', role: 'button', name: 'Go', text: 'Go', context: '', selector: '#go' } }
    await run({ operation: 'begin', kind: 'inspect', captureId: 'send1', pickActive: true, sync: { queued: [note], review: null } })
    await page.waitForTimeout(80)
    await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      root.querySelector('[data-bar-action="send-batch"]').click()
    })
    const sent = await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      const sweep = root.querySelector('.bar .sweep')
      return {
        state: root.querySelector('.state').className,
        sweep: sweep.className,
        sweepAnimation: (globalThis as any).getComputedStyle(sweep).animationName,
        flyers: root.querySelectorAll('.flyer').length
      }
    })
    expect(sent.state).toBe('state working')
    expect(sent.sweep).toContain('go')
    expect(sent.sweepAnimation).toContain('xann-sweep')
    expect(sent.flyers).toBeGreaterThan(0)
    const next = await run<{ command: unknown }>({ operation: 'next', captureId: 'send1' })
    expect(next.command).toMatchObject({ kind: 'sendBatch' })
    await run({ operation: 'cancel', captureId: 'send1' })
  }, 60_000)

  it('plays the toolbar out before hiding it', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main style="font:16px system-ui"><p style="margin:40px">Body</p></main>')
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
    await run({ operation: 'begin', kind: 'inspect', captureId: 'exit1', pickActive: true })
    await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      root.querySelector('[data-bar-action="close"]').click()
    })
    const closing = await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      const bar = root.querySelector('.bar')
      return { display: bar.style.display, out: bar.classList.contains('out') }
    })
    expect(closing).toEqual({ display: '', out: true })
    await page.waitForTimeout(240)
    const closed = await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      const bar = root.querySelector('.bar')
      return { display: bar.style.display, out: bar.classList.contains('out') }
    })
    expect(closed).toEqual({ display: 'none', out: false })
    await run({ operation: 'cancel', captureId: 'exit1' })
  }, 60_000)
})

// Sites built from web components (reddit's shreddit-* elements) keep their content in open shadow roots.
describe('the page helper inside web components', () => {
  type Target = { kind: string; tag?: string; name?: string; text?: string; context?: string; exact?: string; tree?: string }
  type Next = { active: boolean; result: null | { action: string; body: string; target: Target } }
  const feed = async (): Promise<void> => {
    await page.setContent('<main><h1>Feed</h1><x-post id="a"><span slot="title">First post title</span></x-post><x-post id="b"><span slot="title">Second post title</span></x-post><x-locked id="locked">Unslotted light text</x-locked><p id="light">Plain light paragraph.</p></main>')
    await page.evaluate(() => {
      const doc = (globalThis as any).document
      // The page keeps its script state between tests: undo an earlier test's patch first.
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = native
      for (const id of ['a', 'b']) {
        const root = doc.getElementById(id).attachShadow({ mode: 'open' })
        root.innerHTML = '<article><h2><slot name="title"></slot></h2><p class="body">Body of post ' + id + ' with a quick fox.</p>' +
          '<div class="scroller" style="height:40px;overflow:auto"><p style="height:200px">Scrolled area</p></div>' +
          '<button>Share</button><x-inner></x-inner><input type="password" value="hunter2"><p class="after">After the field.</p></article>'
        root.querySelector('x-inner').attachShadow({ mode: 'open' }).innerHTML = '<em>Nested note in ' + id + '</em>'
      }
      doc.getElementById('locked').attachShadow({ mode: 'closed' }).innerHTML = '<b>Private inside</b>'
      // Test only: open the inspector's own closed root so its hint text can be read.
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
  }
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 6 })
    await page.mouse.up()
  }

  it('picks, saves and finds again elements inside open shadow roots', async (context) => {
    if (!browser) context.skip()
    await feed()
    await run({ operation: 'begin', kind: 'inspect', captureId: 's1' })
    await page.locator('#a button').click()
    await page.keyboard.type('Share should be a menu')
    await page.keyboard.press('Control+Enter')
    const share = (await run<Next>({ operation: 'next', captureId: 's1' })).result!
    expect(share.target).toMatchObject({ kind: 'element', tag: 'button', name: 'Share', tree: 'composed' })
    expect(share.target.context).toContain('Body of post a')
    expect(validateTarget(share.target)).toEqual(share.target)

    // The same control in the other post is told apart by what surrounds it.
    expect(await run<{ state: string }>({ operation: 'resolve', target: share.target })).toEqual({ state: 'matched' })
    expect(await run<{ state: string }>({ operation: 'resolve', target: { ...share.target, context: '' } })).toMatchObject({ state: 'ambiguous' })

    // Slotted light content and a nested component are reachable too.
    await page.locator('#b span[slot=title]').click()
    await page.keyboard.type('Title')
    await page.keyboard.press('Control+Enter')
    expect((await run<Next>({ operation: 'next', captureId: 's1' })).result!.target).toMatchObject({ tag: 'span', text: 'Second post title', tree: 'composed' })
    await page.locator('#a x-inner em').click()
    await page.keyboard.type('Nested')
    await page.keyboard.press('Control+Enter')
    expect((await run<Next>({ operation: 'next', captureId: 's1' })).result!.target).toMatchObject({ tag: 'em', text: 'Nested note in a' })
    await run({ operation: 'cancel', captureId: 's1' })

    expect(await run<{ state: string }>({ operation: 'reveal', target: share.target })).toEqual({ state: 'matched' })
    expect(await page.locator('[data-harness-annotation-overlay]').count()).toBe(1)
  }, 60_000)

  it('captures text inside and across shadow roots, and refuses selections over a field', async (context) => {
    if (!browser) context.skip()
    await feed()
    const body = (await page.locator('#a p.body').boundingBox())!
    await run({ operation: 'begin', kind: 'text', captureId: 't1' })
    await drag({ x: body.x + 1, y: body.y + body.height / 2 }, { x: body.x + body.width - 2, y: body.y + body.height / 2 })
    const inside = await run<{ target: Target }>({ operation: 'capture', captureId: 't1' })
    expect(inside.target).toMatchObject({ kind: 'text', tree: 'composed' })
    expect(inside.target.exact).toMatch(/^Body of post a with a quick fox/)
    expect(validateTarget(inside.target)).toEqual(inside.target)
    expect(await run<{ state: string }>({ operation: 'reveal', target: inside.target })).toEqual({ state: 'matched' })
    expect(await page.locator('[data-harness-annotation-overlay] div').count()).toBeGreaterThan(0)

    // From light text into a component.
    const heading = (await page.locator('h1').boundingBox())!
    const title = (await page.locator('#a span[slot=title]').boundingBox())!
    await run({ operation: 'begin', kind: 'text', captureId: 't2' })
    await drag({ x: heading.x + 1, y: heading.y + heading.height / 2 }, { x: title.x + title.width - 2, y: title.y + title.height / 2 })
    const across = await run<{ target: Target }>({ operation: 'capture', captureId: 't2' })
    expect(across.target.exact).toBe('Feed First post title')
    expect(await run<{ state: string }>({ operation: 'resolve', target: across.target })).toEqual({ state: 'matched' })

    // Across the password field inside post a: refused, not captured partially.
    const after = (await page.locator('#a p.after').boundingBox())!
    await run({ operation: 'begin', kind: 'text', captureId: 't3' })
    await drag({ x: body.x + 1, y: body.y + body.height / 2 }, { x: after.x + after.width - 2, y: after.y + after.height / 2 })
    expect(await run({ operation: 'capture', captureId: 't3' })).toBeNull()
    await run({ operation: 'cancel', captureId: 't3' })
  }, 60_000)

  it('explains what it refuses: fields and closed components', async (context) => {
    if (!browser) context.skip()
    await feed()
    await run({ operation: 'begin', kind: 'inspect', captureId: 'r1' })
    const hint = async (): Promise<string> => page.evaluate(() => {
      const host = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]')
      return host?.shadowRoot?.querySelector('.chip.refused')?.textContent ?? ''
    })
    await page.locator('#a input').hover()
    await page.mouse.move(...(await page.locator('#a input').boundingBox().then(box => [box!.x + 3, box!.y + 3] as const)))
    await page.waitForTimeout(80)
    expect(await hint()).toMatch(/Form fields and private content/)
    await page.locator('#locked').hover()
    await page.waitForTimeout(80)
    expect(await hint()).toMatch(/contents are private/)
    // Clicking either opens nothing.
    await page.locator('#locked').click()
    await page.keyboard.type('nope')
    await page.keyboard.press('Control+Enter')
    expect((await run<Next>({ operation: 'next', captureId: 'r1' })).result).toBeNull()
    await run({ operation: 'cancel', captureId: 'r1' })
  }, 60_000)

  it('keeps notes saved before composed support exactly as they were', async (context) => {
    if (!browser) context.skip()
    await page.setContent('<main><h1>Title</h1><p id="p">The quick brown fox jumps.</p><p>Another fox here.</p><button aria-label="Save draft">Save</button></main>')
    const select = async (): Promise<void> => {
      await page.evaluate(() => {
        const node = (globalThis as any).document.getElementById('p').firstChild
        const range = (globalThis as any).document.createRange()
        range.setStart(node, 4)
        range.setEnd(node, 15)
        const selection = (globalThis as any).getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
      })
    }
    await run({ operation: 'begin', kind: 'text', captureId: 'l1' })
    await select()
    const composed = (await run<{ target: Target }>({ operation: 'capture', captureId: 'l1' })).target
    // Without getComposedRanges the helper falls back to the document-only capture.
    await page.evaluate(() => { delete (globalThis as any).Selection.prototype.getComposedRanges })
    await run({ operation: 'begin', kind: 'text', captureId: 'l2' })
    await select()
    const legacy = (await run<{ target: Target }>({ operation: 'capture', captureId: 'l2' })).target
    expect(legacy.tree).toBeUndefined()
    // On a page without components both walks read the same text, so positions and context agree.
    const { tree, ...rest } = composed
    expect(tree).toBe('composed')
    expect(rest).toEqual(legacy)
    expect(await run<{ state: string }>({ operation: 'resolve', target: legacy })).toEqual({ state: 'matched' })
    expect(await run<{ state: string }>({ operation: 'resolve', target: { kind: 'element', tag: 'button', role: 'button', name: 'Save draft', text: 'Save', context: '', selector: 'button' } })).toEqual({ state: 'matched' })
    expect(() => validateTarget({ ...legacy, tree: 'flat' })).toThrow()
  }, 60_000)
})

describe('Annotate live: alternatives in the toolbar', () => {
  const VARIANTS = '<main><h1>Title</h1><div id="hero" data-annotate-variants><div data-annotate-variant="1">One</div><div data-annotate-variant="2" hidden>Two</div><div data-annotate-variant="3" hidden>Three</div></div></main>'
  type Next = { active: boolean; command?: { kind: string; alternatives?: boolean; variant?: number } | null }
  const openRoot = async () => {
    await page.evaluate(() => {
      const native = ((globalThis as any).nativeAttachShadow ??= (globalThis as any).Element.prototype.attachShadow)
      ;(globalThis as any).Element.prototype.attachShadow = function (init: { mode: string }) { return native.call(this, { ...init, mode: 'open' }) }
    })
  }
  const click = (action: string) => page.evaluate((name) => {
    const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
    root.querySelector(`[data-bar-action="${name}"]`).click()
  }, action)
  const visible = () => page.evaluate(() => [...(globalThis as any).document.querySelectorAll('[data-annotate-variant]')].filter((node: any) => !node.hidden && node.style.display !== 'none').map((node: any) => node.textContent))
  const bar = () => page.evaluate(() => {
    const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
    const shown = (selector: string) => (globalThis as any).getComputedStyle(root.querySelector(selector)).display !== 'none'
    return { steer: shown('.steer-group'), variants: shown('.variants-group'), pressed: [1, 2, 3].map(n => root.querySelector(`[data-bar-action="variant-${n}"]`).getAttribute('aria-pressed')), alt: root.querySelector('[data-bar-action="toggle-alternatives"]').getAttribute('aria-pressed') }
  })

  it('sends the three-options choice with the batch, once', async (context) => {
    if (!browser) context.skip()
    await page.setContent(VARIANTS)
    await openRoot()
    await run({ operation: 'begin', kind: 'inspect', captureId: 'alt1', pickActive: false, sync: { queued: [{ id: 'n1', label: 'x', body: 'Bolder', url: 'about:blank', target: { kind: 'page' } }] } })
    expect((await bar()).alt).toBe('false')
    await click('toggle-alternatives')
    expect((await bar()).alt).toBe('true')
    await click('send-batch')
    expect((await run<Next>({ operation: 'next', captureId: 'alt1' })).command).toMatchObject({ kind: 'sendBatch', alternatives: true })
    // It applies to one batch: the next send is a plain fix again.
    expect((await bar()).alt).toBe('false')
  })

  it('shows one variant at a time in the page, by button and by keyboard, and sends nothing until Use this', async (context) => {
    if (!browser) context.skip()
    await page.setContent(VARIANTS)
    await openRoot()
    await run({ operation: 'begin', kind: 'inspect', captureId: 'alt2', pickActive: false, sync: { queued: [], variants: { batchId: 'b1', count: 3 } } })
    expect(await bar()).toMatchObject({ steer: false, variants: true, pressed: ['true', 'false', 'false'] })
    expect(await visible()).toEqual(['One'])
    await click('variant-2')
    expect(await visible()).toEqual(['Two'])
    await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      root.querySelector('.variants-group').dispatchEvent(new (globalThis as any).KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(await visible()).toEqual(['Three'])
    expect((await bar()).pressed).toEqual(['false', 'false', 'true'])
    expect((await run<Next>({ operation: 'next', captureId: 'alt2' })).command ?? null).toBeNull()
    await click('variant-accept')
    expect((await run<Next>({ operation: 'next', captureId: 'alt2' })).command).toMatchObject({ kind: 'variantAccept', variant: 3 })
    expect((await bar()).variants).toBe(false)
  })

  it('keeps the chosen variant showing when the app re-renders its own markup', async (context) => {
    if (!browser) context.skip()
    await page.setContent(VARIANTS)
    await openRoot()
    await run({ operation: 'begin', kind: 'inspect', captureId: 'alt3', pickActive: false, sync: { queued: [], variants: { batchId: 'b1', count: 3 } } })
    await click('variant-2')
    // A hot reload puts the original markup back; the next toolbar sync re-applies the person's choice.
    await page.evaluate(() => { (globalThis as any).document.getElementById('hero').outerHTML = '<div id="hero" data-annotate-variants><div data-annotate-variant="1">One</div><div data-annotate-variant="2">Two</div><div data-annotate-variant="3">Three</div></div>' })
    await run({ operation: 'sync', sync: { variants: { batchId: 'b1', count: 3 } } })
    expect(await visible()).toEqual(['Two'])
  })

  it('stays usable on a narrow screen', async (context) => {
    if (!browser) context.skip()
    await page.setViewportSize({ width: 360, height: 640 })
    await page.setContent(VARIANTS)
    await openRoot()
    await run({ operation: 'begin', kind: 'inspect', captureId: 'alt4', pickActive: false, sync: { queued: [], variants: { batchId: 'b1', count: 3 } } })
    const box = await page.evaluate(() => {
      const root = (globalThis as any).document.querySelector('[data-harness-annotation-overlay]').shadowRoot
      const rect = root.querySelector('.bar').getBoundingClientRect()
      const accept = root.querySelector('[data-bar-action="variant-accept"]').getBoundingClientRect()
      return { left: rect.left, right: rect.right, width: (globalThis as any).innerWidth, acceptRight: accept.right, acceptLeft: accept.left }
    })
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(box.width)
    expect(box.acceptLeft).toBeGreaterThanOrEqual(0)
    expect(box.acceptRight).toBeLessThanOrEqual(box.width)
    await page.setViewportSize({ width: 1280, height: 720 })
  })
})

