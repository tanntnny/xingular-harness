import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { HarnessError } from '../core/errors'
import { PROTOCOL_VERSION, RpcPeer } from '../server/rpc'
import { writeJson } from '../core/fs'
import { filesMethods } from './methods'
import { MAX_TEXT_BYTES, createEntry, deleteEntry, listDirectory, projectFolder, readFile, renameEntry, searchNames, writeFile } from './projectFiles'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

/** A data root with one registered project whose folder is a real directory, plus an outside secret. */
function fixture(): { data: string; project: string; outside: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'files-')))
  dirs.push(base)
  const data = join(base, 'data')
  const project = join(base, 'project')
  const outside = join(base, 'outside')
  for (const dir of [data, project, outside]) mkdirSync(dir)
  writeJson(join(data, 'projects.json'), [{ id: 'p1', name: 'Project one', rootPath: project, autoMaintenance: false, createdAt: '2026-11-15T00:00:00.000Z', slug: 'project-one' }])
  writeFileSync(join(outside, 'secret.txt'), 'outside text')
  return { data, project, outside }
}

describe('listing and reading', () => {
  it('lists folders first, then names, hides .git, and lists symlinks without following them', () => {
    const { project, outside } = fixture()
    mkdirSync(join(project, 'src'))
    mkdirSync(join(project, '.git'))
    writeFileSync(join(project, 'README.md'), '# hi')
    writeFileSync(join(project, 'app.ts'), 'export {}')
    symlinkSync(join(outside, 'secret.txt'), join(project, 'link.txt'))
    const entries = listDirectory(project)
    expect(entries.map(entry => [entry.name, entry.kind])).toEqual([
      ['src', 'directory'], ['app.ts', 'file'], ['link.txt', 'symlink'], ['README.md', 'file']
    ])
    expect(listDirectory(project, 'src')).toEqual([])
  })

  it('reads text, reports binary content by size only, and never loads a file over the text limit', () => {
    const { project } = fixture()
    writeFileSync(join(project, 'notes.md'), 'hello')
    writeFileSync(join(project, 'image.png'), Buffer.from([0x89, 0x50, 0x00, 0x47]))
    writeFileSync(join(project, 'big.txt'), Buffer.alloc(MAX_TEXT_BYTES + 1, 'a'))
    expect(readFile(project, 'notes.md')).toMatchObject({ kind: 'text', path: 'notes.md', text: 'hello', size: 5 })
    expect(readFile(project, 'image.png')).toMatchObject({ kind: 'binary', path: 'image.png' })
    expect(readFile(project, 'big.txt')).toMatchObject({ kind: 'too-large', path: 'big.txt', size: MAX_TEXT_BYTES + 1 })
  })
})

describe('containment', () => {
  it('refuses absolute paths and paths that climb out of the project', () => {
    const { project, outside } = fixture()
    for (const bad of [join(outside, 'secret.txt'), '../outside/secret.txt', 'src/../../outside/secret.txt']) {
      expect(() => readFile(project, bad)).toThrow(HarnessError)
      expect(() => listDirectory(project, bad)).toThrow(HarnessError)
      expect(() => writeFile(project, bad, 'x')).toThrow(HarnessError)
      expect(() => createEntry(project, bad, 'file')).toThrow(HarnessError)
    }
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('outside text')
  })

  it('refuses a symlink that points outside, for reads, listings and writes through it', () => {
    const { project, outside } = fixture()
    symlinkSync(join(outside, 'secret.txt'), join(project, 'link.txt'))
    symlinkSync(outside, join(project, 'outside-dir'))
    expect(() => readFile(project, 'link.txt')).toThrow(/outside the project/)
    expect(() => listDirectory(project, 'outside-dir')).toThrow(/outside the project/)
    expect(() => writeFile(project, 'link.txt', 'pwned')).toThrow(HarnessError)
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('outside text')
  })

  it('deletes a symlink as the link, leaving its target in place', () => {
    const { project, outside } = fixture()
    symlinkSync(join(outside, 'secret.txt'), join(project, 'link.txt'))
    deleteEntry(project, 'link.txt')
    expect(existsSync(join(project, 'link.txt'))).toBe(false)
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('outside text')
  })
})

describe('changes', () => {
  it('writes text, replacing an existing file, and needs its folder to exist', () => {
    const { project } = fixture()
    mkdirSync(join(project, 'src'))
    expect(writeFile(project, 'src/app.ts', 'one')).toMatchObject({ path: 'src/app.ts', kind: 'file' })
    writeFile(project, 'src/app.ts', 'two')
    expect(readFileSync(join(project, 'src/app.ts'), 'utf8')).toBe('two')
    expect(() => writeFile(project, 'missing/app.ts', 'x')).toThrow(/folder for that file does not exist/)
    expect(() => writeFile(project, 'src', 'x')).toThrow(/is a folder/)
    expect(() => writeFile(project, 'big.txt', 'a'.repeat(MAX_TEXT_BYTES + 1))).toThrow(/2 MiB/)
  })

  it('returns a fresh revision matching the next read and preserves executable permissions', () => {
    const { project } = fixture()
    const path = 'script.sh'
    const original = writeFile(project, path, 'one')
    if (process.platform !== 'win32') chmodSync(join(project, path), 0o754)
    const read = readFile(project, path)
    expect(read).toMatchObject({ kind: 'text', revision: expect.any(String) })
    if (read.kind !== 'text') throw new Error('Expected text')
    if (process.platform !== 'win32') expect(read.revision).not.toBe(original.revision)
    const saved = writeFile(project, path, 'two', read.revision)
    expect(saved).toMatchObject({ path, kind: 'file', size: 3 })
    expect(saved.revision).not.toBe(read.revision)
    expect(readFile(project, path)).toMatchObject({ text: 'two', revision: saved.revision })
    const sameBytes = writeFile(project, path, 'two', saved.revision)
    expect(sameBytes.revision).not.toBe(saved.revision)
    expect(readFile(project, path)).toMatchObject({ revision: sameBytes.revision })
    if (process.platform !== 'win32') expect(statSync(join(project, path)).mode & 0o777).toBe(0o754)
    expect(listDirectory(project).map(entry => entry.name)).toEqual([path])
  })

  it('rejects in-place changes and same-content replacements without overwriting them', () => {
    const { project } = fixture()
    const path = 'a.txt'
    const { revision } = writeFile(project, path, 'old')
    writeFileSync(join(project, path), 'new')
    expect(() => writeFile(project, path, 'draft', revision)).toThrow(expect.objectContaining({ code: 'file_conflict_changed' }))
    expect(readFileSync(join(project, path), 'utf8')).toBe('new')
    const { revision: next } = writeFile(project, path, 'same')
    writeFileSync(join(project, 'replacement'), 'same')
    renameSync(join(project, 'replacement'), join(project, path))
    expect(() => writeFile(project, path, 'draft', next)).toThrow(expect.objectContaining({ code: 'file_conflict_changed' }))
    expect(readFileSync(join(project, path), 'utf8')).toBe('same')
  })

  it('does not recreate a deleted file, including through an unchanged dangling symlink', () => {
    const { project } = fixture()
    const { revision } = writeFile(project, 'a.txt', 'original')
    symlinkSync('a.txt', join(project, 'alias.txt'))
    const read = readFile(project, 'alias.txt')
    if (read.kind !== 'text') throw new Error('Expected text')
    rmSync(join(project, 'a.txt'))
    expect(() => writeFile(project, 'a.txt', 'draft', revision)).toThrow(expect.objectContaining({ code: 'file_conflict_deleted' }))
    expect(() => writeFile(project, 'alias.txt', 'draft', read.revision)).toThrow(expect.objectContaining({ code: 'file_conflict_deleted' }))
    expect(listDirectory(project)).toMatchObject([{ path: 'alias.txt', kind: 'symlink' }])
  })

  it('binds revisions to the requested path and destination, including symlink redirections outside the project', () => {
    const { project, outside } = fixture()
    writeFile(project, 'a.txt', 'same')
    writeFile(project, 'b.txt', 'same')
    symlinkSync('a.txt', join(project, 'alias.txt'))
    const read = readFile(project, 'alias.txt')
    if (read.kind !== 'text') throw new Error('Expected text')
    const saved = writeFile(project, 'alias.txt', 'same', read.revision)
    expect(readFile(project, 'alias.txt')).toMatchObject({ revision: saved.revision })
    expect(() => writeFile(project, 'a.txt', 'draft', saved.revision)).toThrow(expect.objectContaining({ code: 'file_conflict_retargeted' }))
    for (const destination of ['b.txt', 'missing.txt', join(outside, 'secret.txt')]) {
      rmSync(join(project, 'alias.txt'))
      symlinkSync(destination, join(project, 'alias.txt'))
      expect(() => writeFile(project, 'alias.txt', 'draft', saved.revision)).toThrow(expect.objectContaining({ code: 'file_conflict_retargeted' }))
    }
    expect(readFileSync(join(project, 'b.txt'), 'utf8')).toBe('same')
    expect(existsSync(join(project, 'missing.txt'))).toBe(false)
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('outside text')
  })

  it('creates an empty file or a folder, and never replaces an existing name', () => {
    const { project } = fixture()
    expect(createEntry(project, 'new.md', 'file')).toMatchObject({ path: 'new.md', kind: 'file', size: 0 })
    expect(createEntry(project, 'docs', 'directory')).toMatchObject({ path: 'docs', kind: 'directory' })
    expect(() => createEntry(project, 'new.md', 'file')).toThrow(/already exists/)
    expect(() => createEntry(project, 'docs', 'file')).toThrow(/already exists/)
  })

  it('renames inside the project and refuses moves out or onto an existing name', () => {
    const { project, outside } = fixture()
    writeFileSync(join(project, 'a.txt'), 'a')
    writeFileSync(join(project, 'b.txt'), 'b')
    expect(renameEntry(project, 'a.txt', 'c.txt')).toMatchObject({ path: 'c.txt' })
    expect(existsSync(join(project, 'c.txt'))).toBe(true)
    expect(() => renameEntry(project, 'c.txt', '../escaped.txt')).toThrow(HarnessError)
    expect(() => renameEntry(project, 'c.txt', join(outside, 'x.txt'))).toThrow(HarnessError)
    expect(() => renameEntry(project, 'c.txt', 'b.txt')).toThrow(/already exists/)
    expect(existsSync(join(outside, 'x.txt'))).toBe(false)
  })

  it('deletes a folder with its contents, and never the project folder itself', () => {
    const { project } = fixture()
    mkdirSync(join(project, 'build'))
    writeFileSync(join(project, 'build/out.js'), '')
    deleteEntry(project, 'build')
    expect(existsSync(join(project, 'build'))).toBe(false)
    expect(() => deleteEntry(project, '.')).toThrow(HarnessError)
    expect(() => deleteEntry(project, '')).toThrow(HarnessError)
    expect(existsSync(project)).toBe(true)
  })
})

describe('search', () => {
  it('finds names case-insensitively and skips .git, node_modules and symlinked folders', () => {
    const { project, outside } = fixture()
    mkdirSync(join(project, 'src'))
    mkdirSync(join(project, 'node_modules'))
    mkdirSync(join(project, '.git'))
    writeFileSync(join(project, 'src/Login.tsx'), '')
    writeFileSync(join(project, 'node_modules/login.js'), '')
    writeFileSync(join(project, '.git/login'), '')
    writeFileSync(join(outside, 'login-outside.txt'), '')
    symlinkSync(outside, join(project, 'linked'))
    const { results, truncated } = searchNames(project, 'LOGIN')
    expect(results.map(entry => entry.path)).toEqual(['src/Login.tsx'])
    expect(truncated).toBe(false)
    expect(() => searchNames(project, '   ')).toThrow(/needs some text/)
  })
})

describe('the project a request names', () => {
  it('resolves only registered projects, and reports a missing folder', () => {
    const { data, project } = fixture()
    expect(projectFolder(data, 'p1')).toBe(project)
    expect(() => projectFolder(data, 'nope')).toThrow(HarnessError)
    rmSync(project, { recursive: true })
    expect(() => projectFolder(data, 'p1')).toThrow(/unavailable/)
  })

  it('serves the same operations through the method table the host and terminal share', () => {
    const { data, project } = fixture()
    writeFileSync(join(project, 'a.md'), '# A')
    const methods = filesMethods(() => data)
    expect(methods['files.projects']!({})).toEqual([{ id: 'p1', name: 'Project one', rootPath: project }])
    expect(methods['files.list']!({ projectId: 'p1', path: '' })).toEqual([expect.objectContaining({ name: 'a.md' })])
    expect(methods['files.read']!({ projectId: 'p1', path: 'a.md' })).toMatchObject({ kind: 'text', text: '# A' })
    expect(methods['files.create']!({ projectId: 'p1', path: 'b.md', kind: 'file' })).toMatchObject({ path: 'b.md' })
    expect(() => methods['files.create']!({ projectId: 'p1', path: 'c', kind: 'link' })).toThrow(/kind must be/)
    expect(() => methods['files.write']!({ projectId: 'p1', path: 'b.md' })).toThrow(/text is required/)
    for (const expectedRevision of [null, '', 42]) {
      expect(() => methods['files.write']!({ projectId: 'p1', path: 'b.md', text: 'x', expectedRevision })).toThrow(/expectedRevision/)
    }
    expect(() => methods['files.list']!({ projectId: 'missing', path: '' })).toThrow(HarnessError)
  })

  it('sends a typed conflict over the host RPC', async () => {
    const { data, project } = fixture()
    const { revision } = writeFile(project, 'a.md', '# A')
    writeFileSync(join(project, 'a.md'), '# B')
    let receive!: (line: string) => void
    const reply = await new Promise<string>(resolve => {
      const peer = new RpcPeer({ write: resolve, onLine: listener => { receive = listener } })
      peer.handle('files.write', filesMethods(() => data)['files.write']!)
      receive(JSON.stringify({ v: PROTOCOL_VERSION, id: 'save', method: 'files.write', params: { projectId: 'p1', path: 'a.md', text: '# Draft', expectedRevision: revision } }))
    })
    expect(JSON.parse(reply)).toMatchObject({ id: 'save', error: { code: 'file_conflict_changed' } })
    expect(readFileSync(join(project, 'a.md'), 'utf8')).toBe('# B')
  })
})
