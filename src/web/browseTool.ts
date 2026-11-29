// Compact Tier 2 background browser tool (`web_browse`). Runs in an isolated, zero-login headless
// context powered by Obscura (with automatic Chromium fallback), leaving the person's visible
// Tier 3 browser tabs and saved sign-ins untouched.
import { SNAPSHOT_CHARS, SNAPSHOT_LINES } from '../browser/contracts'
import type { ToolResult, ToolSpec } from '../tools/types'
import { SENSITIVE_FIELD } from '../world/actions'
import { untrusted } from '../world/untrusted'
import type { HeadlessEngine, HeadlessEngineChoice, HeadlessTab } from './headless'
import { htmlToMarkdown } from './markdown'
import { PAGE_CHARS } from './tools'

const PLAN_SAFE_ACTIONS = new Set(['open', 'read', 'snapshot', 'screenshot', 'scroll', 'wait', 'close'])

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const engineChoice = (value: unknown): HeadlessEngineChoice => (value === 'obscura' || value === 'chromium' ? value : 'auto')
const message = (error: unknown): string => (error instanceof Error ? error.message.split('\n')[0] : String(error))

function ensureFreshRef(tab: HeadlessTab, ref: string): string {
  if (!ref) throw new Error('Give the ref of the element from the latest snapshot (such as e3).')
  if (tab.refsGeneration !== tab.generation) {
    throw new Error('The page changed since its last snapshot. Call web_browse with action "snapshot" again and use a ref from it.')
  }
  const line = tab.refs.get(ref)
  if (!line) throw new Error(`There is no ref ${ref} in the latest snapshot. Call web_browse with action "snapshot" first.`)
  return line
}

async function assertNotSensitive(tab: HeadlessTab, ref: string, line: string): Promise<void> {
  const info = await tab.elementInfo(ref)
  const type = info.type.toLowerCase()
  const clues = [line, info.name, info.id, info.autocomplete, info.ariaLabel, info.placeholder].join(' ')
  if (type === 'password' || SENSITIVE_FIELD.test(clues)) {
    throw new Error('Refused: password, payment card, and one-time-code fields cannot be filled in web_browse. Use browser_* for pages that need the person\'s sign-in.')
  }
}

export function browseTool(engine: HeadlessEngine, sessionKey: string): ToolSpec {
  return {
    name: 'web_browse',
    label: 'Browse in background',
    planModeSafe: (input) => PLAN_SAFE_ACTIONS.has(text(input.action)),
    description: [
      'Fast isolated headless browser (Tier 2) backed by Obscura with automatic Chromium fallback.',
      'Use for JavaScript-heavy public pages, local dev checks (when private addresses are allowed), and quick headless screenshots without touching the person\'s visible browser tabs.',
      'Has no saved passwords or cookies: use browser_* (Tier 3) when a site needs the person\'s login or an already-open tab.',
      'Pass `url` directly with `read`, `snapshot`, or `screenshot` to open and inspect in one call.'
    ].join(' '),
    parameters: (Type) => Type.Unsafe({
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['open', 'read', 'snapshot', 'screenshot', 'click', 'type', 'press', 'scroll', 'wait', 'eval', 'close'],
          description: 'The operation to perform in the isolated background browser.'
        },
        url: { type: 'string', minLength: 1, maxLength: 2000, description: 'Web address to open. Can be paired directly with open, read, snapshot, or screenshot.' },
        ref: { type: 'string', minLength: 1, description: 'Element ref from the latest snapshot (such as e12) for click, type, scroll, or element screenshot.' },
        text: { type: 'string', maxLength: 20_000, description: 'Text to type (action=type) or text to wait for (action=wait).' },
        submit: { type: 'boolean', description: 'Press Enter after typing (action=type).' },
        key: { type: 'string', minLength: 1, maxLength: 60, description: 'Key to press (action=press), e.g. Enter, Escape, Tab.' },
        direction: { type: 'string', enum: ['up', 'down'], description: 'Scroll direction (action=scroll).' },
        ms: { type: 'integer', minimum: 100, maximum: 10_000, description: 'Milliseconds to wait (action=wait).' },
        offset: { type: 'integer', minimum: 0, description: 'Character offset for reading long pages (action=read).' },
        depth: { type: 'integer', minimum: 1, maximum: 40, description: 'Max tree depth (action=snapshot).' },
        expression: { type: 'string', minLength: 1, maxLength: 4000, description: 'JavaScript expression to evaluate in the isolated page (action=eval).' },
        engine: { type: 'string', enum: ['auto', 'obscura', 'chromium'], description: 'Headless engine: auto (default: fast Obscura with Chromium fallback), obscura, or chromium (full Blink layout).' },
        session: { type: 'string', minLength: 1, maxLength: 40, description: 'Optional named background tab within this session. Defaults to "default".' }
      }
    }),
    execute: async (input): Promise<string | ToolResult> => {
      const action = text(input.action)
      const tabName = text(input.session).trim() || 'default'
      const preferred = engineChoice(input.engine)
      const url = text(input.url).trim()

      try {
        if (action === 'close') {
          const closed = await engine.closeTab(sessionKey, tabName)
          return closed ? `Closed background tab "${tabName}".` : `Background tab "${tabName}" is not open.`
        }

        let tab = await engine.tabFor(sessionKey, tabName, preferred)
        const navigateIfGiven = async (): Promise<void> => {
          if (!url) return
          try {
            await tab.goto(url)
          } catch (error) {
            if (preferred === 'auto' && tab.engine === 'obscura') {
              tab = await engine.replaceWithChromium(sessionKey, tabName)
              await tab.goto(url)
            } else {
              throw error
            }
          }
        }

        if (action === 'open') {
          if (!url) return 'Give `url` to open.'
          await navigateIfGiven()
          return untrusted(`Background tab "${tabName}" (${tab.engine}): ${tab.url()}${await tab.title() ? ` — ${await tab.title()}` : ''}\nCall web_browse with action "read", "snapshot", or "screenshot" next.`)
        }

        if (action === 'read') {
          await navigateIfGiven()
          let html = await tab.content()
          let parsed = htmlToMarkdown(html)
          // If Obscura returned empty text on a complex SPA in auto mode, retry once on headless Chromium.
          if (!parsed.text.trim() && preferred === 'auto' && tab.engine === 'obscura' && (url || tab.url().startsWith('http'))) {
            const targetUrl = url || tab.url()
            tab = await engine.replaceWithChromium(sessionKey, tabName)
            await tab.goto(targetUrl)
            html = await tab.content()
            parsed = htmlToMarkdown(html)
          }
          const offset = Math.max(0, Math.floor(Number(input.offset)) || 0)
          const end = Math.min(parsed.text.length, offset + PAGE_CHARS)
          const more = end < parsed.text.length ? `\n\n(More: call web_browse with action "read" and offset ${end}.)` : ''
          return untrusted(`Background tab "${tabName}" (${tab.engine}): ${tab.url()}${parsed.title ? ` — ${parsed.title}` : ''}\nCharacters ${offset}–${end} of ${parsed.text.length}\n\n${parsed.text.slice(offset, end)}${more}`)
        }

        if (action === 'snapshot') {
          await navigateIfGiven()
          const depth = Number(input.depth)
          const snap = await tab.snapshot(Number.isInteger(depth) && depth > 0 ? depth : undefined)
          const lines = snap.tree.split('\n')
          let shown = lines.slice(0, SNAPSHOT_LINES).join('\n')
          const cut = lines.length > SNAPSHOT_LINES || shown.length > SNAPSHOT_CHARS
          if (shown.length > SNAPSHOT_CHARS) shown = shown.slice(0, SNAPSHOT_CHARS)
          return untrusted(`Background tab "${tabName}" (${tab.engine}): ${snap.url}${snap.title ? ` — ${snap.title}` : ''}\n\n${shown}${cut ? `\n\n(Snapshot cut at ${SNAPSHOT_LINES} lines. Pass a smaller depth or use action "read".)` : ''}`)
        }

        if (action === 'screenshot') {
          await navigateIfGiven()
          const ref = text(input.ref).trim() || undefined
          let shot: Buffer
          try {
            shot = await tab.screenshot(ref)
          } catch (error) {
            if (preferred === 'auto' && tab.engine === 'obscura' && (url || tab.url().startsWith('http'))) {
              const targetUrl = url || tab.url()
              tab = await engine.replaceWithChromium(sessionKey, tabName)
              await tab.goto(targetUrl)
              shot = await tab.screenshot()
            } else {
              throw error
            }
          }
          if (!shot.length) throw new Error('The background page screenshot was empty.')
          return {
            text: untrusted(`Screenshot of background tab "${tabName}" (${tab.engine}): ${tab.url()}`),
            image: { data: shot.toString('base64'), mimeType: 'image/jpeg' }
          }
        }

        if (action === 'click') {
          const ref = text(input.ref).trim()
          ensureFreshRef(tab, ref)
          await tab.click(ref)
          return untrusted(`Clicked ${ref} in background tab "${tabName}" (${tab.engine}): ${tab.url()}\nTake a fresh snapshot or read to inspect the result.`)
        }

        if (action === 'type') {
          const ref = text(input.ref).trim()
          const line = ensureFreshRef(tab, ref)
          await assertNotSensitive(tab, ref, line)
          await tab.type(ref, text(input.text), input.submit === true)
          return untrusted(`Typed into ${ref} in background tab "${tabName}" (${tab.engine}): ${tab.url()}`)
        }

        if (action === 'press') {
          const key = text(input.key).trim()
          if (!key) return 'Give `key` to press.'
          await tab.press(key)
          return untrusted(`Pressed ${key} in background tab "${tabName}" (${tab.engine}): ${tab.url()}`)
        }

        if (action === 'scroll') {
          const direction = input.direction === 'up' ? 'up' : 'down'
          const ref = text(input.ref).trim() || undefined
          if (ref) ensureFreshRef(tab, ref)
          await tab.scroll(direction, ref)
          return untrusted(`Scrolled ${ref ? `to ${ref}` : direction} in background tab "${tabName}" (${tab.engine}): ${tab.url()}`)
        }

        if (action === 'wait') {
          await tab.wait({ text: text(input.text).trim() || undefined, ms: Number(input.ms) || undefined })
          return untrusted(`Waited on background tab "${tabName}" (${tab.engine}): ${tab.url()}`)
        }

        if (action === 'eval') {
          const expression = text(input.expression).trim()
          if (!expression) return 'Give `expression` to evaluate.'
          const value = await tab.evaluate(expression)
          const formatted = typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value)
          return untrusted(`Evaluated in background tab "${tabName}" (${tab.engine}): ${tab.url()}\n\n${formatted.slice(0, PAGE_CHARS)}`)
        }

        return `Unknown web_browse action: ${action}`
      } catch (error) {
        return `web_browse failed: ${message(error)}`
      }
    }
  }
}
