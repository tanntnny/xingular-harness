import { formatPathLabel, resolvePathInBases } from '../../core/links'
import { findTextLinks } from '../../core/textLinks'
import { fileLinkUrl } from './markdown'

export interface SlashCommandRange {
  start: number
  end: number
  name: string
}

export interface UserMessageSegment {
  kind: 'text' | 'command' | 'attachment' | 'link'
  text: string
  /** A link segment's address, which a click opens. */
  url?: string
  /** An attachment label's image number (`[Image #2]` is 2). */
  image?: number
}

export interface UserMessageLinks {
  base?: string | null
  /** Whether a path exists; a path that does not is left as text. */
  exists(path: string): boolean
  /** Optional resolver supporting subfolder and stripped-prefix paths. */
  resolve?: (raw: string, base?: string | null) => string | null
  /** When true, normalize displayed file path text against `base` (e.g. for tool summaries). */
  normalizePaths?: boolean
}

/** The registered leading command token, measured in UTF-16 string offsets. */
export function leadingSlashCommandRange(text: string, names: readonly string[]): SlashCommandRange | undefined {
  const match = /^(\s*)\/([^\s]+)/u.exec(text)
  if (!match || !names.includes(match[2]!)) return undefined
  const start = match[1]!.length
  return { start, end: start + match[2]!.length + 1, name: match[2]! }
}

/** Splits user text so the command token and attachment labels can keep their own colors. */
export function splitUserMessageText(text: string, commandNames: readonly string[], links?: UserMessageLinks): UserMessageSegment[] {
  const tokens: { start: number; end: number; kind: UserMessageSegment['kind']; text?: string; url?: string; image?: number }[] = []
  const command = leadingSlashCommandRange(text, commandNames)
  if (command) tokens.push({ start: command.start, end: command.end, kind: 'command' })

  for (const match of text.matchAll(/\[Image #(\d+)\]/gu)) {
    const start = match.index!
    tokens.push({ start, end: start + match[0].length, kind: 'attachment', image: Number(match[1]) })
  }
  if (links) {
    for (const link of findTextLinks(text, { base: links.base })) {
      let resolved: string | null = null
      if (link.target.kind === 'path') {
        resolved = links.resolve
          ? links.resolve(link.raw, links.base)
          : resolvePathInBases(link.raw, links.base ? [links.base] : [], { exists: links.exists, searchSubdirs: false })
        if (!resolved) continue
      }
      // A mention keeps its `@` inside the link, so the whole mention reads as one.
      const start = link.mention ? link.start - 1 : link.start
      const display = resolved && links.normalizePaths
        ? `${link.mention ? '@' : ''}${formatPathLabel(resolved, { base: links.base, location: link.location })}`
        : undefined
      tokens.push({
        start,
        end: link.end,
        kind: 'link',
        ...(display ? { text: display } : {}),
        url: resolved ? fileLinkUrl(resolved, link.location) : link.raw
      })
    }
  }

  tokens.sort((left, right) => left.start - right.start)
  const segments: UserMessageSegment[] = []
  let cursor = 0
  for (const token of tokens) {
    if (token.start < cursor) continue
    if (token.start > cursor) segments.push({ kind: 'text', text: text.slice(cursor, token.start) })
    segments.push({
      kind: token.kind,
      text: token.text ?? text.slice(token.start, token.end),
      ...(token.url ? { url: token.url } : {}),
      ...(token.image ? { image: token.image } : {})
    })
    cursor = token.end
  }
  if (cursor < text.length) segments.push({ kind: 'text', text: text.slice(cursor) })
  return segments
}
