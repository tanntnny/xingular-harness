// What a link names, classified without touching the filesystem or any Node module, so a browser
// front end classifies exactly as the terminal does. Opening lives in `links.ts`.

/** What a link names, before anything touches the filesystem. */
export type LinkTarget =
  | { kind: 'web'; url: string }
  | { kind: 'mail'; address: string }
  | { kind: 'path'; path: string }

/** A line, optional end line, and optional column referenced by a file link. */
export interface LinkLocation {
  line: number
  endLine?: number
  column?: number
}

const MAX_LENGTH = 4096
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f-\x9f]/u
const WEB_ADDRESS = /^https?:/iu
const MAIL_ADDRESS = /^mailto:/iu
const FILE_ADDRESS = /^file:/iu
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu
const LINE_SUFFIX = /:\d+(?:(?::\d+)|(?:-\d+))?$/u
const HASH_LOCATION = /^#L(\d+)(?:C(\d+)|-L?(\d+))?$/iu
const WINDOWS_ROOT = /^[A-Za-z]:[\\/]/u

export function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || WINDOWS_ROOT.test(path) || path.startsWith('\\\\')
}

/** Removes `.` and `..` segments and repeated separators, keeping the path's own separator. */
export function normalizePath(path: string): string {
  const separator = WINDOWS_ROOT.test(path) || path.startsWith('\\\\') ? '\\' : '/'
  const root = path.startsWith('/') ? '/' : WINDOWS_ROOT.test(path) ? `${path.slice(0, 2)}${separator}` : path.startsWith('\\\\') ? '\\\\' : ''
  const parts: string[] = []
  for (const part of path.slice(root.length).split(/[\\/]+/u)) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `${root}${parts.join(separator)}` || root
}

export function joinPath(base: string, path: string): string {
  return normalizePath(`${base}/${path}`)
}

/**
 * Extracts a decoded local file path (absolute or relative) from a raw link string, stripping
 * `file://`, query, fragment, and `:line(:col|-endLine)` suffixes. Returns null for web/mail/other
 * schemes, `~`, UNC `//`, or malformed encodings.
 */
export function extractFilePath(raw: string | null | undefined): string | null {
  const value = raw?.trim()
  if (!value || value.length > MAX_LENGTH || CONTROL_CHARACTERS.test(value) || value.startsWith('#')) return null
  if (WEB_ADDRESS.test(value) || MAIL_ADDRESS.test(value)) return null
  let target = value
  if (FILE_ADDRESS.test(target)) {
    try {
      const url = new URL(target)
      if (url.hostname && url.hostname !== 'localhost') return null
      target = url.pathname
    } catch {
      return null
    }
  }
  const address = target.split('#')[0]!.split('?')[0]!.replace(LINE_SUFFIX, '')
  let decoded: string
  try {
    decoded = decodeURIComponent(address)
  } catch {
    return null
  }
  if (!decoded || decoded.includes('\0') || decoded.startsWith('~') || decoded.startsWith('//')) return null
  if (!isAbsolutePath(decoded) && SCHEME.test(decoded)) return null
  return decoded
}

/**
 * What a link names, or null when it names nothing a surface may open. Pure: a path is not
 * checked against the filesystem here, so hover and rendering can classify without I/O.
 */
export function linkTarget(raw: string | null | undefined, options: { base?: string | null } = {}): LinkTarget | null {
  const value = raw?.trim()
  if (!value || value.length > MAX_LENGTH || CONTROL_CHARACTERS.test(value) || value.startsWith('#')) return null
  if (WEB_ADDRESS.test(value)) {
    try {
      const url = new URL(value)
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) return null
      return { kind: 'web', url: url.href }
    } catch {
      return null
    }
  }
  if (MAIL_ADDRESS.test(value)) {
    const address = value.slice('mailto:'.length).split('?')[0]!.trim()
    return address && address.includes('@') && !/\s/u.test(address) ? { kind: 'mail', address } : null
  }
  const decoded = extractFilePath(value)
  if (!decoded) return null
  if (isAbsolutePath(decoded)) return { kind: 'path', path: normalizePath(decoded) }
  if (!options.base || !isAbsolutePath(options.base)) return null
  return { kind: 'path', path: joinPath(options.base, decoded) }
}

/** The line, optional end line, and optional column a path link names (`:12`, `:12:4`, `:12-20`, `#L12`, `#L12-L20`). */
export function linkLocation(raw: string | null | undefined): LinkLocation | null {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed || WEB_ADDRESS.test(trimmed) || MAIL_ADDRESS.test(trimmed)) return null
  const hashIndex = trimmed.indexOf('#')
  const beforeHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed
  const hash = hashIndex >= 0 ? trimmed.slice(hashIndex) : ''
  const beforeQuery = beforeHash.split('?')[0] ?? ''
  const colon = /:(\d+)(?:(?::(\d+))|(?:-(\d+)))?$/u.exec(beforeQuery)
  if (colon) {
    const line = Number(colon[1])
    if (!Number.isSafeInteger(line) || line < 1) return null
    const column = colon[2] ? Number(colon[2]) : undefined
    const endLine = colon[3] ? Number(colon[3]) : undefined
    if (column && column > 0) return { line, column }
    if (endLine && endLine >= line) return { line, endLine }
    return { line }
  }
  if (hash) {
    const hashMatch = HASH_LOCATION.exec(hash)
    if (hashMatch) {
      const line = Number(hashMatch[1])
      if (!Number.isSafeInteger(line) || line < 1) return null
      const column = hashMatch[2] ? Number(hashMatch[2]) : undefined
      const endLine = hashMatch[3] ? Number(hashMatch[3]) : undefined
      if (column && column > 0) return { line, column }
      if (endLine && endLine >= line) return { line, endLine }
      return { line }
    }
  }
  return null
}

/** Formats a link location as `:line`, `:line:col`, or `:line-endLine`. */
export function formatLinkLocation(location: LinkLocation | null | undefined): string {
  if (!location) return ''
  if (location.column) return `:${location.line}:${location.column}`
  if (location.endLine && location.endLine > location.line) return `:${location.line}-${location.endLine}`
  return `:${location.line}`
}

/**
 * A path as every surface displays it: relative to `base` (with `/` separators and no leading `./`)
 * when inside `base`, and the normalized absolute path otherwise. Pure and browser-safe.
 */
export function displayPath(path: string, base?: string | null): string {
  const normalizedPath = normalizePath(path)
  if (!base || !isAbsolutePath(base) || !isAbsolutePath(normalizedPath)) return normalizedPath
  const normalizedBase = normalizePath(base)
  const pathPosix = normalizedPath.replace(/\\/gu, '/')
  const basePosix = normalizedBase.replace(/\\/gu, '/').replace(/\/+$/u, '')
  if (!basePosix) return normalizedPath
  const prefix = `${basePosix}/`
  const matches = WINDOWS_ROOT.test(normalizedBase)
    ? pathPosix.toLowerCase().startsWith(prefix.toLowerCase())
    : pathPosix.startsWith(prefix)
  if (!matches) return normalizedPath
  const relative = pathPosix.slice(prefix.length)
  return relative || normalizedPath
}

/** Displays a path normalized against `base`, with its optional `:line` suffix. */
export function formatPathLabel(path: string, options: { base?: string | null; location?: LinkLocation | null } = {}): string {
  return `${displayPath(path, options.base)}${formatLinkLocation(options.location)}`
}

/**
 * Whether a link's visible label is itself a raw path pointing to `resolvedPath` (as opposed to
 * human prose like "the plan"), so a UI can normalize it to `displayPath(resolvedPath, base)`.
 */
export function isPathLikeLabel(label: string, resolvedPath: string, base?: string | null): boolean {
  let text = label.trim()
  if (!text) return false
  if (text.startsWith('`') && text.endsWith('`') && text.length > 2) text = text.slice(1, -1).trim()
  if (text.startsWith('@')) text = text.slice(1)
  const decoded = extractFilePath(text)
  if (!decoded) return false
  // Only normalize labels that look like paths (not bare prose or bare filenames like [plan.md](docs/plan.md)).
  if (!decoded.includes('/') && !decoded.includes('\\') && !/^file:/iu.test(text)) return false
  const resolvedPosix = normalizePath(resolvedPath).replace(/\\/gu, '/')
  const target = linkTarget(decoded, { base })
  if (target?.kind === 'path' && target.path.replace(/\\/gu, '/') === resolvedPosix) return true
  const normalizedDecoded = normalizePath(decoded).replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
  if (!normalizedDecoded) return false
  return resolvedPosix === normalizedDecoded || resolvedPosix.endsWith(`/${normalizedDecoded}`)
}
