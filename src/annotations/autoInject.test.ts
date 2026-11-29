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

  const origin = 'http://127.0.0.1:8888'
  const bridge = `${origin}/page-notes.js?token=test`
  const meta = (policy: string) => `<META data-label="x > y" CONTENT="${policy}" HTTP-EQUIV='Content-Security-Policy'>`
  const html = (head: string) => `<!doctype html>\r\n<html><head>${head}</head>\r\n<body>\r\nHello\r\n\r\n</body></html>\r\n`
  const fixture = (content: string, name = 'index.html') => {
    const dir = mkdtempSync(join(tmpdir(), 'auto-inject-'))
    const file = join(dir, name)
    writeFileSync(file, content)
    return { dir, file, read: () => readFileSync(file, 'utf8') }
  }

  it.each([
    ["default-src 'self'; img-src data:", `default-src 'self'; img-src data:; script-src-elem 'self' ${origin}; connect-src 'self' ${origin}`],
    ["default-src 'none'; script-src https://scripts.example; connect-src 'none'", `default-src 'none'; script-src https://scripts.example; connect-src ${origin}; script-src-elem https://scripts.example ${origin}`],
    ["script-src 'none'; script-src-elem 'self'; connect-src", `script-src 'none'; script-src-elem 'self' ${origin}; connect-src ${origin}`],
    ["img-src 'none'", "img-src 'none'"],
    [`script-src-elem ${origin}; connect-src ${origin}`, `script-src-elem ${origin}; connect-src ${origin}`]
  ])('uses effective source lists for %s and restores exact bytes', (policy, patched) => {
    const original = html(meta(policy))
    const { file, read } = fixture(original)
    expect(injectScript(file, bridge)).toBe(true)
    expect(read()).toContain(meta(patched))
    expect(read().includes('xagent:annotate:csp:')).toBe(patched !== policy)
    expect(removeScript(file)).toBe(true)
    expect(read()).toBe(original)
  })

  it('ignores fake tags in comments and script text, and inserts at the real body end', () => {
    const original = html(`<!-- ${meta("default-src 'none'")} </body> --><script>const s = '</body>'</script>`)
    const { file, read } = fixture(original)
    injectScript(file, bridge)
    expect(read()).not.toContain('xagent:annotate:csp:')
    expect(read()).toContain('<!-- xagent:annotate:end -->\n</body>')
    removeScript(file)
    expect(read()).toBe(original)
  })

  it.each([
    html(meta("default-src 'none'") + meta("connect-src 'none'")),
    html(meta("script-src 'nonce-abc' 'strict-dynamic'")),
    html(meta("script-src 'self'; SCRIPT-SRC 'none'")),
    html(meta("default-src 'self', script-src 'none'")),
    html(meta('default-src &#39;none&#39;')),
    html(meta('{{ policy }}')),
    html('<meta http-equiv="Content-Security-Policy" content=default-src>'),
    html('<meta http-equiv="Content-Security-Policy" content="default-src" CONTENT="script-src">'),
    html('<meta http-equiv="{{ equiv }}" content="default-src">'),
    html(`<template>${meta("default-src 'none'")}</template>`),
    `<html><body>${meta("default-src 'none'")}</body></html>`
  ])('rejects unsupported CSP without changing the file: %s', (original) => {
    const { file, read } = fixture(original)
    expect(() => injectScript(file, bridge)).toThrow('Unsupported annotation CSP')
    expect(read()).toBe(original)
  })

  it('rejects CSP in framework source without changing it', () => {
    const original = `export default () => <html><head>${meta("default-src 'none'")}</head></html>`
    const { file, read } = fixture(original, 'layout.tsx')
    expect(() => injectScript(file, bridge)).toThrow('only supported in static HTML')
    expect(read()).toBe(original)
  })

  it.each([
    'http://localhost:8888/page-notes.js', 'http://127.1:8888/page-notes.js',
    'https://127.0.0.1:8888/page-notes.js', 'http://127.0.0.1:65536/page-notes.js',
    'http://127.0.0.1/page-notes.js', 'http://127.0.0.1:8888@elsewhere.test/page-notes.js',
    `${origin}/other.js`, `${bridge}\n`, `${bridge}&extra="value"`
  ])('rejects a non-bridge URL without writing: %s', (url) => {
    const original = html(meta("default-src 'none'"))
    const { file, read } = fixture(original)
    expect(() => injectScript(file, url)).toThrow('Annotation bridge URL')
    expect(read()).toBe(original)
  })

  it('reinjection replaces the old CSP origin and retains unrelated edits', () => {
    const original = html(meta("default-src 'none'; style-src 'self'"))
    const { file, read } = fixture(original)
    injectScript(file, bridge)
    writeFileSync(file, read().replace('Hello', 'Edited'))
    const next = 'http://127.0.0.1:9999'
    injectScript(file, `${next}/page-notes.js`)
    expect(read()).toContain(`script-src-elem ${next}; connect-src ${next}`)
    expect(read()).not.toContain(origin)
    expect(cleanupAllActive()).toContain(file)
    expect(read()).toBe(original.replace('Hello', 'Edited'))
  })

  it('restores an orphaned CSP edit from disk even if the script block is gone', () => {
    const original = html(meta("default-src 'none'"))
    const source = fixture(original)
    injectScript(source.file, bridge)
    const orphan = fixture(source.read().replace(/\n<!-- xagent:annotate:start -->[\s\S]*?<!-- xagent:annotate:end -->\n/, ''))
    removeScript(source.file)
    expect(hasInjectedScript(orphan.file)).toBe(true)
    expect(cleanupOrphans(orphan.dir)).toEqual([orphan.file])
    expect(orphan.read()).toBe(original)
  })

  it('reports conflicts without overwriting CSP edits on cleanup or reinjection', () => {
    const { file, read } = fixture(html(meta("default-src 'none'")))
    injectScript(file, bridge)
    const injected = read()
    const edited = injected.replace('default-src', 'img-src')
    writeFileSync(file, edited)
    const orphan = fixture(edited)
    try {
      expect(() => removeScript(file)).toThrow('Annotation cleanup conflict')
      expect(() => injectScript(file, bridge)).toThrow('Annotation cleanup conflict')
      expect(() => cleanupOrphans(orphan.dir)).toThrow('Annotation cleanup conflict')
      expect(read()).toBe(edited)
      expect(orphan.read()).toBe(edited)
    } finally {
      writeFileSync(file, injected)
      removeScript(file)
    }
  })

  it('reports orphan conflicts when the bridge script was edited', () => {
    const original = html(meta("default-src 'none'"))
    const source = fixture(original)
    injectScript(source.file, bridge)
    const edited = source.read().replace('token=test', 'token=changed')
    const orphan = fixture(edited)
    removeScript(source.file)
    expect(() => cleanupOrphans(orphan.dir)).toThrow('Annotation cleanup conflict')
    expect(orphan.read()).toBe(edited)
  })

})
