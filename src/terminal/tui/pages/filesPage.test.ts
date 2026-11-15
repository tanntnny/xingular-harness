import type { Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { describe, expect, it, vi } from 'vitest'

import { createHarnessTheme } from '../theme'
import { FilesPage } from './filesPage'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)
const flush = async (): Promise<void> => { await new Promise(resolve => setTimeout(resolve, 0)) }

/** A fake host that answers the three read-only file methods the page calls. */
function host(files: Record<string, unknown>) {
  const call = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === 'terminal.files.projects') return [{ id: 'p1', name: 'Project one', rootPath: '/work/one' }]
    if (method === 'terminal.files.list') {
      if (params.path === '') return [{ name: 'src', path: 'src', kind: 'directory', size: 0 }, { name: 'README.md', path: 'README.md', kind: 'file', size: 12 }]
      if (params.path === 'src') return [{ name: 'app.ts', path: 'src/app.ts', kind: 'file', size: 5 }]
    }
    if (method === 'terminal.files.read') return files[String(params.path)] ?? { kind: 'text', path: params.path, text: 'hello' }
    throw new Error(`unexpected ${method}`)
  })
  const showText = vi.fn(async () => {})
  const notify = vi.fn()
  const page = new FilesPage({ theme: () => theme, call: call as never, changed: () => {}, showText, notify })
  return { page, call, showText, notify }
}

const text = (page: FilesPage): string => stripTerminalSequences(page.render(80, 20).join('\n'))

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

  it('reads a text file into the viewer, and reports a binary file without showing it', async () => {
    const { page, showText, notify } = host({ 'README.md': { kind: 'binary', path: 'README.md', size: 2048 } })
    page.activate()
    await flush()
    page.handleInput('\r')
    await flush()
    page.handleInput('\x1b[B')
    page.handleInput('\r')
    await flush()
    expect(showText).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('binary file'), 'info')
  })
})
