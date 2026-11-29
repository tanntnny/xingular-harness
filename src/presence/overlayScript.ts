// The in-page presence overlay, the one script every browser backend shows: the isolated browser
// adds it to each page, the Brave extension ships it as `presence.js`, and a host's browser
// receives it through the `presence.install` operation. It draws a blue edge glow, an "Agent is
// browsing" pill, an agent cursor that glides to the element acted on, a highlight box around that
// element, a click ripple, a typing shimmer, a scroll chevron and a navigation sweep.
//
// It reads nothing of the page, takes no input (pointer-events: none) and is hidden from the
// accessibility tree. It sits on the document element, outside <body>, in a closed shadow root,
// so neither a snapshot nor the page text includes it, and it fades by itself after the agent's
// last action. Motion is CSS plus timers only (no animation-frame callbacks), so a page's
// Content-Security-Policy does not stop it and a hidden window does not stall it. Kept as plain
// ES2018 source text: it is never bundled, so no build step can rewrite it.
import { PRESENCE_BLUE, presenceRgba } from './palette'

/** Bumped whenever the script changes, so a page or host holding an older one replaces it. */
export const PRESENCE_VERSION = '1'

/** The symbol the overlay's API hangs on: `window[Symbol.for(PRESENCE_KEY)]`. */
export const PRESENCE_KEY = 'xagent.presence'

const BLUE = PRESENCE_BLUE
const glow = (alpha: number): string => presenceRgba(BLUE[600], alpha)

const CSS = `
:host { all: initial; }
.layer { --b9: ${BLUE[900]}; --b7: ${BLUE[700]}; --b6: ${BLUE[600]}; --b4: ${BLUE[400]}; --b3: ${BLUE[300]}; --b1: ${BLUE[100]};
  position: fixed; inset: 0; opacity: 0; transition: opacity 400ms ease; pointer-events: none;
  font: 500 11px/1.2 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
.layer.on { opacity: 1; }
.edge { position: absolute; inset: 0; box-shadow: inset 0 0 0 2px ${glow(0.55)}, inset 0 0 28px 6px ${glow(0.28)}, inset 0 0 90px 10px ${glow(0.1)}; animation: glow 2.6s ease-in-out infinite; }
.sweep { position: absolute; top: 0; left: 0; height: 3px; width: 100%; transform-origin: 0 50%; transform: scaleX(0); opacity: 0;
  background: linear-gradient(90deg, transparent, var(--b4), var(--b1), var(--b4), transparent); box-shadow: 0 0 12px ${glow(0.7)}; }
.sweep.go { animation: sweep 900ms cubic-bezier(0.3, 0.7, 0.2, 1) forwards; }
.pill { position: absolute; top: 10px; left: 50%; transform: translateX(-50%); display: flex; align-items: center; gap: 6px; padding: 4px 10px;
  border-radius: 999px; color: #fff; background: ${presenceRgba(BLUE[900], 0.92)}; box-shadow: 0 0 0 1px ${glow(0.5)}, 0 2px 14px ${glow(0.45)}; white-space: nowrap; }
.dot { width: 6px; height: 6px; border-radius: 50%; background: var(--b3); box-shadow: 0 0 6px var(--b4); animation: dot 1.4s ease-in-out infinite; }
.focus { position: absolute; left: 0; top: 0; width: 0; height: 0; border-radius: 6px; opacity: 0;
  border: 1.5px solid var(--b4); background: ${glow(0.08)}; box-shadow: 0 0 0 3px ${glow(0.16)}, 0 0 18px 2px ${glow(0.35)};
  transition: transform 300ms cubic-bezier(0.22, 0.8, 0.3, 1), width 300ms cubic-bezier(0.22, 0.8, 0.3, 1), height 300ms cubic-bezier(0.22, 0.8, 0.3, 1), opacity 250ms ease; }
.focus.on { opacity: 1; }
.focus .bar { position: absolute; left: 4px; right: 4px; bottom: -1px; height: 2px; border-radius: 2px; opacity: 0;
  background: linear-gradient(90deg, var(--b6), var(--b1), var(--b6)); background-size: 200% 100%; }
.focus.typing .bar { opacity: 1; animation: shimmer 900ms linear infinite; }
.cursor { position: absolute; left: 0; top: 0; opacity: 0; transition: transform 300ms cubic-bezier(0.22, 0.8, 0.3, 1), opacity 200ms ease; will-change: transform; }
.cursor.seen { opacity: 1; }
.arrow { display: block; width: 20px; height: 22px; filter: drop-shadow(0 0 4px ${glow(0.65)}) drop-shadow(0 1px 2px rgba(0, 0, 0, 0.4)); }
.tag { position: absolute; left: 16px; top: 18px; padding: 2px 7px; border-radius: 6px; color: #fff; background: var(--b6); white-space: nowrap; box-shadow: 0 0 10px ${glow(0.5)}; max-width: 260px; overflow: hidden; text-overflow: ellipsis; }
.tag:empty { display: none; }
.ripple { position: absolute; width: 38px; height: 38px; margin: -19px 0 0 -19px; border-radius: 50%; border: 2px solid var(--b6); background: ${glow(0.18)}; box-shadow: 0 0 16px ${glow(0.5)}; animation: ripple 600ms ease-out forwards; }
.ripple.soft { width: 26px; height: 26px; margin: -13px 0 0 -13px; }
.chevron { position: absolute; width: 22px; height: 22px; margin: -11px 0 0 -11px; color: var(--b4); filter: drop-shadow(0 0 5px ${glow(0.7)}); animation: chevron 700ms ease-out forwards; }
.chevron.up { --dir: -1; } .chevron.down { --dir: 1; }
@keyframes glow { 0%, 100% { opacity: 0.7; } 50% { opacity: 1; } }
@keyframes dot { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
@keyframes ripple { from { transform: scale(0.3); opacity: 1; } to { transform: scale(1.6); opacity: 0; } }
@keyframes shimmer { from { background-position: 200% 0; } to { background-position: 0 0; } }
@keyframes sweep { 0% { transform: scaleX(0); opacity: 1; } 70% { transform: scaleX(1); opacity: 1; } 100% { transform: scaleX(1); opacity: 0; } }
@keyframes chevron { from { transform: translateY(0); opacity: 1; } to { transform: translateY(calc(var(--dir, 1) * 18px)); opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .edge, .dot, .ripple, .focus.typing .bar, .sweep.go, .chevron { animation: none; }
  .layer, .cursor, .focus { transition: none; }
  .ripple, .chevron { display: none; }
}
@media (forced-colors: active) {
  .edge { box-shadow: inset 0 0 0 2px Highlight; }
  .focus { border-color: Highlight; box-shadow: none; }
  .pill, .tag { color: HighlightText; background: Highlight; }
}
`

const source = (pulse: boolean): string => `;(() => {
  const PULSE = ${pulse}
  const KEY = Symbol.for(${JSON.stringify(PRESENCE_KEY)})
  const VERSION = ${JSON.stringify(PRESENCE_VERSION)}
  const existing = window[KEY]
  if (existing && existing.version === VERSION) { if (PULSE) existing.pulse(); return }
  if (existing && typeof existing.destroy === 'function') existing.destroy()

  const TTL = 6000
  const GLIDE = 300
  const HOLD = 1600
  const LABELS = { click: 'Clicking', type: 'Typing', select: 'Choosing', press: 'Pressing a key', scroll: 'Scrolling', navigate: 'Opening', toggle: 'Toggling', focus: 'Looking' }
  const CSS = ${JSON.stringify(CSS)}

  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.setAttribute('data-agent-presence', VERSION)
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;'
  const root = host.attachShadow({ mode: 'closed' })
  try {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(CSS)
    root.adoptedStyleSheets = [sheet]
  } catch (error) {
    const style = document.createElement('style')
    style.textContent = CSS
    root.append(style)
  }

  const part = (className, text) => {
    const node = document.createElement('div')
    node.className = className
    if (text) node.textContent = text
    return node
  }
  const svg = (className, viewBox, d, fill, stroke) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    node.setAttribute('class', className)
    node.setAttribute('viewBox', viewBox)
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    path.setAttribute('fill', fill)
    if (stroke) {
      path.setAttribute('stroke', stroke)
      path.setAttribute('stroke-width', '1.4')
      path.setAttribute('stroke-linejoin', 'round')
    }
    node.append(path)
    return node
  }

  const layer = part('layer')
  const sweep = part('sweep')
  const pill = part('pill')
  pill.append(part('dot'), document.createTextNode('Agent is browsing'))
  const focus = part('focus')
  focus.append(part('bar'))
  const cursor = part('cursor')
  const tag = part('tag')
  cursor.append(svg('arrow', '0 0 20 22', 'M2 1 L2 17 L6.5 13 L9.5 20 L12.5 18.8 L9.6 12.2 L15.5 12 Z', ${JSON.stringify(BLUE[600])}, '#fff'), tag)
  layer.append(part('edge'), sweep, focus, pill, cursor)
  root.append(layer)

  let timer = 0
  let focusTimer = 0
  let placed = false
  const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch (error) { return false } }
  const attach = () => { if (!host.isConnected && document.documentElement) document.documentElement.appendChild(host) }
  const fade = () => { layer.classList.remove('on'); cursor.classList.remove('seen'); focus.classList.remove('on', 'typing') }
  const move = (x, y) => { cursor.style.transform = 'translate(' + Math.round(x) + 'px, ' + Math.round(y) + 'px)' }
  const rectOf = (target) => {
    if (target && typeof target.getBoundingClientRect === 'function') return target.getBoundingClientRect()
    if (target && [target.x, target.y, target.width, target.height].every(Number.isFinite)) return { left: target.x, top: target.y, width: target.width, height: target.height }
    return null
  }
  const flash = (node, x, y, ms) => {
    node.style.left = Math.round(x) + 'px'
    node.style.top = Math.round(y) + 'px'
    layer.append(node)
    setTimeout(() => node.remove(), ms)
  }
  const label = (kind, text) => {
    const verb = LABELS[kind] || ''
    const name = typeof text === 'string' ? text.replace(/\\s+/g, ' ').trim().slice(0, 60) : ''
    return name ? verb + ' ' + name : verb
  }

  const api = {
    version: VERSION,
    /** The agent is working in this tab: show the layer and keep it a while longer. */
    pulse(ttl) {
      attach()
      layer.classList.add('on')
      clearTimeout(timer)
      timer = setTimeout(fade, Number(ttl) > 0 ? Number(ttl) : TTL)
    },
    /** Say what the cursor is doing without moving it. */
    note(kind, text) {
      tag.textContent = label(kind, text)
      if (placed) cursor.classList.add('seen')
      api.pulse()
    },
    /** A page is opening: a sweep along the top edge. */
    navigate() {
      api.pulse()
      sweep.classList.remove('go')
      void sweep.offsetWidth
      sweep.classList.add('go')
    },
    /** Glide the cursor to an element (or a viewport rectangle), outline it, and resolve when it has arrived. */
    point(target, kind, text) {
      api.pulse()
      const rect = rectOf(target)
      if (!rect) { api.note(kind, text); return Promise.resolve() }
      const x = Math.max(8, Math.min(innerWidth - 24, rect.left + Math.min(rect.width / 2, 120)))
      const y = Math.max(8, Math.min(innerHeight - 24, rect.top + Math.min(rect.height / 2, 24)))
      tag.textContent = label(kind, text)
      if (!placed) {
        // The first time, the cursor comes in from the upper right rather than the corner of the screen.
        cursor.style.transition = 'none'
        move(innerWidth * 0.7, innerHeight * 0.18)
        void cursor.offsetWidth
        cursor.style.transition = ''
        placed = true
      }
      cursor.classList.add('seen')
      move(x, y)
      const pad = 4
      focus.style.transform = 'translate(' + Math.round(rect.left - pad) + 'px, ' + Math.round(rect.top - pad) + 'px)'
      focus.style.width = Math.max(8, Math.round(rect.width + pad * 2)) + 'px'
      focus.style.height = Math.max(8, Math.round(rect.height + pad * 2)) + 'px'
      focus.classList.add('on')
      focus.classList.toggle('typing', kind === 'type')
      clearTimeout(focusTimer)
      focusTimer = setTimeout(() => focus.classList.remove('on', 'typing'), HOLD + (kind === 'type' ? 1200 : 0))
      return new Promise(resolve => setTimeout(() => {
        if (kind === 'click' || kind === 'toggle') flash(part('ripple'), x, y, 700)
        else if (kind === 'select' || kind === 'press') flash(part('ripple soft'), x, y, 700)
        else if (kind === 'scroll') {
          const down = !/\\bup\\b/i.test(String(text || ''))
          flash(svg('chevron ' + (down ? 'down' : 'up'), '0 0 24 24', down ? 'M5 8 L12 15 L19 8' : 'M5 16 L12 9 L19 16', 'none', 'currentColor'), x, y + (down ? 18 : -18), 800)
        }
        resolve()
      }, reduced() ? 0 : GLIDE))
    },
    /** Keep the layer out of a page picture. */
    hide() { host.style.visibility = 'hidden' },
    show() { host.style.visibility = '' },
    clear() { clearTimeout(timer); clearTimeout(focusTimer); fade() },
    destroy() { api.clear(); host.remove(); try { delete window[KEY] } catch (error) {} }
  }
  Object.defineProperty(window, KEY, { value: api, configurable: true })
  if (PULSE) api.pulse()
})();
`

/** The overlay's source text, ready to run in a page before each agent action: it shows the layer at once. */
export const PRESENCE_SCRIPT: string = source(true)

/** The same overlay, installed without showing anything until the agent acts (a page the person opened). */
export const PRESENCE_QUIET_SCRIPT: string = source(false)

/** An expression that calls one overlay method if the overlay is there, and never throws. */
export function presenceCall(method: 'hide' | 'show' | 'clear' | 'navigate' | 'pulse'): string {
  return `(() => { try { const api = window[Symbol.for(${JSON.stringify(PRESENCE_KEY)})]; if (api) api.${method}() } catch (error) {} return true })()`
}
