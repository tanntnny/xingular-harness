import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { configPath, readBrowserConfig, savedBrowserBackend, writeBrowserConfig } from './config'

const folders: string[] = []
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })

function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'xh-browser-config-'))
  folders.push(dir)
  return dir
}

describe('the browser backend choice', () => {
  it('is not made by saving another setting, so a host browser stays the default', () => {
    const dir = stateDir()
    writeBrowserConfig(dir, { allowPrivate: true })
    expect(savedBrowserBackend(dir)).toBeNull()
    expect(readBrowserConfig(dir)).toMatchObject({ backend: 'isolated', backendChosen: false, allowPrivate: true })
    expect(JSON.parse(readFileSync(configPath(dir), 'utf8'))).not.toHaveProperty('backend')
  })

  it('does not count an isolated backend that an earlier version saved beside another setting', () => {
    const dir = stateDir()
    writeFileSync(configPath(dir), JSON.stringify({ backend: 'isolated', headed: false, cdpUrl: null, executablePath: null, allowPrivate: true, allowedDomains: [] }))
    expect(savedBrowserBackend(dir)).toBeNull()
    expect(readBrowserConfig(dir).backendChosen).toBe(false)
  })

  it('is kept once a person chooses, across later changes to other settings', () => {
    for (const backend of ['isolated', 'brave', 'host'] as const) {
      const dir = stateDir()
      writeBrowserConfig(dir, { backend })
      writeBrowserConfig(dir, { allowPrivate: true })
      expect(savedBrowserBackend(dir)).toBe(backend)
      expect(readBrowserConfig(dir)).toMatchObject({ backend, backendChosen: true, allowPrivate: true })
    }
  })

  it('honours Brave and the host browser saved before choices were marked', () => {
    const dir = stateDir()
    writeFileSync(configPath(dir), JSON.stringify({ backend: 'brave' }))
    expect(savedBrowserBackend(dir)).toBe('brave')
  })

  it('ignores a backend that is not one of the choices', () => {
    const dir = stateDir()
    writeBrowserConfig(dir, { backend: 'elsewhere' as never })
    expect(savedBrowserBackend(dir)).toBeNull()
  })
})
