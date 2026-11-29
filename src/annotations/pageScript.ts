// The page helper both front ends run inside a web page to capture and reveal note targets: the
// Harness's own headed browser and a host's web view (PROP-0017). It is plain DOM code with a pull
// model: the front end calls it with one operation (`identity`, `begin`, `capture`, `next`, `toast`,
// `cancel`, `resolve`, `reveal`) and reads the JSON it returns. `begin` with kind `inspect` turns on
// the inspector (PROP-0018): hover outlines, a click or a text drag opens a comment popover, and
// each submitted comment waits for `next`. The page never calls out. Everything it
// returns is page-controlled data, never authentication; the caller validates it before saving.
// No note bodies or host capabilities enter the page.

/** The helper's source. `__ARGS__` is replaced with one JSON operation; the expression evaluates to a JSON string. */
export const PAGE_SCRIPT = String.raw`(() => {
  const args = __ARGS__
  try {
    const key = Symbol.for('xingular.browser.annotations.page.v2')
    if (!globalThis[key]) {
      globalThis[key] = (() => {
        // This fallback also works on non-secure HTTP pages. Neither token is a secret.
        const documentId = globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
          const random = Math.floor(Math.random() * 16)
          return (char === 'x' ? random : (random & 3) | 8).toString(16)
        })
        const excluded = 'script,style,noscript,template,input,textarea,select,option,iframe,object,embed,[contenteditable],[role="textbox"],[hidden],[inert],[aria-hidden="true"],[data-sensitive],[data-private],[data-annotation-overlay],[data-harness-annotation-overlay],[autocomplete*="password"],[autocomplete*="cc-"],[autocomplete*="one-time-code"]'
        const overlays = new WeakSet()
        const cp = value => Array.from(value)
        const norm = value => String(value ?? '').replace(/\s+/gu, ' ').trim()
        const bounded = (value, size) => cp(norm(value)).slice(0, size).join('')
        const validString = (value, size) => typeof value === 'string' && cp(value).length <= size
        let pending = null
        let picked = null
        let listeners = []
        let mark = null
        let overlay = null
        let frame = 0
        let observer = null
        let mutations = null

        const allowed = element => {
          if (!element || element.getRootNode() !== document || element.closest(excluded)) return false
          for (let current = element; current; current = current.parentElement) {
            if (overlays.has(current) || current.shadowRoot) return false
            const style = getComputedStyle(current)
            if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) return false
          }
          return element.getClientRects().length > 0
        }
        const block = element => {
          while (element && element !== document.body) {
            if (!['inline', 'contents', 'inline-block'].includes(getComputedStyle(element).display)) return element
            element = element.parentElement
          }
          return document.body
        }
        // ---- The composed tree: open shadow roots and slotted content, in rendered order. Targets
        // captured with it carry tree:'composed'; older targets keep the document-only rules above
        // and below, so a saved note never changes what it points at. Closed shadow roots stay
        // invisible to script, and frames are never entered.
        const refusedContent = 'input,textarea,select,option,iframe,object,embed,[contenteditable],[role="textbox"],[data-sensitive],[data-private],[autocomplete*="password"],[autocomplete*="cc-"],[autocomplete*="one-time-code"]'
        const tooLarge = () => new Error('This page is too large to anchor safely. Use a page note instead.')
        const composedParent = node => node.assignedSlot ?? node.parentElement ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null)
        const flatChildren = node => {
          if (node instanceof Element && node.shadowRoot) return Array.from(node.shadowRoot.childNodes)
          if (node instanceof HTMLSlotElement) {
            const assigned = node.assignedNodes()
            return assigned.length ? assigned : Array.from(node.childNodes)
          }
          return Array.from(node.childNodes)
        }
        const shown = element => {
          if (overlays.has(element) || element.matches(excluded)) return false
          const style = getComputedStyle(element)
          if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) return false
          return style.display === 'contents' || element.getClientRects().length > 0
        }
        const allowedComposed = element => {
          if (!(element instanceof Element) || !element.isConnected || !element.getClientRects().length) return false
          for (let current = element; current; current = composedParent(current)) if (!shown(current)) return false
          return true
        }
        const rootsOf = node => {
          const roots = []
          for (let root = node?.getRootNode?.(); root instanceof ShadowRoot; root = root.host.getRootNode()) roots.push(root)
          return roots
        }
        const openRoots = () => {
          const roots = []
          const pending = [document]
          let seen = 0
          while (pending.length) {
            for (const element of pending.pop().querySelectorAll('*')) {
              if (++seen > 50000) throw tooLarge()
              if (element.shadowRoot) { roots.push(element.shadowRoot); pending.push(element.shadowRoot) }
            }
          }
          return roots
        }
        const byTagComposed = tag => {
          const found = []
          const pending = [document]
          let seen = 0
          while (pending.length) {
            for (const element of pending.pop().querySelectorAll('*')) {
              if (++seen > 50000) throw tooLarge()
              if (element.localName === tag) found.push(element)
              if (element.shadowRoot) pending.push(element.shadowRoot)
            }
          }
          return found
        }
        const blockComposed = node => {
          let element = composedParent(node)
          while (element && element !== document.body) {
            if (!['inline', 'contents', 'inline-block'].includes(getComputedStyle(element).display)) return element
            element = composedParent(element)
          }
          return document.body
        }
        // The same normalized stream as below, walked over the composed tree. It also records where
        // it passed visible fields or private content, so a selection across one is refused, and
        // where each node starts and ends, so selection boundaries in any tree map to positions.
        const streamComposed = (root = document.body) => {
          const chars = []
          const map = []
          const refused = []
          const spans = new Map()
          if (!root) return { chars, map, refused, spans }
          let texts = 0
          let elements = 0
          let previousBlock
          const append = (char, start, end) => {
            if (/\s/u.test(char)) {
              if (!chars.length) return false
              if (chars.at(-1) === ' ') { map.at(-1).end = end; return false }
              char = ' '
            }
            chars.push(char)
            map.push({ start, end })
            return true
          }
          const closing = Symbol('end of node')
          const stack = [root]
          while (stack.length) {
            const node = stack.pop()
            if (node[closing]) { node[closing].end = chars.length; continue }
            if (node.nodeType === Node.TEXT_NODE) {
              if (++texts > 20000 || chars.length + node.data.length > 250000) throw tooLarge()
              // A component with a closed shadow root shows only the light text it slots; the rest is not rendered.
              const holder = node.parentElement
              if (holder && holder.localName.includes('-') && !holder.shadowRoot) {
                const probe = document.createRange()
                probe.selectNodeContents(node)
                if (!probe.getClientRects().length) continue
              }
              const currentBlock = blockComposed(node)
              if (previousBlock && currentBlock !== previousBlock && chars.length) append(' ', map.at(-1).end, [node, 0])
              previousBlock = currentBlock
              const span = { at: chars.length, starts: [], end: chars.length }
              let offset = 0
              for (const char of node.data) {
                if (append(char, [node, offset], [node, offset + char.length])) span.starts.push(offset)
                offset += char.length
              }
              span.end = chars.length
              spans.set(node, span)
              continue
            }
            if (node.nodeType !== Node.ELEMENT_NODE) continue
            if (++elements > 50000) throw tooLarge()
            if (node !== root && !shown(node)) {
              if (node.matches(refusedContent) && node.getClientRects().length > 0) refused.push(chars.length)
              continue
            }
            const span = { at: chars.length, starts: [], end: chars.length }
            spans.set(node, span)
            stack.push({ [closing]: span })
            const children = flatChildren(node)
            for (let index = children.length - 1; index >= 0; index--) stack.push(children[index])
          }
          if (chars.at(-1) === ' ') { chars.pop(); map.pop() }
          return { chars, map, refused, spans }
        }
        // A boundary point (in any tree) as a stream position: the first character at or after it.
        const positionAt = (data, container, offset) => {
          if (container.nodeType === Node.TEXT_NODE) {
            const span = data.spans.get(container)
            return span ? span.at + span.starts.filter(start => start < offset).length : null
          }
          const children = container.childNodes
          for (let index = offset; index < children.length; index++) {
            const span = data.spans.get(children[index])
            if (span) return span.at
          }
          const own = data.spans.get(container instanceof ShadowRoot ? container.host : container)
          return own ? own.end : null
        }
        const textComposed = element => streamComposed(element).chars.join('')
        // One Range per text node: a Range cannot span shadow trees.
        const segmentsFor = (data, start, end) => {
          const segments = []
          let run = null
          for (let index = start; index < end; index++) {
            const entry = data.map[index]
            if (entry.start[0] !== entry.end[0]) { run = null; continue }
            if (run && run.node === entry.start[0]) { run.range.setEnd(...entry.end); continue }
            const range = document.createRange()
            range.setStart(...entry.start)
            range.setEnd(...entry.end)
            run = { node: entry.start[0], range }
            segments.push(range)
          }
          return segments
        }
        const composedSelectionTarget = () => {
          const selection = getSelection()
          // rangeCount, isCollapsed and getRangeAt see a selection in a shadow root only from the document:
          // WebKit reports no range at all for one that crosses into a component.
          if (!selection || typeof selection.getComposedRanges !== 'function') return null
          const roots = openRoots()
          let ranges
          try { ranges = selection.getComposedRanges({ shadowRoots: roots }) } catch { ranges = selection.getComposedRanges(...roots) }
          const range = ranges?.[0]
          if (!range || range.collapsed) return null
          const data = streamComposed()
          let start = positionAt(data, range.startContainer, range.startOffset)
          let end = positionAt(data, range.endContainer, range.endOffset)
          if (start === null || end === null) return null
          while (data.chars[start] === ' ') start++
          while (end > start && data.chars[end - 1] === ' ') end--
          if (end <= start || end - start > 4000) return null
          // Refuse ranges crossing fields or private content rather than silently capturing partial secrets.
          if (data.refused.some(position => position > start && position < end)) return null
          return {
            target: { kind: 'text', exact: data.chars.slice(start, end).join(''), prefix: data.chars.slice(Math.max(0, start - 128), start).join(''), suffix: data.chars.slice(end, end + 128).join(''), start, end, tree: 'composed' },
            segments: segmentsFor(data, start, end)
          }
        }
        // Positions are normalized Unicode code points. Mapping offsets remain DOM UTF-16.
        const stream = (root = document.body) => {
          const chars = []
          const map = []
          if (!root) return { chars, map }
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
          let node
          let previousBlock
          let visited = 0
          const append = (char, start, end) => {
            if (/\s/u.test(char)) {
              if (!chars.length) return
              if (chars.at(-1) === ' ') { map.at(-1).end = end; return }
              char = ' '
            }
            chars.push(char)
            map.push({ start, end })
          }
          while ((node = walker.nextNode())) {
            if (++visited > 20000 || chars.length + node.data.length > 250000) throw new Error('This page is too large to anchor safely. Use a page note instead.')
            if (!allowed(node.parentElement)) continue
            const currentBlock = block(node.parentElement)
            if (previousBlock && currentBlock !== previousBlock && chars.length) {
              append(' ', map.at(-1).end, [node, 0])
            }
            previousBlock = currentBlock
            let offset = 0
            for (const char of node.data) {
              append(char, [node, offset], [node, offset + char.length])
              offset += char.length
            }
          }
          if (chars.at(-1) === ' ') { chars.pop(); map.pop() }
          return { chars, map }
        }
        const text = element => stream(element).chars.join('')
        const role = element => norm(element.getAttribute('role')) || ({ BUTTON: 'button', A: element.hasAttribute('href') ? 'link' : '', IMG: 'img', SUMMARY: 'button' }[element.tagName] ?? '')
        // composed: read the composed tree (open shadow roots), where ids are scoped to their root.
        const name = (element, composed = false) => {
          const scope = composed ? element.getRootNode() : document
          const labelled = norm(element.getAttribute('aria-labelledby')).split(' ').filter(Boolean).map(id => {
            const label = scope.getElementById?.(id) ?? null
            return composed ? (allowedComposed(label) ? textComposed(label) : '') : (allowed(label) ? text(label) : '')
          }).join(' ')
          return bounded(labelled || element.getAttribute('aria-label') || (element.tagName === 'IMG' ? element.getAttribute('alt') : '') || (composed ? textComposed(element) : text(element)), 200)
        }
        const specificSelector = (selector, tag) => selector.trim().toLowerCase() !== tag.toLowerCase() && ['#', '.', '[', ':', '>', '+', '~'].some(marker => selector.includes(marker))
        const selectorPart = element => {
          const tag = element.localName
          const classes = Array.from(element.classList).slice(0, 3).map(name => '.' + CSS.escape(name)).join('')
          const testId = element.getAttribute('data-testid')
          const identity = element.id ? '#' + CSS.escape(element.id) : tag + (testId ? '[data-testid="' + CSS.escape(testId) + '"]' : '')
          return identity + classes
        }
        const selectorFor = (element, semantic) => {
          const root = element.getRootNode()
          const unique = selector => {
            try {
              const matches = root.querySelectorAll(selector)
              return matches.length === 1 && matches[0] === element
            } catch { return false }
          }
          const direct = selectorPart(element)
          if (cp(direct).length <= 500 && unique(direct) && (semantic || specificSelector(direct, element.localName))) return direct
          const path = []
          for (let current = element; current instanceof Element && current.getRootNode() === root; current = current.parentElement) {
            let part = selectorPart(current)
            const siblings = current.parentElement ? Array.from(current.parentElement.children) : Array.from(root.children ?? [])
            const sameTag = siblings.filter(sibling => sibling.localName === current.localName)
            const index = sameTag.indexOf(current)
            if (!specificSelector(part, current.localName) || sameTag.length > 1) part += ':nth-of-type(' + (index + 1) + ')'
            path.unshift(part)
            const candidate = path.join(' > ')
            if (cp(candidate).length <= 500 && specificSelector(candidate, element.localName) && unique(candidate)) return candidate
          }
          const candidate = path.join(' > ')
          return cp(candidate).length <= 500 ? candidate : cp(direct).length <= 500 ? direct : element.localName
        }
        const describe = (element, composed = false) => {
          const elementName = name(element, composed)
          const elementText = bounded(composed ? textComposed(element) : text(element), 500)
          // At the top of a shadow root the context is the component that holds it.
          const parent = composed ? element.parentElement ?? (element.parentNode instanceof ShadowRoot ? element.parentNode.host : null) : element.parentElement
          const context = composed ? (allowedComposed(parent) ? textComposed(parent) : '') : (allowed(parent) ? text(parent) : '')
          return {
            kind: 'element', tag: element.localName, role: bounded(role(element), 80),
            name: elementName, text: elementText, context: bounded(context, 200),
            selector: selectorFor(element, Boolean(elementName || elementText)),
            ...(composed ? { tree: 'composed' } : {})
          }
        }
        const rangeFor = (data, start, end) => {
          const range = document.createRange()
          range.setStart(...data.map[start].start)
          range.setEnd(...data.map[end - 1].end)
          return range
        }
        const selectionTarget = () => {
          const selection = getSelection()
          if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return null
          const range = selection.getRangeAt(0)
          if (range.startContainer.getRootNode() !== document || range.endContainer.getRootNode() !== document) return null
          const data = stream()
          const same = (point, node, offset) => point[0] === node && point[1] === offset
          const indices = data.map.flatMap((entry, index) =>
            range.comparePoint(...entry.end) >= 0 && range.comparePoint(...entry.start) <= 0 &&
            !same(entry.end, range.startContainer, range.startOffset) && !same(entry.start, range.endContainer, range.endOffset) ? [index] : [])
          if (!indices.length) return null
          let start = indices[0]
          let end = indices.at(-1) + 1
          while (data.chars[start] === ' ') start++
          while (data.chars[end - 1] === ' ') end--
          if (end <= start || end - start > 4000) return null
          // Refuse ranges crossing excluded subtrees rather than silently capturing partial secrets.
          const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_ELEMENT)
          let element
          if (range.commonAncestorContainer.nodeType === Node.TEXT_NODE && !allowed(range.commonAncestorContainer.parentElement)) return null
          while ((element = walker.nextNode())) {
            if (!allowed(element) && range.intersectsNode(element)) return null
          }
          return { kind: 'text', exact: data.chars.slice(start, end).join(''), prefix: data.chars.slice(Math.max(0, start - 128), start).join(''), suffix: data.chars.slice(end, end + 128).join(''), start, end }
        }
        const resolve = target => {
          if (!target || typeof target !== 'object') throw new Error('Invalid target')
          if (target.kind === 'page') return { state: 'matched' }
          if ('tree' in target && target.tree !== 'composed') throw new Error('Invalid target tree')
          const composed = target.tree === 'composed'
          if (target.kind === 'text') {
            if (!validString(target.exact, 4000) || !target.exact || norm(target.exact) !== target.exact ||
                !validString(target.prefix, 128) || !validString(target.suffix, 128) ||
                !Number.isSafeInteger(target.start) || !Number.isSafeInteger(target.end) || target.start < 0 || target.end <= target.start) throw new Error('Invalid text target')
            const data = composed ? streamComposed() : stream()
            const quote = cp(target.exact)
            const prefix = cp(target.prefix)
            const suffix = cp(target.suffix)
            const matches = []
            // Do not prefer the stored position: a duplicate there is still ambiguous.
            const content = data.chars.join('')
            let utf16Index = content.indexOf(target.exact)
            let previousUtf16 = 0
            let index = 0
            while (utf16Index >= 0) {
              index += cp(content.slice(previousUtf16, utf16Index)).length
              previousUtf16 = utf16Index
              utf16Index = content.indexOf(target.exact, utf16Index + 1)
              const end = index + quote.length
              if (prefix.length && data.chars.slice(Math.max(0, index - prefix.length), index).join('') !== target.prefix) continue
              if (suffix.length && data.chars.slice(end, end + suffix.length).join('') !== target.suffix) continue
              matches.push([index, end])
              if (matches.length > 1) return { state: 'ambiguous', reason: 'Quote and context match more than once' }
            }
            if (!matches.length) return { state: 'unresolved', reason: 'Quote or context changed or is unavailable' }
            if (!composed) return { state: 'matched', range: rangeFor(data, ...matches[0]) }
            const segments = segmentsFor(data, ...matches[0])
            return segments.length ? { state: 'matched', segments } : { state: 'unresolved', reason: 'Quote or context changed or is unavailable' }
          }
          if (target.kind === 'element') {
            if (!validString(target.tag, 100) || !/^[a-z][a-z0-9-]*$/.test(target.tag) ||
                !validString(target.role, 200) || !validString(target.name, 200) || !validString(target.text, 500) ||
                !validString(target.context, 200) || !validString(target.selector, 500)) throw new Error('Invalid element target')
            const semantic = Boolean(target.name.trim() || target.text.trim())
            const elements = composed ? byTagComposed(target.tag) : document.getElementsByTagName(target.tag)
            if (elements.length > 2000) return { state: 'unresolved', reason: 'Too many element candidates to resolve safely' }
            if (specificSelector(target.selector, target.tag)) {
              let anchored = []
              try {
                anchored = Array.from(elements).filter(composed ? allowedComposed : allowed).filter(element => element.matches(target.selector)).filter(element => {
                  const candidate = describe(element, composed)
                  return candidate.role === target.role && candidate.name === target.name && candidate.text === target.text && (!target.context || candidate.context === target.context)
                })
              } catch { anchored = [] }
              if (anchored.length === 1) return { state: 'matched', element: anchored[0] }
              if (anchored.length > 1 && !semantic) return { state: 'ambiguous', reason: 'The CSS selector matches more than one element' }
            }
            if (!semantic) return { state: 'unresolved', reason: 'No semantic evidence or unique CSS selector' }
            let candidates = Array.from(elements).filter(composed ? allowedComposed : allowed).filter(element => {
              const candidate = describe(element, composed)
              return candidate.role === target.role && candidate.name === target.name && candidate.text === target.text
            })
            if (candidates.length > 1 && target.context) candidates = candidates.filter(element => describe(element, composed).context === target.context)
            if (candidates.length > 1) return { state: 'ambiguous', reason: 'Element semantics are duplicated' }
            if (!candidates.length) return { state: 'unresolved', reason: 'Element semantics changed or are unavailable' }
            return { state: 'matched', element: candidates[0] }
          }
          throw new Error('Unknown target kind')
        }
        // What a pointer event points at: the nearest annotatable element on its composed path, or
        // why there is none. Icons and other decorative parts give way to the control around them.
        const pick = event => {
          for (const node of event.composedPath()) {
            if (node === document.body || node === document.documentElement || node === document || node === window) break
            if (!(node instanceof Element)) continue
            if (node.matches('iframe,object,embed')) return { element: null, refusal: 'Embedded frames can\u2019t be annotated.' }
            if (node.matches(refusedContent)) return { element: null, refusal: 'Form fields and private content can\u2019t be annotated.' }
            if (!allowedComposed(node)) continue
            // A component that shows nothing script can read (a closed shadow root) gives nothing to anchor to.
            if (node.localName.includes('-') && !node.shadowRoot && !norm(node.getAttribute('aria-label')) && !textComposed(node)) {
              return { element: null, refusal: 'This component\u2019s contents are private and can\u2019t be annotated.' }
            }
            return { element: node, refusal: null }
          }
          return { element: null, refusal: null }
        }
        // The current selection as a target: through the composed tree when the browser can say
        // where a selection inside a shadow root is, else by the document-only rules.
        const currentSelection = () => {
          if (typeof getSelection()?.getComposedRanges === 'function') return composedSelectionTarget()
          const target = selectionTarget()
          return target ? { target, range: getSelection().getRangeAt(0).cloneRange() } : null
        }
        const unionRect = rects => {
          const list = rects.filter(rect => rect.width || rect.height)
          if (!list.length) return new DOMRect(0, 0, 0, 0)
          const left = Math.min(...list.map(rect => rect.left))
          const top = Math.min(...list.map(rect => rect.top))
          return new DOMRect(left, top, Math.max(...list.map(rect => rect.right)) - left, Math.max(...list.map(rect => rect.bottom)) - top)
        }
        const segmentRects = segments => segments.flatMap(range => Array.from(range.getClientRects()))
        const listen = (node, type, handler, options = true) => {
          node.addEventListener(type, handler, options)
          listeners.push(() => node.removeEventListener(type, handler, options))
        }
        const clear = () => {
          listeners.forEach(remove => remove())
          listeners = []
          observer?.disconnect()
          observer = null
          mutations?.disconnect()
          mutations = null
          if (frame) clearTimeout(frame)
          frame = 0
          overlay?.remove()
          overlay = null
          mark = null
        }
        const draw = () => {
          frame = 0
          if (!mark) return
          const match = resolve(mark)
          overlay?.remove()
          overlay = null
          if (match.state !== 'matched' || (!match.range && !match.element && !match.segments?.length)) return
          const rects = match.range ? Array.from(match.range.getClientRects()) : match.segments ? segmentRects(match.segments) : [match.element.getBoundingClientRect()]
          // Clip marks to nested scrollports, not just the top-level viewport, including those inside components.
          const anchor = match.element ?? match.range?.commonAncestorContainer ?? match.segments[0].startContainer
          let ancestor = anchor.nodeType === Node.ELEMENT_NODE ? anchor : composedParent(anchor)
          let clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
          if (match.element) ancestor = composedParent(ancestor)
          for (; ancestor; ancestor = composedParent(ancestor)) {
            const style = getComputedStyle(ancestor)
            const rect = ancestor.getBoundingClientRect()
            if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
              clip.left = Math.max(clip.left, rect.left)
              clip.right = Math.min(clip.right, rect.right)
            }
            if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
              clip.top = Math.max(clip.top, rect.top)
              clip.bottom = Math.min(clip.bottom, rect.bottom)
            }
          }
          overlay = document.createElement('div')
          overlays.add(overlay)
          overlay.setAttribute('data-harness-annotation-overlay', '')
          overlay.setAttribute('aria-hidden', 'true')
          overlay.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;overflow:hidden!important;'
          for (const original of rects) {
            const rect = { left: Math.max(original.left, clip.left), top: Math.max(original.top, clip.top) }
            rect.width = Math.min(original.right, clip.right) - rect.left
            rect.height = Math.min(original.bottom, clip.bottom) - rect.top
            if (rect.width <= 0 || rect.height <= 0) continue
            const box = document.createElement('div')
            box.style.cssText = 'all:initial!important;position:absolute!important;pointer-events:none!important;box-sizing:border-box!important;left:' + rect.left + 'px!important;top:' + rect.top + 'px!important;width:' + rect.width + 'px!important;height:' + rect.height + 'px!important;border:2px solid #a394ff!important;border-radius:6px!important;'
            overlay.append(box)
          }
          document.documentElement.append(overlay)
        }
        const schedule = () => { if (!frame) frame = setTimeout(draw, 16) }
        const envelope = target => ({ url: location.href, title: bounded(document.title, 200), documentId, target })

        // ---- Inspect mode & Floating Bottom Toolbar (PROP-0018): hover outlines a component when
        // Pick is active, a click opens a comment popover, and the bottom toolbar lets the person
        // toggle Pick off to route normally, review queued notes, type a prompt to send the batch,
        // and inspect Before/After changes with Apply, Discard, or Annotate more.
        let inspect = null
        // The tray is one flat frosted-glass surface: neutral chrome, the Workspace blue accent for
        // primary actions and the border-only outline with the impeccable live glide.
        const INSPECT_CSS = ':host{all:initial!important}' +
          '.layer{--xann-accent:#b3b9f4;--xann-accent-hover:#c4c9f7;--xann-accent-foreground:#1d2252;--xann-primary:var(--xann-accent);--xann-primary-hover:var(--xann-accent-hover);--xann-ink:#f2f2f3;--xann-ink-dim:#a6a6ad;--xann-placeholder:#8a8a91;--xann-glass:rgba(20,20,22,.68);--xann-glass-strong:rgba(20,20,22,.86);--xann-hairline:rgba(255,255,255,.12);--xann-ease:cubic-bezier(.22,1,.36,1);--xann-dur-fast:120ms;--xann-dur:180ms;--xann-dur-panel:220ms;--xann-live:#6298ff;--xann-radius:14px;--xann-radius-control:9px;position:fixed;inset:0;pointer-events:none;z-index:2147483647;font:12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color-scheme:light dark}' +
          '.box{position:fixed;box-sizing:border-box;left:0;top:0;width:0;height:0;pointer-events:none;border:2px solid var(--xann-accent);border-radius:6px;opacity:0;transition:top var(--xann-dur) var(--xann-ease),left var(--xann-dur) var(--xann-ease),width var(--xann-dur) var(--xann-ease),height var(--xann-dur) var(--xann-ease),opacity var(--xann-dur-fast) ease,border-color var(--xann-dur) ease}' +
          '.box.on{opacity:1}' +
          '.box.frozen{border-color:#d8dcff}' +
          '.brackets{position:fixed;box-sizing:border-box;left:0;top:0;width:0;height:0;pointer-events:none;opacity:0;transition:top var(--xann-dur) var(--xann-ease),left var(--xann-dur) var(--xann-ease),width var(--xann-dur) var(--xann-ease),height var(--xann-dur) var(--xann-ease),opacity var(--xann-dur-fast) ease}' +
          '.brackets.on{opacity:1}' +
          '.brackets i{position:absolute;width:11px;height:11px;border:2px solid #d8dcff;border-radius:3px}' +
          '.brackets i:nth-child(1){left:-2px;top:-2px;border-right:0;border-bottom:0}' +
          '.brackets i:nth-child(2){right:-2px;top:-2px;border-left:0;border-bottom:0}' +
          '.brackets i:nth-child(3){left:-2px;bottom:-2px;border-right:0;border-top:0}' +
          '.brackets i:nth-child(4){right:-2px;bottom:-2px;border-left:0;border-top:0}' +
          '.brackets.on i{animation:xann-bracket var(--xann-dur) var(--xann-ease)}' +
          '@keyframes xann-rise{from{opacity:0;transform:translateY(-4px) scale(.98)}to{opacity:1;transform:none}}' +
          '@keyframes xann-in-rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}' +
          '@keyframes xann-out-drop{from{opacity:1;transform:none}to{opacity:0;transform:translateY(8px)}}' +
          '@keyframes xann-out-scale{from{opacity:1;transform:none}to{opacity:0;transform:scale(.6)}}' +
          '@keyframes xann-bracket{from{opacity:0;transform:scale(.6)}to{opacity:1;transform:none}}' +
          '@keyframes xann-shake{0%,100%{transform:translateX(0)}20%{transform:translateX(-3px)}40%{transform:translateX(3px)}60%{transform:translateX(-2px)}80%{transform:translateX(2px)}}' +
          '@keyframes xann-pin-drop{from{opacity:0;transform:translateY(-6px) scale(.82)}to{opacity:1;transform:none}}' +
          '@keyframes xann-ripple{from{transform:scale(.3);opacity:.9}to{transform:scale(1.9);opacity:0}}' +
          '@keyframes xann-row-out{from{max-height:60px;opacity:1;padding-top:6px;padding-bottom:6px}to{max-height:0;opacity:0;padding-top:0;padding-bottom:0}}' +
          '@keyframes xann-sweep{0%{transform:scaleX(0);opacity:1}70%{transform:scaleX(1);opacity:1}100%{transform:scaleX(1);opacity:0}}' +
          '.chip{position:fixed;padding:3px 7px;border-radius:6px;background:var(--xann-glass-strong);backdrop-filter:blur(14px) saturate(160%);-webkit-backdrop-filter:blur(14px) saturate(160%);color:var(--xann-ink);font-size:11px;white-space:nowrap;max-width:360px;overflow:hidden;text-overflow:ellipsis;border:1px solid var(--xann-hairline);opacity:0;transition:top var(--xann-dur) var(--xann-ease),left var(--xann-dur) var(--xann-ease),opacity var(--xann-dur-fast) ease}' +
          '.chip.on{opacity:1}' +
          '.chip.shake{animation:xann-shake 200ms ease}' +
          '.chip b{font-weight:600;color:#e9e9ec}' +
          '.chip.refused{color:#ffe6a8;border-color:rgba(255,214,102,.4)}' +
          '.pins{position:fixed;inset:0;pointer-events:none}' +
          '.pin{position:fixed;display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:#26262a;color:#fff;font-size:10px;font-weight:700;box-shadow:0 2px 8px rgba(0,0,0,.4);border:1.5px solid #fff}' +
          '.pin .pin-label{position:relative;z-index:1}' +
          '.pin.fresh{animation:xann-pin-drop var(--xann-dur) var(--xann-ease)}' +
          '.pin.leaving{animation:xann-out-scale 160ms ease forwards}' +
          '.pin-ripple{position:absolute;left:50%;top:50%;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;border:2px solid rgba(216,220,255,.8);pointer-events:none;animation:xann-ripple 600ms ease-out forwards}' +
          '.pop{position:fixed;display:none;width:320px;box-sizing:border-box;padding:10px;border-radius:var(--xann-radius);pointer-events:auto;background:var(--xann-glass-strong);backdrop-filter:blur(20px) saturate(160%);-webkit-backdrop-filter:blur(20px) saturate(160%);color:var(--xann-ink);border:1px solid var(--xann-hairline);box-shadow:0 18px 44px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.12);animation:xann-rise 130ms var(--xann-ease)}' +
          '.what{font-size:11px;color:var(--xann-ink-dim);margin:0 0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
          '.retarget{display:flex;gap:6px;margin:0 0 6px}' +
          '.retarget button{flex:1;justify-content:center;padding:4px 8px;font-size:11px;color:var(--xann-ink-dim);background:rgba(255,255,255,.05);border-color:var(--xann-hairline)}' +
          '.retarget button:hover:not([disabled]){color:var(--xann-ink);background:rgba(255,255,255,.13)}' +
          '.retarget button svg{width:12px;height:12px}' +
          'textarea{all:unset;display:block;box-sizing:border-box;width:100%;min-height:68px;max-height:200px;padding:6px 8px;border-radius:var(--xann-radius-control);border:1px solid var(--xann-hairline);font:inherit;font-size:13px;white-space:pre-wrap;overflow:auto;background:rgba(255,255,255,.07);color:var(--xann-ink);transition:border-color 120ms ease,background 120ms ease}' +
          'textarea::placeholder{color:var(--xann-placeholder)}' +
          'textarea:focus{outline:2px solid rgba(255,255,255,.45);outline-offset:-1px;background:rgba(255,255,255,.1)}' +
          '.row{display:flex;gap:6px;margin-top:8px;justify-content:flex-end;flex-wrap:wrap}' +
          'button{all:unset;box-sizing:border-box;cursor:pointer;padding:5px 10px;border-radius:var(--xann-radius-control);font-size:12px;border:1px solid var(--xann-hairline);color:var(--xann-ink);display:inline-flex;align-items:center;gap:6px;transition:background 120ms ease,border-color 120ms ease,color 120ms ease}' +
          'button svg{width:14px;height:14px;flex:0 0 auto}' +
          'button:hover{background:rgba(255,255,255,.12)}button:focus-visible{outline:2px solid rgba(255,255,255,.6);outline-offset:2px}' +
          'button.primary{background:var(--xann-primary);border-color:transparent;color:var(--xann-accent-foreground)}button.primary:hover{background:var(--xann-primary-hover)}' +
          'button.danger{background:#b93a3a;border-color:rgba(244,160,160,.5);color:#fff}button.danger:hover{background:#c94747}' +
          'button[disabled]{opacity:.45;cursor:default}' +
          '.hint{margin-top:6px;font-size:10px;color:var(--xann-ink-dim);text-align:right}' +
          '.toast{position:fixed;right:16px;bottom:72px;padding:6px 10px;border-radius:var(--xann-radius-control);background:var(--xann-glass-strong);backdrop-filter:blur(16px) saturate(160%);-webkit-backdrop-filter:blur(16px) saturate(160%);color:var(--xann-ink);font-size:12px;display:none;border:1px solid var(--xann-hairline);box-shadow:0 10px 26px rgba(0,0,0,.34);opacity:0;transform:translateY(8px);transition:opacity var(--xann-dur) ease,transform var(--xann-dur) var(--xann-ease)}' +
          '.toast.on{opacity:1;transform:none}' +
          '.toast.warn{border-color:rgba(255,214,102,.45);color:#ffe6a8}' +
          '.bar{position:fixed;bottom:14px;left:50%;transform:translateX(-50%);width:max-content;pointer-events:auto;display:flex;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap;row-gap:6px;padding:6px 8px;border-radius:var(--xann-radius);background:var(--xann-glass);backdrop-filter:blur(22px) saturate(170%);-webkit-backdrop-filter:blur(22px) saturate(170%);color:var(--xann-ink);box-shadow:0 18px 44px rgba(0,0,0,.34),inset 0 1px 0 rgba(255,255,255,.1);max-width:calc(100vw - 24px);box-sizing:border-box}' +
          '.bar.in{animation:xann-in-rise var(--xann-dur) var(--xann-ease)}' +
          '.bar.out{animation:xann-out-drop 160ms var(--xann-ease) forwards}' +
          '.bar.panel{transition:width var(--xann-dur-panel) var(--xann-ease);flex-wrap:nowrap}' +
          '.bar.flash{animation:xann-flash 240ms ease}' +
          '.bar .group.enter{animation:xann-in-rise var(--xann-dur) var(--xann-ease)}' +
          '.bar .sweep{position:absolute;left:10px;right:10px;top:0;height:2px;border-radius:2px;pointer-events:none;opacity:0;background:linear-gradient(90deg,transparent,#9cc0ff,#fff,#9cc0ff,transparent)}' +
          '.bar .sweep.go{animation:xann-sweep 900ms cubic-bezier(.3,.7,.2,1) forwards}' +
          '.live{position:fixed;inset:0;pointer-events:none;display:none}' +
          '.live.on{display:block}' +
          '.live-box{position:absolute;border:2px solid var(--xann-live);border-radius:6px;overflow:hidden;box-shadow:0 0 0 1px rgba(98,152,255,.35);animation:xann-live-in var(--xann-dur) var(--xann-ease),xann-live-glow 2.6s ease-in-out infinite}' +
          '.live-box.still{animation:none;box-shadow:0 0 0 1px rgba(98,152,255,.45)}' +
          '.live-box .scan{position:absolute;left:0;right:0;top:0;height:42%;background:linear-gradient(to bottom,transparent,rgba(98,152,255,.3),transparent);animation:xann-live-scan 2.4s ease-in-out infinite}' +
          '.live-box.still .scan{display:none}' +
          '.live-box.leaving{animation:none;opacity:0;transition:opacity 160ms ease}' +
          '@keyframes xann-live-in{from{opacity:0}to{opacity:1}}' +
          '@keyframes xann-live-glow{0%,100%{box-shadow:0 0 0 1px rgba(98,152,255,.35),0 0 12px rgba(98,152,255,.2)}50%{box-shadow:0 0 0 1px rgba(98,152,255,.6),0 0 24px rgba(98,152,255,.38)}}' +
          '@keyframes xann-live-scan{0%{transform:translateY(-120%)}100%{transform:translateY(260%)}}' +
          '.veil{position:fixed;inset:0;pointer-events:none;background:rgba(16,15,24,.18);opacity:0;transition:opacity var(--xann-dur-fast) ease}' +
          '.veil.on{opacity:1}' +
          '.flyer{position:fixed;display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:#26262a;color:#fff;font-size:10px;font-weight:700;border:1.5px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.4);pointer-events:none;transition:transform 320ms var(--xann-ease),opacity 320ms ease}' +
          // The agent's work shows as the app's thinking orbit: four blue dots circling a shared
          // vertical axis, with a bob and a depth fade. The bar carries no status dot any more.
          '.state{position:relative;display:none;width:20px;height:20px;flex:0 0 auto;perspective:48px;transform-style:preserve-3d}' +
          '.state.working{display:inline-block}' +
          '.orbit{position:absolute;inset:0;--xann-orbit-duration:3.2s;transform:rotateX(90deg);transform-style:preserve-3d;animation:xann-orbit-bob var(--xann-orbit-duration) ease-in-out infinite;animation-delay:calc(var(--xann-orbit-index) * -0.8s)}' +
          '.orbit:nth-child(1){--xann-orbit-index:0;--xann-orbit-size:4px;--xann-orbit-radius:6px;--xann-orbit-phase:0deg;--xann-orbit-counter-phase:0deg;--xann-orbit-bob:1px;--xann-orbit-color:#6298ff}' +
          '.orbit:nth-child(2){--xann-orbit-index:1;--xann-orbit-size:3px;--xann-orbit-radius:7px;--xann-orbit-phase:90deg;--xann-orbit-counter-phase:-90deg;--xann-orbit-bob:1.5px;--xann-orbit-color:#5cb1f6}' +
          '.orbit:nth-child(3){--xann-orbit-index:2;--xann-orbit-size:2px;--xann-orbit-radius:6.5px;--xann-orbit-phase:180deg;--xann-orbit-counter-phase:-180deg;--xann-orbit-bob:2px;--xann-orbit-color:#99bcff}' +
          '.orbit:nth-child(4){--xann-orbit-index:3;--xann-orbit-size:3px;--xann-orbit-radius:6px;--xann-orbit-phase:270deg;--xann-orbit-counter-phase:-270deg;--xann-orbit-bob:1.25px;--xann-orbit-color:#4972df}' +
          '.orbit i{position:absolute;left:calc(50% - var(--xann-orbit-size) / 2);top:calc(50% - var(--xann-orbit-size) / 2);width:var(--xann-orbit-size);height:var(--xann-orbit-size);border-radius:50%;background:radial-gradient(circle at 30% 25%,#fff,var(--xann-orbit-color) 55%,#12306b);box-shadow:0 0 2px rgba(98,152,255,.45);animation:xann-orbit-spin var(--xann-orbit-duration) linear infinite,xann-orbit-depth var(--xann-orbit-duration) linear infinite;animation-delay:calc(var(--xann-orbit-index) * -0.8s)}' +
          '@keyframes xann-orbit-spin{from{transform:rotateZ(0deg) translateX(var(--xann-orbit-radius)) rotateZ(0deg) rotateX(-90deg)}to{transform:rotateZ(360deg) translateX(var(--xann-orbit-radius)) rotateZ(-360deg) rotateX(-90deg)}}' +
          '@keyframes xann-orbit-bob{0%,50%,100%{transform:translateY(0) rotateX(90deg)}25%{transform:translateY(calc(0px - var(--xann-orbit-bob))) rotateX(90deg)}75%{transform:translateY(var(--xann-orbit-bob)) rotateX(90deg)}}' +
          '@keyframes xann-orbit-depth{0%,50%,100%{opacity:.8}25%{opacity:1}75%{opacity:.5}}' +
          '.bar .group{display:inline-flex;align-items:center;gap:6px}' +
          '.bar .group+.group{border-left:1px solid var(--xann-hairline);padding-left:8px;margin-left:2px}' +
          '.bar button{background:rgba(255,255,255,.06);border-color:transparent;color:var(--xann-ink);padding:5px 10px;border-radius:var(--xann-radius-control);white-space:nowrap;font-weight:500}' +
          '.bar button:hover{background:rgba(255,255,255,.13);border-color:var(--xann-hairline)}' +
          '.bar button[aria-pressed="true"]{background:rgba(255,255,255,.22);border-color:transparent;color:#fff}' +
          '.bar button[aria-pressed="false"]{color:var(--xann-ink-dim)}' +
          '.bar button[aria-pressed="false"]:hover{color:var(--xann-ink)}' +
          '.bar button.primary{background:var(--xann-primary);border-color:transparent;color:var(--xann-accent-foreground)}' +
          '.bar button.primary:hover{background:var(--xann-primary-hover)}' +
          '.bar button.danger{background:#b93a3a;border-color:rgba(244,160,160,.5);color:#fff}' +
          '.bar button.danger:hover{background:#c94747}' +
          '.bar button.icon-only,button.icon-only{width:28px;height:28px;padding:0;justify-content:center}' +
          '.bar button:active{transform:scale(.97)}' +
          '.bar .queue-count{display:inline-block}' +
          '.bar .queue-count.tick{animation:xann-tick 220ms var(--xann-ease)}' +
          '@keyframes xann-tick{0%,100%{transform:scale(1)}45%{transform:scale(1.35)}}' +
          '.box.flash{animation:xann-flash 240ms ease}' +
          '@keyframes xann-flash{50%{box-shadow:0 0 0 4px rgba(179,185,244,.4)}}' +
          '.layer.paused *{animation-play-state:paused!important}' +
          '.bar-prompt{all:unset;box-sizing:border-box;width:210px;padding:5px 10px;border-radius:var(--xann-radius-control);background:rgba(255,255,255,.07);border:1px solid var(--xann-hairline);color:var(--xann-ink);font-size:12px;transition:border-color 120ms ease,background 120ms ease}' +
          '.bar-prompt::placeholder{color:var(--xann-placeholder)}' +
          '.bar-prompt:focus{border-color:rgba(255,255,255,.4);background:rgba(255,255,255,.12);box-shadow:0 0 0 2px rgba(255,255,255,.1)}' +
          '.steer-group,.review-group,.variants-group{display:inline-flex;align-items:center;gap:6px}' +
          '.seg-group{display:inline-flex;padding:2px;border-radius:var(--xann-radius-control);background:rgba(255,255,255,.07);border:1px solid var(--xann-hairline)}' +
          '.seg-group button{border:none;background:transparent;padding:3px 9px;font-size:11px;border-radius:7px}' +
          '.seg-group button[aria-pressed="true"]{background:rgba(255,255,255,.22);color:#fff}' +
          '.drawer{position:fixed;bottom:72px;left:50%;transform:translateX(-50%);pointer-events:auto;display:none;width:min(420px,calc(100vw - 24px));max-height:240px;overflow:auto;padding:10px;border-radius:var(--xann-radius);background:var(--xann-glass-strong);backdrop-filter:blur(20px) saturate(160%);-webkit-backdrop-filter:blur(20px) saturate(160%);color:var(--xann-ink);border:1px solid var(--xann-hairline);box-shadow:0 18px 44px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.12);box-sizing:border-box;animation:xann-rise 130ms var(--xann-ease)}' +
          '.drawer.out{animation:xann-out-drop 160ms var(--xann-ease) forwards}' +
          '.drawer-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;font-size:11px;color:var(--xann-ink-dim)}' +
          '.drawer-list{display:flex;flex-direction:column;gap:6px}' +
          '.drawer-item{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:var(--xann-radius-control);background:rgba(255,255,255,.06);font-size:12px}' +
          '.drawer-item.fresh{animation:xann-in-rise var(--xann-dur) var(--xann-ease)}' +
          '.drawer-item.removing{overflow:hidden;animation:xann-row-out 160ms ease forwards}' +
          '.drawer-item-meta{font-size:11px;color:var(--xann-ink-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
          '.status-pill{font-size:11px;color:var(--xann-ink-dim);padding:0 4px;white-space:nowrap}' +
          '.status-pill.shine{background-image:linear-gradient(90deg,transparent,rgba(255,255,255,.35),transparent);background-size:220% 100%;animation:xann-shine 400ms ease}' +
          '@keyframes xann-shine{from{background-position:180% 0}to{background-position:-80% 0}}' +
          '@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.bar{background:rgba(16,15,24,.95)}.pop,.drawer,.chip,.toast{background:rgba(16,15,24,.97)}}' +
          '@media (forced-colors:active){.bar,.pop,.drawer,.chip,.toast{background:Canvas!important;backdrop-filter:none!important;color:CanvasText!important;border-color:ButtonText!important}.box{border-color:Highlight!important;background:transparent!important}.bar button{color:ButtonText!important;border-color:ButtonText!important}.orbit i{background:ButtonText;box-shadow:none}.live-box{border-color:Highlight!important;box-shadow:none!important}.live-box .scan{display:none!important}.veil{display:none!important}}' +
          // Reduced motion keeps the four dots, in their resting ring, without sweeping or bobbing.
          '@media (prefers-reduced-motion:reduce){.box,.chip,.pop,.drawer{transition:none!important;animation:none!important}.state{perspective:none}.orbit,.orbit i{animation:none!important}.orbit i{transform:rotateZ(var(--xann-orbit-phase)) translateX(var(--xann-orbit-radius)) rotateZ(var(--xann-orbit-counter-phase)) rotateX(-90deg);opacity:1}.bar,.bar .group,.bar .sweep,.chip.shake,.toast,.pin,.pin-ripple,.drawer-item,.live-box,.live-box .scan,.veil,.flyer,.brackets,.brackets i,.status-pill{animation:none!important;transition:none!important}.veil,.pin-ripple{display:none!important}.live-box .scan{display:none!important}}'
        // Small original glyphs: no icon library reaches an injected page, and page CSP does not block
        // inline SVG markup. Strokes use currentColor so pressed and primary states recolor them.
        const ICONS = {
          pick: '<path d="M5 3.2l6.3 16.1 2.1-6.3 6.3-2.1z"/>',
          queue: '<path d="M4 7h16M4 12h16M4 17h10"/>',
          send: '<path d="M12 19V6M6 11.5l6-6 6 6"/>',
          apply: '<path d="M5 12.5l4.3 4.3L19 6.5"/>',
          discard: '<path d="M9 7L4 12l5 5M4 12h9.5a5.5 5.5 0 0 1 0 11H11"/>',
          more: '<path d="M12 6v12M6 12h12"/>',
          parent: '<path d="M12 20V5M5.5 11.5l6.5-6.5 6.5 6.5"/>',
          child: '<path d="M12 4v15M5.5 12.5l6.5 6.5 6.5-6.5"/>',
          close: '<path d="M7 7l10 10M17 7L7 17"/>',
          options: '<path d="M4 5h6v6H4zM14 5h6v6h-6zM9 14h6v6H9z"/>'
        }
        const icon = name => '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</svg>'
        // One track per orbiting dot; INSPECT_CSS places and staggers them.
        const ORBIT = '<span class="orbit"><i></i></span>'.repeat(4)
        const label = element => {
          const tag = element.tagName.toLowerCase()
          const id = element.id ? '#' + element.id : ''
          const classes = typeof element.className === 'string' ? element.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(name => '.' + name).join('') : ''
          const rect = element.getBoundingClientRect()
          return { tag, rest: (id || classes) + '  ' + Math.round(rect.width) + '×' + Math.round(rect.height) }
        }
        const place = (node, rect, width, height, gap) => {
          let top = rect.bottom + gap
          if (top + height > innerHeight - 4 && rect.top - gap - height >= 4) top = rect.top - gap - height
          top = Math.max(4, Math.min(top, innerHeight - height - 4))
          const left = Math.max(4, Math.min(rect.left, innerWidth - width - 4))
          node.style.top = top + 'px'
          node.style.left = left + 'px'
        }
        const readStoredPick = fallback => {
          try {
            const raw = sessionStorage.getItem('__xagent_pick_active')
            if (raw === '0') return false
            if (raw === '1') return true
          } catch {}
          return fallback
        }
        const writeStoredPick = value => {
          try { sessionStorage.setItem('__xagent_pick_active', value ? '1' : '0') } catch {}
        }
        const stopInspect = () => {
          if (!inspect) return
          inspect.listeners.forEach(remove => remove())
          inspect.host.remove()
          inspect = null
        }
        const startInspect = (captureId, initialPick, initialSync) => {
          stopInspect()
          const pickActive = typeof initialPick === 'boolean' ? initialPick : readStoredPick(true)
          writeStoredPick(pickActive)
          const host = document.createElement('div')
          overlays.add(host)
          host.setAttribute('data-harness-annotation-overlay', '')
          host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important;'
          const shadow = host.attachShadow({ mode: 'closed' })
          shadow.innerHTML = '<style>' + INSPECT_CSS + '</style><div class="layer"><div class="pins"></div><div class="live"></div><div class="box"></div><div class="brackets"><i></i><i></i><i></i><i></i></div><div class="chip"></div><div class="veil"></div>' +
            '<div class="pop" role="dialog" aria-label="Annotate"><p class="what"></p>' +
            '<div class="retarget" role="group" aria-label="Change the target component" style="display:none">' +
            '<button data-retarget="parent" title="Annotate the component around this one (Alt+Up)">' + icon('parent') + 'Parent</button>' +
            '<button data-retarget="child" title="Back to the component inside this one (Alt+Down)" disabled>' + icon('child') + 'Child</button>' +
            '</div>' +
            '<textarea placeholder="What should change?" aria-label="Comment"></textarea>' +
            '<div class="row"><button data-action="save">Annotate</button><button class="primary" data-action="send">Annotate &amp; send</button></div>' +
            '<div class="hint">Esc cancel · ⌘↵ annotate &amp; send · ⌥↑ parent · the agent can read every annotation</div></div>' +
            '<div class="drawer" role="region" aria-label="Queued annotations"><div class="drawer-head"><span class="drawer-title">Queued annotations</span><button data-bar-action="clear-queue">Clear</button></div><div class="drawer-list"></div></div>' +
            '<div class="bar" role="toolbar" aria-label="Live annotator">' +
            '<span class="sweep" aria-hidden="true"></span>' +
            '<span class="state" title="Agent working…" aria-hidden="true">' + ORBIT + '</span>' +
            '<span class="group">' +
            '<button data-bar-action="toggle-pick" aria-pressed="' + (pickActive ? 'true' : 'false') + '" title="Toggle element picker (disable to click and navigate normally)">' + icon('pick') + 'Pick</button>' +
            '<button data-bar-action="toggle-queue" title="View queued annotations">' + icon('queue') + '<span class="queue-count">0</span> queued</button>' +
            '</span>' +
            '<span class="group steer-group">' +
            '<input class="bar-prompt" type="text" placeholder="Add instructions &amp; send queued…" aria-label="Prompt instructions" />' +
            '<button data-bar-action="toggle-alternatives" aria-pressed="false" title="Ask the agent for three alternatives instead of one fix">' + icon('options') + '3 options</button>' +
            '<button class="primary" data-bar-action="send-batch">' + icon('send') + '<span class="label">Send</span></button>' +
            '</span>' +
            '<span class="group variants-group" style="display:none">' +
            '<span class="status-pill">Pick one</span>' +
            '<div class="seg-group" role="group" aria-label="Alternatives">' +
            '<button data-bar-action="variant-1" aria-pressed="true">1</button>' +
            '<button data-bar-action="variant-2" aria-pressed="false">2</button>' +
            '<button data-bar-action="variant-3" aria-pressed="false">3</button>' +
            '</div>' +
            '<button class="primary" data-bar-action="variant-accept">' + icon('apply') + 'Use this</button>' +
            '</span>' +
            '<span class="group review-group" style="display:none">' +
            '<span class="status-pill">Review fix</span>' +
            '<div class="seg-group" role="group" aria-label="Inspect before or after">' +
            '<button data-bar-action="view-before" aria-pressed="false">Before</button>' +
            '<button data-bar-action="view-after" aria-pressed="true">After</button>' +
            '</div>' +
            '<button class="primary" data-bar-action="review-apply">' + icon('apply') + 'Apply</button>' +
            '<button class="danger" data-bar-action="review-discard">' + icon('discard') + 'Discard</button>' +
            '<button data-bar-action="review-more">' + icon('more') + 'Annotate more</button>' +
            '</span>' +
            '<span class="group">' +
            '<button class="icon-only" data-bar-action="close" title="Close annotator toolbar" aria-label="Close">' + icon('close') + '</button>' +
            '</span>' +
            '</div>' +
            '<div class="toast" role="status"></div></div>'
          const $ = selector => shadow.querySelector(selector)
          const reducedMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } }
          const state = {
            captureId, host, shadow, listeners: [], hovered: null, refusal: null, pointer: null, frozen: null, frame: 0,
            pickActive, drawerOpen: false, localQueued: [], syncedQueued: null, agentBusy: false, review: null, alternatives: false, variants: null, variant: 1,
            activeNotes: [], motion: !reducedMotion(), mode: 'steer', swapTimer: 0, shownRefusal: '', pinNodes: new Map(), rowNodes: new Map(), liveNodes: new Map(),
            events: [],
            layer: $('.layer'), live: $('.live'), brackets: $('.brackets'), veil: $('.veil'), sweep: $('.sweep'),
            pins: $('.pins'), box: $('.box'), chip: $('.chip'), pop: $('.pop'), what: $('.what'), input: $('textarea'),
            retargetRow: $('.retarget'), parentBtn: $('[data-retarget="parent"]'), childBtn: $('[data-retarget="child"]'), path: [],
            drawer: $('.drawer'), drawerList: $('.drawer-list'), bar: $('.bar'), stateDot: $('.state'),
            pickBtn: $('[data-bar-action="toggle-pick"]'), queueBtn: $('[data-bar-action="toggle-queue"]'), queueCount: $('.queue-count'),
            steerGroup: $('.steer-group'), barPrompt: $('.bar-prompt'), sendBatchBtn: $('[data-bar-action="send-batch"]'), sendLabel: $('[data-bar-action="send-batch"] .label'),
            altBtn: $('[data-bar-action="toggle-alternatives"]'), variantsGroup: $('.variants-group'),
            variantBtns: [1, 2, 3].map(n => $('[data-bar-action="variant-' + n + '"]')),
            reviewGroup: $('.review-group'), beforeBtn: $('[data-bar-action="view-before"]'), afterBtn: $('[data-bar-action="view-after"]'),
            toast: $('.toast'), toastTimer: 0
          }
          inspect = state
          try {
            const motionQuery = matchMedia('(prefers-reduced-motion: reduce)')
            const updateMotion = event => { state.motion = !event.matches }
            motionQuery.addEventListener('change', updateMotion)
            state.listeners.push(() => motionQuery.removeEventListener('change', updateMotion))
          } catch {}
          const on = (node, type, handler, options = true) => {
            node.addEventListener(type, handler, options)
            state.listeners.push(() => node.removeEventListener(type, handler, options))
          }
          const rectOf = picked => picked.range ? picked.range.getBoundingClientRect() : picked.segments ? unionRect(segmentRects(picked.segments)) : picked.element.getBoundingClientRect()
          // Scrolls inside a component do not reach the window, so listen on each shadow root met.
          const watched = new WeakSet()
          const watch = node => {
            for (const root of rootsOf(node)) {
              if (watched.has(root)) continue
              watched.add(root)
              on(root, 'scroll', () => repaint(), { capture: true, passive: true })
            }
          }
          const currentQueue = () => state.syncedQueued ?? state.localQueued
          // The agent wrote three alternatives into the source inside [data-annotate-variants]; showing one is only
          // a change to the page in front of the person. Nothing is written until they accept.
          const applyVariant = () => {
            if (!state.variants) return
            for (const wrapper of document.querySelectorAll('[data-annotate-variants]')) {
              for (const child of wrapper.children) {
                const n = child.getAttribute('data-annotate-variant')
                if (!n) continue
                const show = n === String(state.variant)
                child.hidden = !show
                child.style.display = show ? '' : 'none'
              }
            }
          }
          // ---- Motion. Every effect follows a change of state, never the 300ms poll: entrances sit on
          // newly created nodes, and the tray morphs only when its group changes.
          const animateOnce = (node, name, ms) => {
            if (!state.motion || !node) return
            node.classList.remove(name)
            void node.offsetWidth
            node.classList.add(name)
            setTimeout(() => node.classList.remove(name), ms)
          }
          const targetRect = item => {
            if (!item || !item.target || item.target.kind === 'page') return null
            if (item.url && item.url !== location.href) return null
            try {
              const matched = resolve(item.target)
              if (matched.state !== 'matched') return null
              const rect = matched.element ? matched.element.getBoundingClientRect() : matched.range ? matched.range.getBoundingClientRect() : matched.segments?.length ? unionRect(segmentRects(matched.segments)) : null
              if (!rect || (rect.width <= 0 && rect.height <= 0)) return null
              return rect
            } catch { return null }
          }
          const groupFor = mode => mode === 'review' ? state.reviewGroup : mode === 'variants' ? state.variantsGroup : state.steerGroup
          const showGroups = mode => {
            state.variantsGroup.style.display = mode === 'variants' ? 'flex' : 'none'
            state.steerGroup.style.display = mode === 'steer' ? 'flex' : 'none'
            state.reviewGroup.style.display = mode === 'review' ? 'flex' : 'none'
          }
          // The tray glides to the width its new controls need, measured once per mode change. Width is
          // a layout property, so this runs only on a group swap and is cleared when it settles; reduced
          // motion swaps instantly.
          const swapTray = mode => {
            if (mode === state.mode) { showGroups(mode); return }
            const bar = state.bar
            state.mode = mode
            bar.classList.remove('panel')
            bar.style.transition = 'none'
            const from = bar.getBoundingClientRect().width
            if (!state.motion || from < 1 || from >= innerWidth - 26) { showGroups(mode); bar.style.transition = ''; return }
            bar.style.width = from + 'px'
            showGroups(mode)
            bar.style.width = 'max-content'
            const to = bar.getBoundingClientRect().width
            bar.style.width = from + 'px'
            if (to < 1) { bar.style.width = ''; bar.style.transition = ''; return }
            void bar.offsetWidth
            bar.style.transition = ''
            bar.classList.add('panel')
            bar.style.width = to + 'px'
            const incoming = groupFor(mode)
            incoming.classList.remove('enter')
            void incoming.offsetWidth
            incoming.classList.add('enter')
            if (mode === 'review') animateOnce(incoming.querySelector('.status-pill'), 'shine', 400)
            if (state.swapTimer) clearTimeout(state.swapTimer)
            state.swapTimer = setTimeout(() => {
              state.swapTimer = 0
              bar.style.width = ''
              bar.classList.remove('panel')
              incoming.classList.remove('enter')
            }, 300)
          }
          // Rows are keyed by note id so the poll re-renders text instead of replaying an entrance.
          const renderDrawer = list => {
            const seen = new Set()
            list.forEach((item, index) => {
              const key = item.id || 'i' + index
              seen.add(key)
              let row = state.rowNodes.get(key)
              if (!row) {
                row = document.createElement('div')
                row.className = 'drawer-item fresh'
                const info = document.createElement('div')
                info.style.minWidth = '0'
                const title = document.createElement('div')
                title.className = 'drawer-item-title'
                const meta = document.createElement('div')
                meta.className = 'drawer-item-meta'
                info.append(title, meta)
                const del = document.createElement('button')
                del.className = 'icon-only'
                del.innerHTML = icon('close')
                del.setAttribute('aria-label', 'Remove annotation')
                row.append(info, del)
                state.rowNodes.set(key, row)
                if (state.motion) row.style.animationDelay = Math.min(index, 6) * 30 + 'ms'
                row.addEventListener('animationend', () => { row.classList.remove('fresh'); row.style.animationDelay = '' }, { once: true })
              }
              row.querySelector('.drawer-item-title').textContent = '#' + (index + 1) + ' ' + bounded(item.body, 80)
              row.querySelector('.drawer-item-meta').textContent = item.label || ''
              const del = row.querySelector('button.icon-only')
              if (item.id) del.setAttribute('data-remove-id', item.id)
              else del.removeAttribute('data-remove-id')
              del.setAttribute('data-remove-index', String(index))
              state.drawerList.append(row)
            })
            for (const [key, row] of state.rowNodes) {
              if (seen.has(key)) continue
              state.rowNodes.delete(key)
              row.classList.remove('fresh')
              row.classList.add('removing')
              setTimeout(() => row.remove(), 170)
            }
          }
          const renderToolbar = () => {
            const list = currentQueue()
            state.pickBtn.setAttribute('aria-pressed', state.pickActive ? 'true' : 'false')
            const count = String(list.length)
            if (state.queueCount.textContent !== count) {
              state.queueCount.textContent = count
              animateOnce(state.queueCount, 'tick', 220)
            }
            const working = state.agentBusy || state.review?.status === 'working'
            const reviewing = state.review?.status === 'review'
            const choosing = Boolean(state.variants) && !reviewing
            state.altBtn.setAttribute('aria-pressed', state.alternatives ? 'true' : 'false')
            if (choosing) {
              state.variantBtns.forEach((button, index) => {
                button.setAttribute('aria-pressed', state.variant === index + 1 ? 'true' : 'false')
                button.disabled = index + 1 > state.variants.count
              })
              applyVariant()
            }
            state.stateDot.className = working ? 'state working' : 'state'
            state.sendLabel.textContent = working ? 'Queue' : 'Send'
            if (reviewing) {
              const view = state.review.view === 'before' ? 'before' : 'after'
              state.beforeBtn.setAttribute('aria-pressed', view === 'before' ? 'true' : 'false')
              state.afterBtn.setAttribute('aria-pressed', view === 'after' ? 'true' : 'false')
              state.beforeBtn.disabled = !state.review.canToggle
              state.afterBtn.disabled = !state.review.canToggle
            }
            // Everything that changes the tray's content is set before it is measured, so the morph
            // lands on the width the tray actually settles at.
            swapTray(reviewing ? 'review' : choosing ? 'variants' : 'steer')
            if (!list.length) state.drawerOpen = false
            state.drawer.style.display = state.drawerOpen ? 'block' : 'none'
            if (state.drawerOpen) renderDrawer(list)
          }
          const renderPins = () => {
            const list = currentQueue()
            const seen = new Set()
            list.forEach((item, index) => {
              const rect = targetRect(item)
              if (!rect) return
              const key = item.id || 'i' + index
              seen.add(key)
              let pin = state.pinNodes.get(key)
              if (!pin) {
                pin = document.createElement('div')
                pin.className = 'pin fresh'
                pin.innerHTML = '<span class="pin-label"></span>'
                const ripple = document.createElement('span')
                ripple.className = 'pin-ripple'
                pin.append(ripple)
                state.pinNodes.set(key, pin)
                state.pins.append(pin)
                if (state.motion) pin.addEventListener('animationend', () => pin.classList.remove('fresh'), { once: true })
                else pin.classList.remove('fresh')
                setTimeout(() => ripple.remove(), 620)
              }
              pin.querySelector('.pin-label').textContent = String(index + 1)
              pin.style.left = Math.max(2, Math.min(innerWidth - 22, rect.left - 6)) + 'px'
              pin.style.top = Math.max(2, Math.min(innerHeight - 22, rect.top - 8)) + 'px'
            })
            for (const [key, pin] of state.pinNodes) {
              if (seen.has(key)) continue
              state.pinNodes.delete(key)
              if (!state.motion) { pin.remove(); continue }
              pin.classList.add('leaving')
              setTimeout(() => pin.remove(), 170)
            }
          }
          // The components of the batch the agent is changing: one blue box each, with a scan band that
          // moves while the work runs. Drawn on the overlay only; the page is never touched.
          const renderLive = () => {
            const list = Array.isArray(state.activeNotes) ? state.activeNotes : []
            const seen = new Set()
            list.forEach((item, index) => {
              const rect = targetRect(item)
              if (!rect) return
              const key = item.id || 'i' + index
              seen.add(key)
              let box = state.liveNodes.get(key)
              if (!box) {
                box = document.createElement('div')
                box.className = 'live-box' + (index > 5 ? ' still' : '')
                if (index <= 5 && state.motion) {
                  const scan = document.createElement('span')
                  scan.className = 'scan'
                  scan.style.animationDelay = '-' + index * 180 + 'ms'
                  box.append(scan)
                  box.style.animationDelay = '-' + index * 180 + 'ms'
                }
                state.liveNodes.set(key, box)
                state.live.append(box)
              }
              box.style.left = rect.left + 'px'
              box.style.top = rect.top + 'px'
              box.style.width = rect.width + 'px'
              box.style.height = rect.height + 'px'
            })
            for (const [key, box] of state.liveNodes) {
              if (seen.has(key)) continue
              state.liveNodes.delete(key)
              if (!state.motion) { box.remove(); continue }
              box.classList.add('leaving')
              setTimeout(() => box.remove(), 170)
            }
            state.live.classList.toggle('on', state.liveNodes.size > 0)
          }
          // Sending: the queued pins leave together, the tray sweeps once, and the orbit starts before
          // the next poll so the click has an answer at once.
          const flyPins = () => {
            if (!state.motion || !state.pinNodes.size) return
            const target = state.queueBtn.getBoundingClientRect()
            const to = { x: target.left + target.width / 2, y: target.top + target.height / 2 }
            let count = 0
            for (const pin of state.pinNodes.values()) {
              if (count >= 8) break
              const rect = pin.getBoundingClientRect()
              if (!rect.width) continue
              const flyer = document.createElement('div')
              flyer.className = 'flyer'
              flyer.textContent = pin.querySelector('.pin-label')?.textContent || ''
              flyer.style.left = rect.left + 'px'
              flyer.style.top = rect.top + 'px'
              state.layer.append(flyer)
              const dx = to.x - (rect.left + rect.width / 2)
              const dy = to.y - (rect.top + rect.height / 2)
              requestAnimationFrame(() => requestAnimationFrame(() => {
                flyer.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(.4)'
                flyer.style.opacity = '0'
              }))
              setTimeout(() => flyer.remove(), 380)
              count += 1
            }
          }
          const sweepTray = () => {
            if (!state.motion) return
            state.sweep.classList.remove('go')
            void state.sweep.offsetWidth
            state.sweep.classList.add('go')
            setTimeout(() => state.sweep.classList.remove('go'), 950)
          }
          // A view swap darkens the page for one beat, so Before/After and a chosen variant land as one
          // change rather than a flash. Nothing on the page itself is styled or hidden.
          const veil = work => {
            if (!state.motion) { work(); return }
            state.veil.classList.add('on')
            work()
            setTimeout(() => state.veil.classList.remove('on'), 140)
          }
          const hideBox = () => state.box.classList.remove('on')
          const hideChip = () => state.chip.classList.remove('on')
          // Positions with the transition off until the node is on screen, so a fresh label does not
          // glide in from wherever the last one was.
          const showChip = work => {
            const wasOn = state.chip.classList.contains('on')
            if (!wasOn) state.chip.style.transition = 'none'
            work()
            state.chip.classList.add('on')
            if (!wasOn) { void state.chip.offsetWidth; state.chip.style.transition = '' }
          }
          // The outline is one reused rectangle: it glides between components (impeccable's 140ms
          // ease-out-quint), snaps into place the first time, then fades in.
          const placeBox = rect => {
            const firstShow = !state.box.classList.contains('on')
            if (firstShow) { state.box.style.transition = 'none'; state.brackets.style.transition = 'none' }
            Object.assign(state.box.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' })
            Object.assign(state.brackets.style, { left: rect.left - 3 + 'px', top: rect.top - 3 + 'px', width: rect.width + 6 + 'px', height: rect.height + 6 + 'px' })
            if (firstShow) { void state.box.offsetWidth; state.box.style.transition = ''; state.brackets.style.transition = ''; state.box.classList.add('on') }
          }
          const paint = () => {
            state.frame = 0
            renderPins()
            renderLive()
            if (!state.pickActive) {
              hideBox()
              hideChip()
              state.brackets.classList.remove('on')
              return
            }
            const current = state.frozen ?? (state.hovered ? { element: state.hovered } : null)
            state.chip.classList.remove('refused')
            if (!state.refusal) state.shownRefusal = ''
            if (!current && state.refusal && state.pointer) {
              // Say why nothing is outlined instead of staying silent.
              hideBox()
              state.brackets.classList.remove('on')
              if (state.shownRefusal !== state.refusal) {
                state.shownRefusal = state.refusal
                animateOnce(state.chip, 'shake', 200)
              }
              state.chip.textContent = state.refusal
              state.chip.classList.add('refused')
              showChip(() => place(state.chip, { left: state.pointer.x + 12, top: state.pointer.y + 14, bottom: state.pointer.y + 14 }, Math.min(360, state.chip.offsetWidth || 240), 20, 0))
              return
            }
            const detached = current && (current.element ? !current.element.isConnected : current.segments ? !current.segments[0]?.startContainer.isConnected : false)
            if (!current || detached) {
              hideBox()
              hideChip()
              state.brackets.classList.remove('on')
              return
            }
            const rect = rectOf(current)
            placeBox(rect)
            state.box.classList.toggle('frozen', Boolean(state.frozen))
            state.brackets.classList.toggle('on', Boolean(state.frozen))
            if (state.frozen) {
              hideChip()
              place(state.pop, rect, 320, state.pop.offsetHeight || 170, 8)
            } else {
              const text = label(current.element)
              state.chip.innerHTML = ''
              const tag = document.createElement('b')
              tag.textContent = text.tag
              state.chip.append(tag, document.createTextNode(text.rest))
              showChip(() => {
                place(state.chip, { left: rect.left, top: rect.top - 22, bottom: rect.top - 22 + 0 }, Math.min(360, state.chip.offsetWidth || 120), 20, 0)
                if (rect.top < 26) place(state.chip, { left: rect.left, top: rect.bottom, bottom: rect.bottom }, Math.min(360, state.chip.offsetWidth || 120), 20, 2)
              })
            }
          }
          const repaint = () => { if (!state.frame) state.frame = requestAnimationFrame(paint) }
          // One target at a time, shown the same way whether the person just clicked it or walked to an
          // ancestor: the label and the chips are rewritten on every move.
          const showTarget = picked => {
            state.frozen = picked
            const target = picked.target
            state.what.textContent = target.kind === 'text' ? '“' + bounded(target.exact, 80) + '”' : '<' + target.tag + '> ' + (target.name || target.text || target.selector)
            const element = target.kind === 'element' ? picked.element : null
            state.retargetRow.style.display = element ? 'flex' : 'none'
            if (element) {
              state.parentBtn.disabled = !ancestorOf(element).element
              state.childBtn.disabled = state.path.length < 2
            }
            paint()
          }
          // The nearest container worth annotating: slots and zero-size wrappers are stepped over,
          // private or excluded containers are refused, and the walk stops at the page.
          const ancestorOf = element => {
            for (let node = composedParent(element); node; node = composedParent(node)) {
              if (!(node instanceof Element) || node === document.body || node === document.documentElement) break
              if (node.localName === 'slot') continue
              if (getComputedStyle(node).display === 'contents' || !node.getClientRects().length) continue
              if (node.matches(excluded)) return { stop: 'Form fields and private content can\u2019t be annotated.' }
              if (!allowedComposed(node)) return { stop: 'That container can\u2019t be annotated.' }
              return { element: node }
            }
            return { stop: 'Reached the top of the page.' }
          }
          const retarget = direction => {
            if (!state.frozen || state.frozen.target.kind !== 'element') return
            const current = state.path[state.path.length - 1]
            if (!current) return
            if (direction === 'parent') {
              const found = ancestorOf(current)
              if (!found.element) { showToast(found.stop, 'warn'); return }
              state.path.push(found.element)
              showTarget({ target: describe(found.element, true), element: found.element })
              return
            }
            if (state.path.length < 2) return
            state.path.pop()
            const element = state.path[state.path.length - 1]
            showTarget({ target: describe(element, true), element })
          }
          const closePopover = () => {
            state.frozen = null
            state.path = []
            state.pop.style.display = 'none'
            state.input.value = ''
            repaint()
          }
          const setPick = active => {
            state.pickActive = Boolean(active)
            writeStoredPick(state.pickActive)
            if (!state.pickActive) {
              state.hovered = null
              state.refusal = null
              closePopover()
            }
            renderToolbar()
            repaint()
          }
          state.setPick = setPick
          const updateSync = sync => {
            if (!sync || typeof sync !== 'object') return
            if (typeof sync.pickActive === 'boolean') {
              state.pickActive = sync.pickActive
              writeStoredPick(state.pickActive)
              if (!state.pickActive) { state.hovered = null; state.refusal = null; closePopover() }
            }
            if (Array.isArray(sync.queued)) {
              state.syncedQueued = sync.queued
              state.localQueued = sync.queued.slice()
            }
            if (typeof sync.agentBusy === 'boolean') state.agentBusy = sync.agentBusy
            if ('active' in sync) state.activeNotes = Array.isArray(sync.active) ? sync.active : []
            if ('review' in sync) state.review = sync.review ?? null
            if ('variants' in sync) {
              const next = sync.variants && typeof sync.variants === 'object' ? sync.variants : null
              if (next?.batchId !== state.variants?.batchId) state.variant = 1
              state.variants = next
            }
            renderToolbar()
            repaint()
          }
          state.updateSync = updateSync
          if (initialSync) updateSync(initialSync)
          else renderToolbar()
          const hasEventSpace = () => {
            if (state.events.length < 50) return true
            showToast('The annotator is waiting to deliver earlier actions. Try again shortly.')
            return false
          }
          const pushCommand = cmd => { state.events.push({ command: cmd }) }
          const openPopover = picked => {
            state.refusal = null
            state.path = picked.element && picked.target.kind === 'element' ? [picked.element] : []
            watch(picked.element ?? picked.segments?.[0]?.startContainer ?? picked.range?.startContainer)
            state.pop.style.display = 'block'
            hideChip()
            showTarget(picked)
            state.input.focus()
            setTimeout(() => { if (state.frozen) state.input.focus() }, 0)
          }
          const submit = action => {
            if (!state.frozen || !hasEventSpace()) return
            const body = state.input.value.trim()
            if (!body) { state.input.focus(); return }
            const target = state.frozen.target
            const labelText = target.kind === 'text' ? '“' + bounded(target.exact, 40) + '”' : '<' + target.tag + '> ' + bounded(target.name || target.text || target.selector, 40)
            if (action === 'save') {
              const entry = { id: '', body: cp(body).slice(0, 10000).join(''), label: labelText, url: location.href, target }
              state.localQueued.push(entry)
              if (state.syncedQueued) state.syncedQueued.push(entry)
            } else {
              state.localQueued = []
              if (state.syncedQueued) state.syncedQueued = []
            }
            state.events.push({ result: { ...envelope(target), body: cp(body).slice(0, 10000).join(''), action } })
            getSelection()?.removeAllRanges()
            closePopover()
            renderToolbar()
          }
          const submitBatch = () => {
            if (!hasEventSpace()) return
            const prompt = state.barPrompt.value.trim()
            const list = currentQueue()
            if (!list.length && !prompt) {
              showToast('Pick an element to annotate or type instructions first.', 'warn')
              state.barPrompt.focus()
              return
            }
            state.barPrompt.value = ''
            state.drawerOpen = false
            flyPins()
            sweepTray()
            state.agentBusy = true
            state.localQueued = []
            if (state.syncedQueued) state.syncedQueued = []
            pushCommand({ kind: 'sendBatch', prompt: cp(prompt).slice(0, 10000).join(''), url: location.href, title: bounded(document.title, 200), documentId, alternatives: state.alternatives })
            state.alternatives = false
            renderToolbar()
            repaint()
          }
          // Events inside the popover, toolbar, and queue drawer stay inside them: the page sees nothing typed or clicked there.
          for (const container of [state.pop, state.bar, state.drawer]) {
            for (const type of ['keydown', 'keyup', 'keypress', 'input', 'beforeinput', 'paste', 'copy', 'cut', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'wheel', 'focusin', 'focusout']) {
              on(container, type, event => event.stopPropagation(), false)
            }
          }
          on(state.pop, 'click', event => {
            const button = event.composedPath().find(node => node instanceof HTMLElement && node.dataset?.action)
            if (button) submit(button.dataset.action === 'send' ? 'send' : 'save')
          }, false)
          // Retargeting is not an action: these chips carry data-retarget, never data-action, so a click
          // moves the target instead of sending the comment.
          on(state.pop, 'click', event => {
            const button = event.composedPath().find(node => node instanceof HTMLElement && node.dataset?.retarget)
            if (!button || button.disabled) return
            retarget(button.dataset.retarget === 'parent' ? 'parent' : 'child')
          }, false)
          on(state.pop, 'keydown', event => {
            if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
            event.preventDefault()
            retarget(event.key === 'ArrowUp' ? 'parent' : 'child')
          }, false)
          on(state.input, 'keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); closePopover() }
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submit('send') }
            if (event.key === 'Enter' && event.altKey) { event.preventDefault(); submit('save') }
          }, false)
          on(state.variantsGroup, 'keydown', event => {
            if (!state.variants || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
            event.preventDefault()
            const step = event.key === 'ArrowRight' ? 1 : -1
            state.variant = Math.min(state.variants.count, Math.max(1, state.variant + step))
            renderToolbar()
            state.variantBtns[state.variant - 1].focus()
          }, false)
          on(state.barPrompt, 'keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); submitBatch() }
            if (event.key === 'Escape') { event.preventDefault(); state.barPrompt.blur() }
          }, false)
          on(state.bar, 'click', event => {
            const button = event.composedPath().find(node => node instanceof HTMLElement && node.dataset?.barAction)
            if (!button || button.disabled) return
            const action = button.dataset.barAction
            const local = action === 'toggle-queue' || action === 'send-batch' || action === 'toggle-alternatives' || /^variant-[123]$/.test(action)
            if (!local && !hasEventSpace()) return
            if (action === 'toggle-pick') {
              setPick(!state.pickActive)
              pushCommand({ kind: 'pick', active: state.pickActive })
            } else if (action === 'toggle-queue') {
              if (state.drawerOpen && state.motion) {
                // Close the drawer with its rows sliding away, then settle the state.
                const drawer = state.drawer
                drawer.classList.add('out')
                setTimeout(() => {
                  drawer.classList.remove('out')
                  state.drawerOpen = false
                  renderToolbar()
                }, 160)
                return
              }
              state.drawerOpen = !state.drawerOpen
              renderToolbar()
            } else if (action === 'toggle-alternatives') {
              state.alternatives = !state.alternatives
              renderToolbar()
            } else if (action === 'variant-1' || action === 'variant-2' || action === 'variant-3') {
              const chosen = Number(action.slice(-1))
              if (chosen === state.variant) return
              veil(() => { state.variant = chosen; renderToolbar() })
            } else if (action === 'variant-accept') {
              if (!state.variants) return
              pushCommand({ kind: 'variantAccept', variant: state.variant })
              state.variants = null
              renderToolbar()
            } else if (action === 'send-batch') {
              submitBatch()
            } else if (action === 'view-before' || action === 'view-after') {
              const view = action === 'view-before' ? 'before' : 'after'
              veil(() => {
                if (state.review) state.review.view = view
                pushCommand({ kind: 'reviewPreview', view })
                renderToolbar()
              })
            } else if (action === 'review-apply') {
              state.review = null
              pushCommand({ kind: 'reviewApply' })
              animateOnce(state.bar, 'flash', 240)
              renderToolbar()
            } else if (action === 'review-discard') {
              state.review = null
              pushCommand({ kind: 'reviewDiscard' })
              animateOnce(state.bar, 'flash', 200)
              renderToolbar()
            } else if (action === 'review-more') {
              state.review = null
              setPick(true)
              pushCommand({ kind: 'reviewAnnotateMore' })
              renderToolbar()
            } else if (action === 'close') {
              pushCommand({ kind: 'detach' })
              setPick(false)
              state.live.classList.remove('on')
              if (!state.motion) {
                state.bar.style.display = 'none'
                state.drawer.style.display = 'none'
              } else {
                state.bar.classList.add('out')
                state.drawer.classList.add('out')
                setTimeout(() => {
                  state.bar.style.display = 'none'
                  state.drawer.style.display = 'none'
                  state.bar.classList.remove('out')
                  state.drawer.classList.remove('out')
                }, 170)
              }
            }
          }, false)
          on(state.drawer, 'click', event => {
            const clearBtn = event.composedPath().find(node => node instanceof HTMLElement && node.dataset?.barAction === 'clear-queue')
            if (clearBtn) {
              if (!hasEventSpace()) return
              state.localQueued = []
              if (state.syncedQueued) state.syncedQueued = []
              state.drawerOpen = false
              pushCommand({ kind: 'clearQueue' })
              renderToolbar()
              repaint()
              return
            }
            const removeBtn = event.composedPath().find(node => node instanceof HTMLElement && node.hasAttribute('data-remove-index'))
            if (removeBtn) {
              if (!hasEventSpace()) return
              const removeId = removeBtn.getAttribute('data-remove-id')
              const idx = Number(removeBtn.getAttribute('data-remove-index'))
              const list = currentQueue()
              if (idx >= 0 && idx < list.length) list.splice(idx, 1)
              if (removeId) pushCommand({ kind: 'deleteNote', id: removeId })
              renderToolbar()
              repaint()
            }
          }, false)
          const inOverlay = event => event.composedPath().includes(host)
          on(window, 'pointermove', event => {
            if (!state.pickActive || state.frozen || inOverlay(event)) return
            const found = pick(event)
            state.pointer = { x: event.clientX, y: event.clientY }
            if (found.element) watch(found.element)
            if (found.element !== state.hovered || found.refusal !== state.refusal || found.refusal) {
              state.hovered = found.element
              state.refusal = found.refusal
              repaint()
            }
          }, { capture: true, passive: true })
          let down = null
          // When Pick is active, the page never sees presses on what is being inspected; when Pick is off, clicks pass through for normal page routing.
          for (const type of ['pointerdown', 'mousedown']) {
            on(window, type, event => {
              if (!state.pickActive || !event.isTrusted || inOverlay(event)) return
              event.stopImmediatePropagation()
              if (event.type === 'pointerdown' && event.button === 0) down = { x: event.clientX, y: event.clientY, element: pick(event).element }
            }, { capture: true, passive: false })
          }
          for (const type of ['pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'submit']) {
            on(window, type, event => {
              if (!state.pickActive || inOverlay(event)) return
              event.preventDefault()
              event.stopImmediatePropagation()
              if (!event.isTrusted || event.button !== 0 || !down || state.frozen) return
              const start = down
              const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4
              if (event.type === 'pointerup') {
                // A drag selects text; the popover opens on the selection.
                if (!moved) return
                down = null
                let selected = null
                try { selected = currentSelection() } catch { selected = null }
                if (selected) openPopover(selected)
                else if (!getSelection()?.isCollapsed) showToast('This selection can\u2019t be annotated: it is too long or crosses a form field or private content.', 'warn')
                return
              }
              if (event.type !== 'click' || moved) return
              down = null
              const found = pick(event)
              if (found.refusal) { showToast(found.refusal, 'warn'); return }
              if (!found.element || found.element !== start.element) return
              openPopover({ target: describe(found.element, true), element: found.element })
            }, { capture: true, passive: false })
          }
          on(window, 'keydown', event => {
            if (inOverlay(event)) return
            if (event.altKey && (event.code === 'KeyA' || event.key === 'a' || event.key === 'A')) {
              event.preventDefault()
              if (!hasEventSpace()) return
              setPick(!state.pickActive)
              pushCommand({ kind: 'pick', active: state.pickActive })
              return
            }
            if (event.key === 'Escape' && state.pickActive) {
              if (state.frozen) closePopover()
              else { state.hovered = null; repaint() }
            }
          }, true)
          on(window, 'popstate', repaint)
          on(window, 'hashchange', repaint)
          on(window, 'scroll', repaint, { capture: true, passive: true })
          on(window, 'resize', repaint)
          // Loops stop while the tab is hidden; they resume when it is shown again.
          on(document, 'visibilitychange', () => {
            state.layer.classList.toggle('paused', document.visibilityState === 'hidden')
          }, false)
          document.documentElement.append(host)
          return state
        }
        const showToast = (text, tone) => {
          if (!inspect) return
          const state = inspect
          state.toast.textContent = bounded(text, 120)
          state.toast.classList.toggle('warn', tone === 'warn')
          state.toast.style.display = 'block'
          requestAnimationFrame(() => state.toast.classList.add('on'))
          clearTimeout(state.toastTimer)
          state.toastTimer = setTimeout(() => {
            state.toast.classList.remove('on')
            state.toastTimer = setTimeout(() => { state.toast.style.display = 'none' }, 200)
          }, 2200)
        }
        return operation => {
          switch (operation.operation) {
            case 'identity': return { url: location.href, title: bounded(document.title, 200), documentId }
            case 'begin': {
              if (!['text', 'element', 'inspect'].includes(operation.kind) || !validString(operation.captureId, 200) || !operation.captureId) throw new Error('Invalid capture request')
              if (operation.kind === 'inspect') {
                // Stays on across in-page navigation, until cancel or a new document.
                clear()
                pending = null
                picked = null
                startInspect(operation.captureId, operation.pickActive, operation.sync)
                return null
              }
              stopInspect()
              clear()
              picked = null
              pending = { kind: operation.kind, captureId: operation.captureId }
              const captureUrl = location.href
              const expired = setTimeout(() => { clear(); pending = null; picked = null }, 300000)
              const navigation = setInterval(() => {
                if (location.href !== captureUrl) { clear(); pending = null; picked = null }
              }, 250)
              listeners.push(() => clearTimeout(expired), () => clearInterval(navigation))
              listen(window, 'keydown', event => {
                if (event.key === 'Escape') { clear(); pending = null; picked = null }
              })
              if (pending.kind === 'text') {
                listen(document, 'selectionchange', () => {
                  // A selection that grows over something refused must not leave the last acceptable one behind.
                  try { const selected = currentSelection(); picked = selected ? envelope(selected.target) : null } catch { picked = null }
                })
              }
              if (pending.kind === 'element') {
                let chosen = null
                const choose = event => {
                  if (!event.isTrusted || event.button !== 0 || !pending || pending.kind !== 'element') return
                  // Open shadow roots are followed; frames and closed shadow roots never are.
                  const element = pick(event).element
                  if (!element) return
                  event.preventDefault()
                  event.stopImmediatePropagation()
                  if (event.type === 'pointerdown') chosen = element
                  if (event.type === 'click' && chosen === element) {
                    picked = envelope(describe(element, true))
                    // Keep suppression through this click; capture/cancel removes the listeners.
                  }
                }
                for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick']) listen(window, type, choose, { capture: true, passive: false })
              }
              return null
            }
            case 'capture': {
              if (!pending || operation.captureId !== pending.captureId) return null
              const result = picked ?? (pending.kind === 'text' ? currentSelection()?.target ?? null : null)
              if (!result) return null
              const captured = picked ?? envelope(result)
              clear()
              // The trusted host previews, then rechecks this same snapshot on Save.
              picked = captured
              return captured
            }
            case 'next': {
              // Inspect mode: whether it is still on, the next comment submitted, and any toolbar command.
              const active = Boolean(inspect && inspect.captureId === operation.captureId)
              if (active && operation.sync) inspect.updateSync(operation.sync)
              const event = active ? inspect.events.shift() : null
              return {
                url: location.href,
                title: bounded(document.title, 200),
                documentId,
                active,
                pickActive: active ? inspect.pickActive : false,
                result: event?.result ?? null,
                command: event?.command ?? null
              }
            }
            case 'sync': {
              if (inspect && operation.sync) inspect.updateSync(operation.sync)
              return { active: Boolean(inspect), pickActive: inspect ? inspect.pickActive : false }
            }
            case 'setPick': {
              if (inspect) inspect.setPick(Boolean(operation.pickActive))
              return { active: Boolean(inspect), pickActive: inspect ? inspect.pickActive : false }
            }
            case 'toast':
              if (!validString(operation.text, 400)) throw new Error('Invalid toast')
              showToast(operation.text)
              return null
            case 'cancel':
              if (inspect && (!operation.captureId || operation.captureId === inspect.captureId)) { stopInspect(); return null }
              if (operation.captureId && operation.captureId !== pending?.captureId) return null
              clear()
              pending = null
              picked = null
              return null
            case 'resolve':
            case 'reveal': {
              const match = resolve(operation.target)
              if (operation.operation === 'reveal') {
                clear()
                pending = null
                picked = null
                if (match.state === 'matched' && operation.target.kind !== 'page') {
                  const start = (match.range ?? match.segments?.[0])?.startContainer
                  const element = match.element ?? start.parentElement ?? start.parentNode.host
                  element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
                  mark = operation.target
                  const roots = rootsOf(element)
                  listen(window, 'scroll', schedule)
                  listen(window, 'resize', schedule)
                  // Scrolls inside a component do not reach the window.
                  for (const root of roots) listen(root, 'scroll', schedule, { capture: true, passive: true })
                  if (window.visualViewport) {
                    listen(window.visualViewport, 'scroll', schedule)
                    listen(window.visualViewport, 'resize', schedule)
                  }
                  if (globalThis.ResizeObserver) {
                    observer = new ResizeObserver(schedule)
                    observer.observe(document.documentElement)
                    observer.observe(element)
                  }
                  draw()
                  mutations = new MutationObserver(records => {
                    if (records.some(record => {
                      if (overlays.has(record.target) || overlays.has(record.target.parentElement)) return false
                      if (record.type !== 'childList') return true
                      return [...record.addedNodes, ...record.removedNodes].some(node => !overlays.has(node))
                    })) schedule()
                  })
                  mutations.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true })
                  for (const root of roots) mutations.observe(root, { subtree: true, childList: true, characterData: true, attributes: true })
                }
              }
              return { state: match.state, ...(match.reason ? { reason: match.reason } : {}) }
            }
            default: throw new Error('Unknown annotation operation')
          }
        }
      })()
    }
    return JSON.stringify({ ok: true, result: globalThis[key](args) })
  } catch (error) {
    return JSON.stringify({ ok: false, error: String(error?.message ?? error) })
  }
})()`

export interface ToolbarQueuedItem {
  id: string
  body: string
  label: string
  url: string
  target: unknown
}

export interface ToolbarReviewState {
  status: 'working' | 'review'
  view: 'before' | 'after'
  canToggle: boolean
  changedFiles: number
  noteCount: number
}

export interface ToolbarSyncState {
  pickActive?: boolean
  queued?: ToolbarQueuedItem[]
  /** The notes of the batch the agent is changing now (null when nothing is in flight). */
  active?: ToolbarQueuedItem[] | null
  agentBusy?: boolean
  review?: ToolbarReviewState | null
  /** Three alternatives are in the source and the person is choosing one (Annotate live). */
  variants?: { batchId: string; count: number } | null
}

export type ToolbarCommand =
  | { kind: 'pick'; active: boolean }
  | { kind: 'sendBatch'; prompt: string; url: string; title: string; documentId: string; alternatives?: boolean }
  | { kind: 'variantAccept'; variant: number }
  | { kind: 'deleteNote'; id: string }
  | { kind: 'clearQueue' }
  | { kind: 'reviewPreview'; view: 'before' | 'after' }
  | { kind: 'reviewApply' }
  | { kind: 'reviewDiscard' }
  | { kind: 'reviewAnnotateMore' }
  | { kind: 'detach' }

export type PageOperation =
  | { operation: 'identity' }
  | { operation: 'begin'; kind: 'text' | 'element' | 'inspect'; captureId: string; pickActive?: boolean; sync?: ToolbarSyncState }
  | { operation: 'capture'; captureId: string }
  | { operation: 'next'; captureId: string; sync?: ToolbarSyncState }
  | { operation: 'sync'; sync: ToolbarSyncState }
  | { operation: 'setPick'; pickActive: boolean }
  | { operation: 'toast'; text: string }
  | { operation: 'cancel'; captureId?: string }
  | { operation: 'resolve' | 'reveal'; target: unknown }

/** The expression to evaluate in the page for one operation. */
export function pageCall(operation: PageOperation): string {
  return PAGE_SCRIPT.replace('__ARGS__', () => JSON.stringify(operation))
}

/** Reads the helper's reply, throwing its error. */
export function pageReply<T>(reply: unknown): T {
  if (typeof reply !== 'string') throw new Error('The page did not answer.')
  let parsed: { ok?: boolean; result?: T; error?: string }
  try {
    parsed = JSON.parse(reply)
  } catch {
    throw new Error('The page answered with something that is not JSON.')
  }
  if (!parsed.ok) throw new Error(parsed.error || 'The page helper failed.')
  return parsed.result as T
}
