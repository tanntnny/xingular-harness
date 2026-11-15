import type { Theme } from '@earendil-works/pi-coding-agent'
import { stripTerminalSequences } from '@earendil-works/pi-tui'
import { describe, expect, it, vi } from 'vitest'

import { createHarnessTheme } from '../theme'
import { VariantPage } from './variantPage'

const theme = createHarnessTheme({ getColorMode: () => 'truecolor' } as Theme)

function setup() {
  const calls: string[] = []
  const call = vi.fn(async (method: string) => {
    calls.push(method)
    if (method === 'terminal.variant.state') return { scope: 'scope', pinned: 'pinned', head: 'latest' }
    if (method === 'terminal.variant.lineage') return { entries: [{ fingerprint: 'latest', source: { kind: 'changed' }, createdAt: '2026-05-01T10:30:00Z', tags: [] }] }
    if (method === 'terminal.refine.list') return { refinements: [] }
    if (method === 'terminal.refine.library') return []
    if (method === 'terminal.browser.snapshot') return { items: [{ id: 'variant:systemprompt.md', section: 'variant', name: 'systemprompt.md', description: 'c1 · System prompt: Role and procedure.' }] }
    if (method === 'terminal.browser.read') return { content: 'Inspectable variant text.' }
    if (method === 'terminal.variant.compare') return { files: [{ path: 'systemprompt.md', before: 'old', after: 'new' }, { path: 'guardrails.md', before: 'a', after: 'b' }] }
    return undefined
  }) as unknown as ConstructorParameters<typeof VariantPage>[0]['call']
  const showText = vi.fn(async (_title: string, _text: string) => {})
  const select = vi.fn(async () => 'Read pinned component')
  const compareVersions = vi.fn(async (_from: string, _to: string) => {})
  const page = new VariantPage({
    theme: () => theme,
    call,
    ui: { select, confirm: vi.fn(async () => true), notify: vi.fn() },
    changed: vi.fn(),
    manageVersions: vi.fn(async () => {}),
    compareVersions,
    refine: vi.fn(async () => {}),
    showText
  })
  page.focused = true
  return { page, calls, call, showText, select, compareVersions }
}

const plain = (page: VariantPage) => page.render(100, 28).map(stripTerminalSequences).join('\n')

async function ready() {
  const result = setup()
  result.page.activate()
  await vi.waitFor(() => expect(plain(result.page)).toContain('System prompt'))
  return result
}

describe('Variant management page', () => {
  it('shows all eight inspect-only components and version status', async () => {
    const { page } = await ready()
    expect(page.tabs().map(tab => tab.title)).toEqual(['Components', 'Versions', 'Refinements', 'Variant library'])
    expect(plain(page)).toContain('System prompt')
    expect(plain(page)).toContain('Guardrails')
    expect(plain(page)).toContain('Plugins')
    expect(plain(page)).toContain('pinned running')
    expect(plain(page)).toContain('latest latest')
  })

  it('reuses version comparison for the pinned and latest versions', async () => {
    const { page, select, showText, calls } = await ready()
    select.mockResolvedValueOnce('Compare pinned and latest saved versions')
    page.handleInput('\r')
    await vi.waitFor(() => expect(showText).toHaveBeenCalledWith('System prompt · pinned → latest', expect.stringContaining('- old\n+ new')))
    expect(showText.mock.calls[0]?.[1]).not.toContain('guardrails.md')
    expect(calls).not.toContain('terminal.browser.read')
  })

  it('inspects component files without exposing an edit action', async () => {
    const { page, calls, showText } = await ready()
    page.handleInput('\r')
    await vi.waitFor(() => expect(showText).toHaveBeenCalledWith('System prompt · systemprompt.md', '━━ systemprompt.md\nInspectable variant text.'))
    expect(calls).toContain('terminal.browser.read')
    expect(calls.some(method => /\.(?:save|write|edit|restore)$/.test(method))).toBe(false)
  })
})
