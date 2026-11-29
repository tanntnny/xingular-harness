import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { artifactMethods } from '../../../artifacts/serverMethods'
import { artifactShareMethods } from '../../../artifacts/share/methods'
import { ArtifactSharing } from '../../../artifacts/share/service'
import { LocalArtifactStore } from '../../../artifacts/store'
import { qrLines } from '../qr'
import { createHarnessTheme } from '../theme'
import { ArtifactsPage } from './artifactsPage'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)
const text = (lines: string[]) => lines.map((line) => stripTerminalSequences(line)).join('\n')
const settle = async () => { for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setTimeout(resolve, 5)) }

describe('share-09: sharing from the terminal Artifacts page', () => {
  let root: string
  let store: LocalArtifactStore
  let sharing: ArtifactSharing

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'harness-artifacts-page-'))
    store = new LocalArtifactStore(() => root, (id) => { void sharing?.artifactChanged(id) })
    sharing = new ArtifactSharing({ stateDir: join(root, 'state'), store: () => store, options: { addresses: () => [{ kind: 'lan', address: '192.168.1.20', family: 'IPv4', interface: 'en0' }], bindHost: '127.0.0.1', port: 0 } })
  })
  afterEach(async () => {
    await sharing.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('shares an artifact, shows its link and QR code, and stops it', async () => {
    await store.create({ type: 'web', title: 'Demo page', files: [{ path: 'index.html', text: '<p>Hi</p>' }], author: { kind: 'person' } })
    const methods = { ...artifactMethods(() => store), ...artifactShareMethods(() => sharing) }
    const call = vi.fn(async (method: string, params?: Record<string, unknown>) => methods[method.slice('terminal.'.length)]!(params ?? {}))
    const select = vi.fn(async () => 'Share on network' as string | undefined)
    const confirm = vi.fn(async () => true)
    const page = new ArtifactsPage({
      theme: () => theme, call: call as never, changed: () => undefined, showText: async () => undefined, cwd: () => root,
      ui: { select, confirm, input: async () => undefined, notify: vi.fn() }
    })
    page.activate()
    await settle()

    page.handleInput('\r')
    await settle()
    const [share] = await sharing.list()
    expect(share?.url).toBeTruthy()
    const shown = page.render(120, 60)
    expect(text(shown)).toContain(share!.url!)
    expect(text(shown)).toContain('same Wi-Fi')
    const qr = qrLines(share!.url!).map((line) => stripTerminalSequences(line))
    expect(text(shown)).toContain(qr[2]!)
    expect(page.hint()).toContain('s stop sharing')

    page.handleInput('\r')
    expect(text(page.render(120, 30))).toContain('Web · Shared')

    page.handleInput('\r')
    await settle()
    page.handleInput('s')
    await settle()
    expect(confirm).toHaveBeenCalled()
    expect(await sharing.list()).toEqual([])
    expect(text(page.render(120, 30))).not.toContain('Shared')
  })
})
