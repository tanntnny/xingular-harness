import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  cleanupAllActive,
  cleanupOrphans,
  discoverEntryCandidates,
  findEntryCandidates,
  findPrimaryEntryFile,
  hasInjectedScript,
  injectScript,
  removeScript,
  resolveTargetFile
} from './autoInject'

describe('autoInject', () => {
  it('discovers candidate entry files in priority order', () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-inject-'))
    writeFileSync(join(dir, 'index.html'), '<html><body>Hello</body></html>')
    writeFileSync(join(dir, 'about.html'), '<html><body>About</body></html>')
    expect(findPrimaryEntryFile(dir)).toBe(join(dir, 'about.html'))
    expect(findEntryCandidates(dir)).toEqual([join(dir, 'about.html'), join(dir, 'index.html')])
  })

  it('finds nested frontends without following symlinks or scanning build directories', () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-inject-'))
    for (const path of ['apps/landing', 'apps/admin', 'node_modules/other', '.hidden']) {
      mkdirSync(join(dir, path), { recursive: true })
      writeFileSync(join(dir, path, 'index.html'), '<body></body>')
    }
    symlinkSync(join(dir, 'apps/landing'), join(dir, 'linked'))
    expect(discoverEntryCandidates(dir)).toEqual({ files: [join(dir, 'apps/admin/index.html'), join(dir, 'apps/landing/index.html')], incomplete: false })
    expect(discoverEntryCandidates(join(dir, 'missing')).incomplete).toBe(true)
    expect(resolveTargetFile(dir)).toBeNull()
    const admin = resolveTargetFile(dir, 'apps/admin/index.html')!
    injectScript(admin, 'http://127.0.0.1:8888/page-notes.js')
    expect(readFileSync(admin, 'utf8')).toContain('xagent:annotate:start')
    expect(readFileSync(join(dir, 'apps/landing/index.html'), 'utf8')).not.toContain('xagent:annotate')
    removeScript(admin)
  })

  it('injects into HTML before body, detects injection, and removes cleanly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-inject-'))
    const file = join(dir, 'index.html')
    writeFileSync(file, '<html><head><title>Test</title></head><body><h1>Content</h1></body></html>\n')

    expect(hasInjectedScript(file)).toBe(false)
    const injected = injectScript(file, 'http://127.0.0.1:8888/page-notes.js?token=xyz')
    expect(injected).toBe(true)
    expect(hasInjectedScript(file)).toBe(true)

    const withScript = readFileSync(file, 'utf8')
    expect(withScript).toContain('<!-- xagent:annotate:start -->')
    expect(withScript).toContain('<script src="http://127.0.0.1:8888/page-notes.js?token=xyz"></script>')
    expect(withScript).toContain('<!-- xagent:annotate:end -->\n</body>')

    // Calling inject again updates cleanly without duplicating blocks
    injectScript(file, 'http://127.0.0.1:9999/page-notes.js?token=abc')
    const updated = readFileSync(file, 'utf8')
    expect(updated.match(/xagent:annotate:start/g)?.length).toBe(1)
    expect(updated).toContain('9999')
    expect(updated).not.toContain('8888')

    // Remove script
    const removed = removeScript(file)
    expect(removed).toBe(true)
    expect(hasInjectedScript(file)).toBe(false)
    const cleaned = readFileSync(file, 'utf8')
    expect(cleaned).not.toContain('xagent:annotate')
    expect(cleaned).toContain('<body><h1>Content</h1></body>')
  })

  it('injects into JSX/TSX with JSX comment syntax', () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-inject-'))
    const file = join(dir, 'layout.tsx')
    writeFileSync(file, 'export default function RootLayout({ children }) {\n  return (\n    <html>\n      <body>{children}</body>\n    </html>\n  )\n}\n')

    injectScript(file, 'http://127.0.0.1:8888/page-notes.js?token=xyz')
    const content = readFileSync(file, 'utf8')
    expect(content).toContain('{/* xagent:annotate:start */}')
    expect(content).toContain('<script src="http://127.0.0.1:8888/page-notes.js?token=xyz"></script>')
    expect(content).toContain('{/* xagent:annotate:end */}\n</body>')

    removeScript(file)
    expect(readFileSync(file, 'utf8')).not.toContain('xagent:annotate')
  })

  it('cleans up orphaned injections from crashed/interrupted sessions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-inject-'))
    const file = join(dir, 'index.html')
    writeFileSync(file, '<html><body><!-- xagent:annotate:start -->\n<script src="old"></script>\n<!-- xagent:annotate:end -->\n<h1>Old</h1></body></html>')
    expect(hasInjectedScript(file)).toBe(true)

    const cleaned = cleanupOrphans(dir)
    expect(cleaned).toEqual([file])
    expect(hasInjectedScript(file)).toBe(false)
  })

  it('cleans up all active registered files with cleanupAllActive', () => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-inject-'))
    const file = join(dir, 'index.html')
    writeFileSync(file, '<html><body>Hello</body></html>')
    injectScript(file, 'http://127.0.0.1:8888/page-notes.js')
    expect(hasInjectedScript(file)).toBe(true)

    cleanupAllActive()
    expect(hasInjectedScript(file)).toBe(false)
  })
})
