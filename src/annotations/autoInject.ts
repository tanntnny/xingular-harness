import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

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

const HTML_BLOCK_RE = /[\r\n]*[ \t]*<!--\s*xagent:annotate:start\s*-->[\s\S]*?<!--\s*xagent:annotate:end\s*-->[ \t]*[\r\n]*/g
const JSX_BLOCK_RE = /[\r\n]*[ \t]*\{\/\*\s*xagent:annotate:start\s*\*\/\}[\s\S]*?\{\/\*\s*xagent:annotate:end\s*\*\/}[ \t]*[\r\n]*/g

const activeInjectedFiles = new Set<string>()
let exitHandlerRegistered = false

function registerExitCleanup(): void {
  if (exitHandlerRegistered) return
  exitHandlerRegistered = true
  const cleanup = () => {
    for (const file of activeInjectedFiles) {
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

/** Checks whether `filePath` currently has an active xagent injection. */
export function hasInjectedScript(filePath: string): boolean {
  if (!existsSync(filePath)) return false
  const content = readFileSync(filePath, 'utf8')
  return content.includes('xagent:annotate:start')
}

/** Injects the bridge script into the given file, replacing any prior injection. */
export function injectScript(filePath: string, scriptUrl: string): boolean {
  if (!existsSync(filePath)) return false
  registerExitCleanup()
  let content = readFileSync(filePath, 'utf8')
  // Strip any existing block first.
  content = content.replace(HTML_BLOCK_RE, '').replace(JSX_BLOCK_RE, '')
  const snippet = formatSnippet(scriptUrl, filePath)
  if (/<\/body>/i.test(content)) {
    content = content.replace(/<\/body>/i, `\n${snippet}\n</body>`)
  } else if (/<\/head>/i.test(content)) {
    content = content.replace(/<\/head>/i, `\n${snippet}\n</head>`)
  } else if (/<\/html>/i.test(content)) {
    content = content.replace(/<\/html>/i, `\n${snippet}\n</html>`)
  } else {
    content = `${content}\n\n${snippet}\n`
  }
  writeFileSync(filePath, content, 'utf8')
  activeInjectedFiles.add(filePath)
  return true
}

/** Removes the injected bridge script from `filePath`. */
export function removeScript(filePath: string): boolean {
  if (!existsSync(filePath)) return false
  let content = readFileSync(filePath, 'utf8')
  if (!content.includes('xagent:annotate:start')) {
    activeInjectedFiles.delete(filePath)
    return false
  }
  content = content.replace(HTML_BLOCK_RE, '').replace(JSX_BLOCK_RE, '')
  writeFileSync(filePath, content, 'utf8')
  activeInjectedFiles.delete(filePath)
  return true
}

/** Removes any active injections tracked in memory. */
export function cleanupAllActive(): string[] {
  const cleaned: string[] = []
  for (const file of activeInjectedFiles) {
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
