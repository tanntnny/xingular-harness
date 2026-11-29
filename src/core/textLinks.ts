// The links a person can see in plain text: web addresses, `@path` mentions and file paths with an
// optional `:line(:column)`. Pure, so both front ends find the same spans and check them the way
// they can (a terminal against the filesystem, an application through its resolver).
import { linkLocation, linkTarget, type LinkLocation, type LinkTarget } from './linkTarget'

export interface TextLink {
  start: number
  end: number
  /** The link as written, without a leading `@`. */
  raw: string
  target: LinkTarget
  /** Whether the text named it as a mention (`@src/app.ts`). */
  mention: boolean
  location: LinkLocation | null
}

const WEB = /https?:\/\/[^\s<>"'`]+/giu
const FILE_URL = /file:\/\/[^\s<>"'`]+/giu
const TOKEN = /\S+/gu
const LEADING = /^[(\["'`<*_]+/u
const TRAILING = /[.,;:!?'"`>*_]+$/u
const PATH = /^(?:\/|\.{1,2}\/)?[\w.+@$[\]()-]+(?:\/[\w.+@$[\]()-]+)*\/?(?:(?::\d+(?:(?::\d+)|(?:-\d+))?)|(?:#L\d+(?:C\d+|-L?\d+)?))?$/iu
const NAME_WITH_EXTENSION = /(?:^|\/)[\w.+@-]*[\w+-]\.[A-Za-z][\w]{0,9}$/u
const LOCATION_SUFFIX = /(?:(?::\d+(?:(?::\d+)|(?:-\d+))?)|(?:#L\d+(?:C\d+|-L?\d+)?))$/iu

/** Removes closing brackets the address did not open, and sentence punctuation after it. */
function trimEnd(value: string): string {
  let text = value
  for (;;) {
    const before = text
    text = text.replace(TRAILING, '')
    const last = text.at(-1)
    const pair = last === ')' ? '(' : last === ']' ? '[' : last === '}' ? '{' : null
    if (pair && count(text, pair) < count(text, last!)) text = text.slice(0, -1)
    if (text === before) return text
  }
}

function count(text: string, character: string): number {
  let total = 0
  for (const each of text) if (each === character) total++
  return total
}

function pathLike(value: string): boolean {
  if (!PATH.test(value) || value.includes('//')) return false
  const bare = value.replace(LOCATION_SUFFIX, '').replace(/\/$/u, '')
  if (!bare || /^[\d.]+$/u.test(bare)) return false
  if (value.startsWith('/') || value.startsWith('./') || value.startsWith('../')) return bare.length > 1
  return bare.includes('/') || NAME_WITH_EXTENSION.test(bare)
}

/**
 * The links in `text`, in order and without overlaps. A relative path is resolved against `base`
 * and is left out without one. Nothing here touches the filesystem: a caller that underlines a
 * path checks that it exists first, so prose such as "and/or" is never shown as a link.
 */
export function findTextLinks(text: string, options: { base?: string | null } = {}): TextLink[] {
  const links: TextLink[] = []
  const taken: [number, number][] = []
  for (const match of text.matchAll(WEB)) {
    const raw = trimEnd(match[0])
    const target = linkTarget(raw)
    if (!target) continue
    const start = match.index!
    links.push({ start, end: start + raw.length, raw, target, mention: false, location: null })
    taken.push([start, start + match[0].length])
  }
  for (const match of text.matchAll(FILE_URL)) {
    const start = match.index!
    if (taken.some(([s, e]) => start < e && start + match[0].length > s)) continue
    const raw = trimEnd(match[0])
    const target = linkTarget(raw, { base: options.base })
    if (!target || target.kind !== 'path') continue
    links.push({ start, end: start + raw.length, raw, target, mention: false, location: linkLocation(raw) })
    taken.push([start, start + match[0].length])
  }
  for (const match of text.matchAll(TOKEN)) {
    const tokenStart = match.index!
    if (taken.some(([start, end]) => tokenStart < end && tokenStart + match[0].length > start)) continue
    const lead = LEADING.exec(match[0])?.[0].length ?? 0
    let value = trimEnd(match[0].slice(lead))
    let start = tokenStart + lead
    const mention = value.startsWith('@')
    if (mention) {
      value = value.slice(1)
      start++
    }
    if (!value || !pathLike(value)) continue
    const target = linkTarget(value, { base: options.base })
    if (!target || target.kind !== 'path') continue
    links.push({ start, end: start + value.length, raw: value, target, mention, location: linkLocation(value) })
  }
  return links.sort((left, right) => left.start - right.start)
}

// Inline code, an existing Markdown link or image, or an autolink: each is left as written, except
// that a code span holding nothing but a path becomes that path's link, and an existing Markdown
// link can optionally be rewritten (e.g. to normalize its displayed path or resolve a subfolder href).
const PROTECTED = /(`+)([^`\n]*?[^`])\1(?!`)|(!?)\[([^\]\n]*)\]\(([^)\n]*)\)|<[^>\s]+>/gu
const FENCE = /^ {0,3}(`{3,}|~{3,})/u

export interface MarkdownLinkOptions {
  base?: string | null
  href: (link: TextLink) => string | null
  /** Optional normalized label for a newly linked path; defaults to `link.raw`. */
  label?: (link: TextLink) => string | null
  /** Optional rewriter for an existing Markdown link `[label](href)`; return null to keep as written. */
  rewriteLink?: (link: { label: string; href: string; raw: string }) => string | null
  title?: string
}

/**
 * Turns the file paths in Markdown into links, outside code fences and indented code: a bare
 * `src/app.ts:12` becomes `[src/app.ts:12](<href>)`, and a code span holding only a path keeps its
 * code look inside the link. `href` gives a path's address, or null to leave it as text; web
 * addresses are left to the Markdown renderer, which links them already. With `title`, each new
 * link carries it, so a renderer can tell found paths from links the author wrote.
 */
export function linkifyMarkdownPaths(content: string, options: MarkdownLinkOptions): string {
  if (!content) return content
  const title = options.title ? ` "${options.title.replace(/"/gu, '')}"` : ''
  const address = (link: TextLink): string | null => {
    if (link.target.kind !== 'path') return null
    const href = options.href(link)
    if (!href) return null
    const safe = href.replace(/[<>\n]/gu, encodeURIComponent)
    // A destination with spaces or brackets needs Markdown's angle-bracket form.
    return /[\s()]/u.test(safe) ? `<${safe}>` : safe
  }
  const linkPaths = (text: string): string => {
    let out = ''
    let cursor = 0
    for (const link of findTextLinks(text, { base: options.base })) {
      const href = address(link)
      if (!href) continue
      const label = options.label?.(link) || link.raw
      // `@path` keeps its `@` outside the link, as written.
      out += `${text.slice(cursor, link.start)}[${label}](${href}${title})`
      cursor = link.end
    }
    return out + text.slice(cursor)
  }
  let fence: { marker: string; length: number } | undefined
  return content.split('\n').map(line => {
    const match = FENCE.exec(line)
    const marker = match ? { marker: match[1]![0]!, length: match[1]!.length } : undefined
    if (fence) {
      if (marker && marker.marker === fence.marker && marker.length >= fence.length && !line.trim().slice(marker.length).trim()) fence = undefined
      return line
    }
    if (marker) {
      fence = marker
      return line
    }
    if (/^ {4,}|^\t/u.test(line)) return line
    let out = ''
    let cursor = 0
    for (const found of line.matchAll(PROTECTED)) {
      out += linkPaths(line.slice(cursor, found.index))
      if (found[1]) {
        const inner = found[2]!.trim()
        const only = inner ? findTextLinks(inner, { base: options.base }) : []
        const link = only.length === 1 && only[0]!.start === 0 && only[0]!.end === inner.length && !only[0]!.mention ? only[0]! : null
        const href = link ? address(link) : null
        const display = link && href ? options.label?.(link) : null
        const codeSpan = display ? `${found[1]}${display}${found[1]}` : found[0]
        out += href ? `[${codeSpan}](${href}${title})` : found[0]
      } else if (found[3] === '' && found[4] !== undefined && found[5] !== undefined && options.rewriteLink) {
        const rawHref = found[5].trim()
        // Strip optional markdown title or angle brackets from the destination before passing to rewriteLink.
        const dest = rawHref.startsWith('<') && rawHref.includes('>')
          ? rawHref.slice(1, rawHref.indexOf('>'))
          : rawHref.split(/\s+/u)[0] ?? ''
        const rewritten = dest ? options.rewriteLink({ label: found[4], href: dest, raw: found[0] }) : null
        out += rewritten ?? found[0]
      } else {
        out += found[0]
      }
      cursor = found.index! + found[0].length
    }
    return out + linkPaths(line.slice(cursor))
  }).join('\n')
}
