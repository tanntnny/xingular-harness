import { describe, expect, it, vi } from 'vitest'
import { MAX_WIDGET_HTML, RENDER_WIDGET, renderWidgetTool, widgetDocument, widgetFallback } from './widget'

describe('render_widget', () => {
  it('saves a visual as a Web artifact and announces it', async () => {
    const emit = vi.fn()
    const onSave = vi.fn(async () => ({ id: 'art-1', revision: 'a'.repeat(64) }))
    const tool = renderWidgetTool({ emit }, onSave)
    expect(tool.name).toBe(RENDER_WIDGET)
    const result = await tool.execute({ title: 'Compound interest', html: '<canvas id="c"></canvas>', description: 'Growth of $1,000 over 30 years', height: 320.4 })
    expect(onSave).toHaveBeenCalledTimes(1)
    const [spec, document] = onSave.mock.calls[0] as unknown as [{ height: number }, string]
    expect(spec.height).toBe(320)
    expect(document).toContain('<!doctype html>')
    expect(document).toContain('<canvas id="c"></canvas>')
    expect(emit).toHaveBeenCalledWith('artifact.added', expect.objectContaining({
      artifactId: 'art-1', kind: 'widget', type: 'web', revision: 'a'.repeat(64),
      widget: { title: 'Compound interest', description: 'Growth of $1,000 over 30 years', height: 320 }
    }))
    expect(typeof result === 'string' ? result : result.text).toContain('▣ Visual: Compound interest — Growth of $1,000 over 30 years')
    expect(typeof result === 'string' ? result : result.text).toContain('Web artifact art-1')
  })

  it('works without a store, as the text fallback only', async () => {
    const emit = vi.fn()
    const result = await renderWidgetTool({ emit }).execute({ title: 'Diagram', html: '<svg></svg>' })
    const text = typeof result === 'string' ? result : result.text
    expect(text).toContain('▣ Visual: Diagram')
    expect(text).not.toContain('Web artifact')
    expect(emit.mock.calls[0]?.[1]).toMatchObject({ kind: 'widget' })
    expect(emit.mock.calls[0]?.[1]).not.toHaveProperty('type')
  })

  it('refuses an empty or oversized visual', async () => {
    const tool = renderWidgetTool(null)
    expect(await tool.execute({ title: 'x', html: '' })).toMatch(/^Invalid visual \(html\)/)
    expect(await tool.execute({ title: 'x', html: 'a'.repeat(MAX_WIDGET_HTML + 1) })).toMatch(/^Invalid visual \(html\)/)
    expect(await tool.execute({ title: '', html: '<b>hi</b>' })).toMatch(/^Invalid visual \(title\)/)
    expect(await tool.execute({ title: 'x', html: '<b>hi</b>', height: 5_000 })).toMatch(/^Invalid visual \(height\)/)
  })

  it('keeps a full document as written and wraps a fragment', () => {
    const full = '<!doctype html><html><body>own</body></html>'
    expect(widgetDocument({ title: 't', html: full })).toBe(full)
    const wrapped = widgetDocument({ title: 'A <b>', html: '<p>hi</p>' })
    expect(wrapped).toContain('<title>A &lt;b&gt;</title>')
    expect(wrapped).toContain('var(--xa-bg')
  })

  it('reads as text in the terminal', () => {
    expect(widgetFallback({ title: 'Orbit', html: 'x', description: 'Two bodies' }, 'w1')).toBe('▣ Visual: Orbit — Two bodies\n  Saved as Web artifact w1; open it in the App, or export it as HTML.')
  })
})
