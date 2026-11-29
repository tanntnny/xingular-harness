import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { describe, expect, it, vi } from 'vitest'

import { createHarnessTheme } from '../theme'
import { FilesPage } from './filesPage'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)
const flush = async (): Promise<void> => { await new Promise(resolve => setTimeout(resolve, 0)) }

function host(files: Record<string, unknown>, edit?: (file: string) => Promise<void>) {
  const call = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === 'terminal.files.projects') return [{ id: 'p1', name: 'Project one', rootPath: '/work/one' }]
    if (method === 'terminal.files.list') {
      if (params.path === '') return [{ name: 'src', path: 'src', kind: 'directory', size: 0 }, { name: 'README.md', path: 'README.md', kind: 'file', size: 12 }]
      if (params.path === 'src') return [{ name: 'app.ts', path: 'src/app.ts', kind: 'file', size: 5 }]
    }
    if (method === 'terminal.files.read') return files[String(params.path)] ?? { kind: 'text', path: params.path, text: 'hello', size: 5, revision: 'rev-1' }
    if (method === 'terminal.files.write') return { path: params.path, revision: 'rev-2' }
    throw new Error(`unexpected ${method}`)
  })
  const showText = vi.fn(async () => {})
  const notify = vi.fn()
  const page = new FilesPage({ theme: () => theme, call: call as never, changed: () => {}, showText, notify, edit })
  return { page, call, showText, notify }
}

const text = (page: FilesPage): string => stripTerminalSequences(page.render(80, 20).join('\n'))

async function selectSource(page: FilesPage): Promise<void> {
  page.activate()
  await flush()
  page.handleInput('\r')
  await flush()
  page.handleInput('\x1b[B')
}

describe('the files page', () => {
  it('lists projects, then the folders and files of one, folders first', async () => {
    const { page, call } = host({})
    page.activate()
    await flush()
    expect(text(page)).toContain('Project one')
    page.handleInput('\r')
    await flush()
    expect(call).toHaveBeenCalledWith('terminal.files.list', { projectId: 'p1', path: '' })
    const rendered = text(page)
    expect(rendered).toContain('src/')
    expect(rendered).toContain('README.md')
    expect(rendered.indexOf('src/')).toBeLessThan(rendered.indexOf('README.md'))
  })

  it('specflow-07: the first rows of a project are its files, with no Spec Review entry', async () => {
    const { page } = host({})
    page.activate()
    await flush(); text(page); page.handleInput('\r'); await flush()
    const rendered = text(page)
    expect(rendered).not.toContain('Spec Review')
    expect(rendered.indexOf('src/')).toBeGreaterThanOrEqual(0)
  })

  it('keeps Enter read-only and saves a Ctrl+E edit against the revision it opened', async () => {
    const edit = vi.fn(async (file: string) => {
      expect(file).not.toBe('/work/one/README.md')
      expect(readFileSync(file, 'utf8')).toBe('hello')
      writeFileSync(file, 'next')
    })
    const { page, call, showText } = host({}, edit)
    await selectSource(page)
    expect(page.hint()).toContain('ctrl+e edit')
    page.handleInput('\r')
    await flush()
    expect(showText).toHaveBeenCalledWith('README.md', 'hello')
    expect(edit).not.toHaveBeenCalled()
    page.handleInput('\x05')
    await vi.waitFor(() => expect(text(page)).toContain('Saved README.md.'))
    expect(call).toHaveBeenCalledWith('terminal.files.write', { projectId: 'p1', path: 'README.md', text: 'next', expectedRevision: 'rev-1' })
    await vi.waitFor(() => expect(existsSync(edit.mock.calls[0]![0])).toBe(false))
  })

  it('does not retry a conflict and shows the path to the retained draft', async () => {
    const edit = vi.fn(async (file: string) => { writeFileSync(file, 'unsaved draft') })
    const { page, call, showText } = host({}, edit)
    const files = call.getMockImplementation()!
    call.mockImplementation((method, params) => {
      if (method === 'terminal.files.write') return Promise.reject(Object.assign(new Error('The file changed since you opened it.'), { code: 'file_conflict_changed' }))
      return files(method, params)
    })
    await selectSource(page)
    page.handleInput('\x05')
    await vi.waitFor(() => expect(showText).toHaveBeenCalled())
    const draft = edit.mock.calls[0]![0]
    try {
      expect(showText).toHaveBeenCalledWith('File not saved', expect.stringContaining(draft))
      expect(readFileSync(draft, 'utf8')).toBe('unsaved draft')
      expect(call.mock.calls.filter(([method]) => method === 'terminal.files.write')).toHaveLength(1)
    } finally {
      rmSync(dirname(draft), { recursive: true, force: true })
    }
  })

  it.each(['binary', 'too-large'])('does not open or edit a %s file', async kind => {
    const edit = vi.fn(async () => {})
    const { page, showText, call } = host({ 'README.md': { kind, path: 'README.md', size: 2048 } }, edit)
    await selectSource(page)
    page.handleInput('\r')
    await flush()
    page.handleInput('\x05')
    await flush()
    expect(showText).not.toHaveBeenCalled()
    expect(text(page)).toContain(kind === 'binary' ? 'binary file' : 'larger than the text limit')
    expect(edit).not.toHaveBeenCalled()
    expect(call.mock.calls.some(([method]) => method === 'terminal.files.write')).toBe(false)
  })

  it('does not write when the editor leaves the copy unchanged', async () => {
    const edit = vi.fn(async (_file: string) => {})
    const { page, call } = host({}, edit)
    await selectSource(page)
    page.handleInput('\x05')
    await vi.waitFor(() => expect(text(page)).toContain('No change.'))
    expect(call.mock.calls.some(([method]) => method === 'terminal.files.write')).toBe(false)
    await vi.waitFor(() => expect(existsSync(edit.mock.calls[0]![0])).toBe(false))
  })
})
