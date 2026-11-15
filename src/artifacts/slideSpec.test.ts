import { describe, expect, it } from 'vitest'
import { missingSlideAssets, renderStructuredDeck, renderStructuredSlide, SLIDE_LAYOUTS, SLIDE_THEMES, structuredDeckSchema } from './slideSpec'

describe('structured slide specifications', () => {
  it('accepts a deck with different layouts and speaker notes', () => {
    const result = structuredDeckSchema.safeParse({ version: 1, theme: 'paper', slides: [
      { id: 'one', layout: 'cover', title: 'A title' },
      { id: 'two', layout: 'points', title: 'Details', points: ['One', 'Two'], notes: 'Explain' }
    ] })
    expect(result.success).toBe(true)
  })

  it('identifies duplicate IDs and rejects unsupported fields and layouts', () => {
    const result = structuredDeckSchema.safeParse({ version: 1, theme: 'paper', slides: [
      { id: 'one', layout: 'cover', title: 'First' },
      { id: 'one', layout: 'cover', title: 'Second' }
    ] })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(['slides', 1, 'id'])
    expect(structuredDeckSchema.safeParse({ version: 1, theme: 'paper', slides: [{ id: 'x', layout: 'unknown' }] }).success).toBe(false)
    expect(structuredDeckSchema.safeParse({ version: 1, theme: 'paper', slides: [{ id: 'x', layout: 'cover', title: 'Hi', script: 'x' }] }).success).toBe(false)
  })

  it('accepts an empty custom slide after the last element is removed', () => {
    const deck = structuredDeckSchema.parse({ version: 1, theme: 'paper', slides: [{ id: 'blank', layout: 'custom', elements: [] }] })
    expect(renderStructuredSlide(deck.slides[0]!)).toContain('data-slide-id="blank"')
  })

  it('validates custom element bounds, identity and table dimensions', () => {
    const result = structuredDeckSchema.safeParse({ version: 1, theme: 'paper', slides: [{ id: 's', layout: 'custom', elements: [
      { id: 'e', kind: 'text', x: 90, y: 0, width: 20, height: 20, text: 'Hello' },
      { id: 'e', kind: 'table', x: 0, y: 0, width: 50, height: 50, headers: ['A', 'B'], rows: [['one']] }
    ] }] })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues.map((issue) => issue.path)).toEqual([
      ['slides', 0, 'elements', 0], ['slides', 0, 'elements', 1, 'id'], ['slides', 0, 'elements', 1, 'rows', 0]
    ])
  })

  it('checks asset paths and reports missing assets by stable IDs', () => {
    const slide = { id: 's', layout: 'custom', elements: [{ id: 'image', kind: 'image', x: 0, y: 0, width: 50, height: 50, asset: 'assets/photo.png', alt: 'Photo' }] }
    const deck = structuredDeckSchema.parse({ version: 1, theme: 'forest', slides: [slide] })
    expect(missingSlideAssets(deck, new Set())).toEqual([{ slideId: 's', elementId: 'image', asset: 'assets/photo.png' }])
    expect(missingSlideAssets(deck, new Set(['assets/photo.png']))).toEqual([])
    for (const asset of ['../secret', 'assets/../secret', 'https://example.com/a', 'assets/a.svg?x']) {
      expect(structuredDeckSchema.safeParse({ version: 1, theme: 'forest', slides: [{ ...slide, elements: [{ ...slide.elements[0], asset }] }] }).success).toBe(false)
    }
  })

  it('renders themed, escaped charts, images, tables and custom elements', () => {
    const deck = structuredDeckSchema.parse({ version: 1, theme: 'blueprint', slides: [
      { id: 'chart', layout: 'chart', title: 'Chart', data: [{ label: '<unsafe>', value: 2 }, { label: 'Zero', value: 0 }] },
      { id: 'table', layout: 'table', title: 'Table', headers: ['H'], rows: [['A & B']] },
      { id: 'image', layout: 'image', title: 'Image', asset: 'assets/photo.png', alt: 'A "photo"' },
      { id: 'custom', layout: 'custom', elements: [{ id: 'e', kind: 'text', x: 5, y: 10, width: 50, height: 20, text: '<script>' }] }
    ] })
    const html = renderStructuredDeck(deck, '<Deck>')
    expect(html).toContain(SLIDE_THEMES.blueprint.background)
    expect(html).toContain('width:100%')
    expect(html).toContain('data-element-id="e"')
    expect(html).toContain('A &amp; B')
    expect(html).toContain('alt="A &quot;photo&quot;"')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>')
    expect(SLIDE_LAYOUTS.map((layout) => layout.id)).toEqual(['cover', 'section', 'points', 'comparison', 'quote', 'closing', 'image', 'chart', 'table', 'custom'])
  })

  it('keeps theme text readable without relying on color alone', () => {
    const luminance = (value: string): number => {
      const channels = [1, 3, 5].map((index) => parseInt(value.slice(index, index + 2), 16) / 255)
      const linear = channels.map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
      return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
    }
    const contrast = (a: string, b: string): number => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
      return (high + 0.05) / (low + 0.05)
    }
    for (const [name, theme] of Object.entries(SLIDE_THEMES)) {
      expect(contrast(theme.foreground, theme.background), `${name} foreground`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(theme.muted, theme.background), `${name} muted`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(theme.foreground, theme.surface), `${name} surface text`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(theme.accent, theme.surface), `${name} accent mark`).toBeGreaterThanOrEqual(3)
    }
  })

  it('renders content as text rather than executable markup', () => {
    const deck = structuredDeckSchema.parse({ version: 1, theme: 'paper', slides: [
      { id: 'x', layout: 'points', title: '<script>bad</script>', points: ['A & B'] }
    ] })
    const html = renderStructuredSlide(deck.slides[0]!)
    expect(html).toContain('&lt;script&gt;bad&lt;/script&gt;')
    expect(html).toContain('A &amp; B')
    expect(html).not.toContain('<script>')
  })
})
