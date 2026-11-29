import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { parse, type DefaultTreeAdapterMap } from 'parse5'

const CANDIDATE_PATHS = [
  'index.html',
  'public/index.html',
  'src/index.html',
  'src/app.html',
  'app/layout.tsx',
  'app/layout.jsx',
  'app/layout.js',
  'src/app/layout.tsx',
  'src/app/layout.jsx',
  'src/app/layout.js',
  'src/routes/+layout.svelte',
  'app.vue',
  'src/App.vue',
  'src/app.vue',
  'src/layouts/Layout.astro',
  'src/layouts/layout.astro'
]

const HTML_BLOCK_RE = /(?:\r?\n)?<!--\s*xagent:annotate:start\s*-->[\s\S]*?<!--\s*xagent:annotate:end\s*-->(?:\r?\n)?/g
const JSX_BLOCK_RE = /(?:\r?\n)?\{\/\*\s*xagent:annotate:start\s*\*\/\}[\s\S]*?\{\/\*\s*xagent:annotate:end\s*\*\/\}(?:\r?\n)?/g
const CSP_MARKER = '<!-- xagent:annotate:csp:'
const CSP_RECORD_RE = /<!-- xagent:annotate:csp:v1:([A-Za-z0-9+/=]+):([a-f0-9]{64}):(\d+) -->/g
const CSP_NAME = 'content-security-policy'
const activeInjectedFiles = new Map<string, string | undefined>()
let exitHandlerRegistered = false

function registerExitCleanup(): void {
  if (exitHandlerRegistered) return
  exitHandlerRegistered = true
  const cleanup = () => {
    for (const file of activeInjectedFiles.keys()) {
      try {
        removeScript(file)
      } catch {}
    }
    activeInjectedFiles.clear()
  }
  process.once('exit', cleanup)
  process.once('SIGINT', () => { cleanup(); process.exit(130) })
  process.once('SIGTERM', () => { cleanup(); process.exit(143) })
}

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'vendor', 'target'])
const MAX_DIRECTORIES = 5000

/** Discover entry files without following symlinks; report scans cut short by limits or errors. */
export function discoverEntryCandidates(cwd: string): { files: string[]; incomplete: boolean } {
  const root = resolve(cwd)
  const found = new Set<string>()
  const pending = [root]
  let incomplete = false
  let visited = 0
  while (pending.length) {
    if (visited++ >= MAX_DIRECTORIES) { incomplete = true; break }
    const dir = pending.pop()!
    try {
      const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) pending.push(join(dir, entry.name))
        if (!entry.isFile()) continue
        const full = join(dir, entry.name)
        const rel = relative(root, full).replace(/\\/g, '/')
        if (CANDIDATE_PATHS.some((candidate) => rel === candidate || rel.endsWith(`/${candidate}`)) || (dir === root && entry.name.endsWith('.html'))) found.add(full)
      }
    } catch { incomplete = true }
  }
  return { files: [...found].sort((a, b) => relative(root, a).localeCompare(relative(root, b))), incomplete }
}

export function findEntryCandidates(cwd: string): string[] {
  return discoverEntryCandidates(cwd).files
}

/** Legacy discovery hint; injection requires an explicit file. */
export function findPrimaryEntryFile(cwd: string): string | null {
  const candidates = findEntryCandidates(cwd)
  return candidates[0] ?? null
}

function isJsx(filePath: string): boolean {
  return /\.[jt]sx$/.test(filePath)
}

/** Formats the script snippet with clean isolation markers. */
export function formatSnippet(scriptUrl: string, filePath: string): string {
  if (isJsx(filePath)) {
    return `{/* xagent:annotate:start */}\n<script src="${scriptUrl}"></script>\n{/* xagent:annotate:end */}`
  }
  return `<!-- xagent:annotate:start -->\n<script src="${scriptUrl}"></script>\n<!-- xagent:annotate:end -->`
}

function bridgeOrigin(scriptUrl: string): string {
  const match = /^(http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4}))\/page-notes\.js(?:\?token=[A-Za-z0-9_-]+)?$/.exec(scriptUrl)
  if (!match || match[0] !== scriptUrl || Number(match[2]) > 65535) {
    throw new Error('Annotation bridge URL must use http://127.0.0.1 with an explicit port and /page-notes.js')
  }
  return match[1]!
}

function unsupported(file: string, reason: string): never {
  throw new Error(`Unsupported annotation CSP in ${file}: ${reason}`)
}

function patchPolicy(policy: string, origin: string, file: string): string {
  if (!/^[\x09\x0a\x0c\x0d\x20-\x7e]*$/.test(policy) || /[,&<>`{}%]/.test(policy)) {
    unsupported(file, 'expected a literal, single policy without HTML entities or template syntax')
  }
  const parts = policy.split(';')
  const directives = new Map<string, { index: number; sources: string[] }>()
  for (const [index, part] of parts.entries()) {
    const [name, ...sources] = part.trim().split(/[\t\n\f\r ]+/)
    if (!name) continue
    const key = name.toLowerCase()
    if (!/^[a-z][a-z0-9-]*$/.test(key) || directives.has(key)) unsupported(file, 'invalid or duplicate directive')
    directives.set(key, { index, sources })
  }

  function allow(name: string, fallbacks: string[], script = false): void {
    const direct = directives.get(name)
    const effective = direct ?? fallbacks.map((fallback) => directives.get(fallback)).find(Boolean)
    if (!effective) return
    const lower = effective.sources.map((source) => source.toLowerCase())
    if (script && lower.includes("'strict-dynamic'")) unsupported(file, 'strict-dynamic can ignore the bridge origin')
    if (lower.includes("'none'") && lower.length !== 1) unsupported(file, "'none' mixed with other sources")
    if (effective.sources.includes(origin)) return
    const sources = lower[0] === "'none'" ? [] : effective.sources
    if (!direct) {
      parts.push(` ${name} ${[...sources, origin].join(' ')}`)
    } else {
      const part = parts[direct.index]!
      parts[direct.index] = lower[0] === "'none'"
        ? part.replace(/'none'/i, origin)
        : part.replace(/\s*$/, (trailing) => ` ${origin}${trailing}`)
    }
  }

  // Keep script-src and default-src intact: worker and inline-handler fallbacks also use them.
  allow('script-src-elem', ['script-src', 'default-src'], true)
  allow('connect-src', ['default-src'])
  return parts.join(';')
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function prepareHtml(content: string, file: string, origin: string): { content: string; insertAt?: number; record?: string } {
  const errors: string[] = []
  const document = parse(content, { sourceCodeLocationInfo: true, onParseError: (error) => errors.push(error.code) })
  type Node = DefaultTreeAdapterMap['node']
  type Element = DefaultTreeAdapterMap['element']
  const metas: Element[] = []
  let suspectMeta = false
  let insertAt: number | undefined
  function visit(node: Node): void {
    if ('tagName' in node) {
      if (node.tagName === 'meta') {
        const equiv = node.attrs.find(({ name }) => name === 'http-equiv')?.value.toLowerCase()
        if (equiv === CSP_NAME) metas.push(node)
        else if (equiv !== `${CSP_NAME}-report-only`) {
          const tag = node.sourceCodeLocation
          const rawTag = tag ? content.slice(tag.startOffset, tag.endOffset) : ''
          if (/content-security-policy/i.test(rawTag) || /[{}%]/.test(equiv ?? '')) suspectMeta = true
        }
      }
      if (['body', 'head', 'html'].includes(node.tagName) && node.sourceCodeLocation?.endTag) {
        // Visit parents before children; prefer body, then head, then html.
        if (node.tagName !== 'head' || insertAt === undefined || insertAt > node.sourceCodeLocation.endTag.startOffset) {
          insertAt = node.sourceCodeLocation.endTag.startOffset
        }
      }
      if (node.tagName === 'template' && 'content' in node) visit((node as DefaultTreeAdapterMap['template']).content)
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child)
  }
  visit(document)
  if (suspectMeta || (!metas.length && errors.includes('eof-in-tag') && /content-security-policy/i.test(content))) {
    unsupported(file, 'could not identify a static CSP meta tag')
  }
  if (!metas.length) return { content, insertAt }
  if (metas.length !== 1 || errors.some((code) => code !== 'missing-doctype') || /<%|<\?|\{\{|\{%|\$\{/.test(content)) {
    unsupported(file, 'expected one CSP meta in unambiguous static HTML')
  }
  const meta = metas[0]!
  const location = meta.sourceCodeLocation
  const parent = meta.parentNode
  const head = parent && 'tagName' in parent && parent.tagName === 'head' ? parent.sourceCodeLocation : null
  const attr = location?.attrs?.content
  if (!location || !head?.startTag || !head.endTag || !attr || location.startOffset < head.startTag.endOffset || location.endOffset > head.endTag.startOffset || insertAt === undefined || insertAt < location.endOffset) {
    unsupported(file, 'expected a literal content attribute on a meta tag inside an explicit head')
  }
  const raw = content.slice(attr.startOffset, attr.endOffset)
  const value = /^(content[\t\n\f\r ]*=[\t\n\f\r ]*)(["'])([\s\S]*)\2$/i.exec(raw)
  if (!value || value[3]!.includes(value[2]!)) unsupported(file, 'expected a quoted content attribute')
  const policy = value[3]!
  const patched = patchPolicy(policy, origin, file)
  if (patched === policy) return { content, insertAt }
  const originalTag = content.slice(location.startOffset, location.endOffset)
  const patchedTag = content.slice(location.startOffset, attr.startOffset) + value[1] + value[2] + patched + value[2] + content.slice(attr.endOffset, location.endOffset)
  // Persist a checked undo record beside the tag so orphan cleanup doesn't need process state.
  const record = `${CSP_MARKER}v1:${Buffer.from(originalTag).toString('base64')}:${digest(JSON.stringify([originalTag, patchedTag]))}:${patchedTag.length} -->`
  const replacement = record + patchedTag
  return {
    content: content.slice(0, location.startOffset) + replacement + content.slice(location.endOffset),
    insertAt: insertAt + replacement.length - originalTag.length,
    record
  }
}

function restore(content: string, file: string): string {
  const conflict = () => new Error(`Annotation cleanup conflict in ${file}: the injection markers or CSP meta tag changed`)
  const expected = activeInjectedFiles.get(file)
  if (expected && !content.includes(expected)) throw conflict()
  const records = [...content.matchAll(CSP_RECORD_RE)]
  if (records.length > 1 || (content.includes('xagent:annotate:csp:') && records.length !== 1)) throw conflict()
  if (records.length) {
    const [marker, encoded, hash, length] = records[0]!
    const start = records[0]!.index!
    const tagStart = start + marker.length
    const tagEnd = tagStart + Number(length)
    const tag = content.slice(tagStart, tagEnd)
    const originalTag = Buffer.from(encoded!, 'base64').toString('utf8')
    if (tagEnd > content.length || digest(JSON.stringify([originalTag, tag])) !== hash) throw conflict()
    if (!/^<meta\b/i.test(originalTag) || !originalTag.endsWith('>')) throw conflict()
    content = content.slice(0, start) + originalTag + content.slice(tagEnd)
  }
  const blocks = [...content.matchAll(HTML_BLOCK_RE), ...content.matchAll(JSX_BLOCK_RE)]
  const startCount = content.split('xagent:annotate:start').length - 1
  const endCount = content.split('xagent:annotate:end').length - 1
  if (blocks.length > 1 || blocks.length !== startCount || blocks.length !== endCount) throw conflict()
  if (blocks.length) {
    const block = blocks[0]![0]
    const script = /\r?\n(<script src="[^"\r\n]*"><\/script>)\r?\n/.exec(block)
    const hash = /xagent:annotate:script:([a-f0-9]{64})/.exec(block)
    if (!script || (hash && digest(script[1]!) !== hash[1])) throw conflict()
    const expectedBlock = /^\s*(?:<!--|\{\/\*)\s*xagent:annotate:start\s*(?:-->|\*\/\})\r?\n<script src="[^"\r\n]*"><\/script>\r?\n(?:(?:<!--|\{\/\*) xagent:annotate:script:[a-f0-9]{64} (?:-->|\*\/\})\r?\n)?(?:<!--|\{\/\*)\s*xagent:annotate:end\s*(?:-->|\*\/\})\s*$/
    if (!expectedBlock.test(block)) throw conflict()
  }
  return content.replace(HTML_BLOCK_RE, '').replace(JSX_BLOCK_RE, '')
}

/** Checks whether `filePath` has annotation material that needs cleanup. */
export function hasInjectedScript(filePath: string): boolean {
  if (!existsSync(filePath)) return false
  return /xagent:annotate:(?:start|end|csp:)/.test(readFileSync(filePath, 'utf8'))
}

function writeChecked(file: string, original: string, updated: string): void {
  if (readFileSync(file, 'utf8') !== original) throw new Error(`Annotation edit conflict in ${file}: the file changed during the operation`)
  writeFileSync(file, updated, 'utf8')
}

/** Injects the bridge script into the given file, replacing any prior injection. */
export function injectScript(filePath: string, scriptUrl: string): boolean {
  const file = resolve(filePath)
  if (!existsSync(file)) return false
  const origin = bridgeOrigin(scriptUrl)
  const original = readFileSync(file, 'utf8')
  const baseline = restore(original, file)
  let prepared: ReturnType<typeof prepareHtml>
  if (/\.html$/i.test(file)) {
    prepared = prepareHtml(baseline, file, origin)
  } else {
    if (/content-security-policy/i.test(baseline)) unsupported(file, 'CSP editing is only supported in static HTML')
    prepared = { content: baseline, insertAt: /<\/body>/i.exec(baseline)?.index ?? /<\/head>/i.exec(baseline)?.index ?? /<\/html>/i.exec(baseline)?.index }
  }
  const insertAt = prepared.insertAt ?? prepared.content.length
  const script = `<script src="${scriptUrl}"></script>`
  const checksum = `xagent:annotate:script:${digest(script)}`
  const marker = isJsx(file) ? `{/* ${checksum} */}` : `<!-- ${checksum} -->`
  const snippet = formatSnippet(scriptUrl, file).replace(script, `${script}\n${marker}`)
  const updated = prepared.content.slice(0, insertAt) + `\n${snippet}\n` + prepared.content.slice(insertAt)
  writeChecked(file, original, updated)
  registerExitCleanup()
  activeInjectedFiles.set(file, prepared.record)
  return true
}

/** Removes the injected bridge script and restores any CSP edit. */
export function removeScript(filePath: string): boolean {
  const file = resolve(filePath)
  if (!existsSync(file)) return false
  const original = readFileSync(file, 'utf8')
  const cleaned = restore(original, file)
  if (cleaned !== original) writeChecked(file, original, cleaned)
  activeInjectedFiles.delete(file)
  return cleaned !== original
}

/** Removes any active injections tracked in memory. */
export function cleanupAllActive(): string[] {
  const cleaned: string[] = []
  for (const file of activeInjectedFiles.keys()) {
    if (removeScript(file)) cleaned.push(file)
  }
  activeInjectedFiles.clear()
  return cleaned
}

/** Scans `cwd` for candidate entry files that have an orphaned xagent injection and cleans them up. */
export function cleanupOrphans(cwd: string): string[] {
  const cleaned: string[] = []
  for (const file of findEntryCandidates(cwd)) {
    if (hasInjectedScript(file) && removeScript(file)) cleaned.push(file)
  }
  return cleaned
}

/** Helper resolving a target file path against `cwd`. */
export function resolveTargetFile(cwd: string, targetFile?: string | null): string | null {
  if (targetFile) {
    return isAbsolute(targetFile) ? targetFile : join(cwd, targetFile)
  }
  return null
}
