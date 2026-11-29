import { describe, expect, it } from 'vitest'

import { opensLinkOnRelease } from './linkClick'

describe('opensLinkOnRelease', () => {
  it('treats a press with no drag report as a link click', () => {
    // OpenTUI starts a selection on every press over selectable Markdown and reports the release
    // as dragging, so a link in a table or a paragraph must still open on a plain click.
    expect(opensLinkOnRelease(null, { x: 12, y: 4 })).toBe(true)
  })

  it('treats a drag that stayed in the same cell as a click', () => {
    expect(opensLinkOnRelease({ x: 12, y: 4 }, { x: 12, y: 4 })).toBe(true)
    expect(opensLinkOnRelease({ x: 12, y: 4 }, { x: 13, y: 4 })).toBe(true)
  })

  it('treats a drag that moved as a selection, not a link click', () => {
    expect(opensLinkOnRelease({ x: 12, y: 4 }, { x: 20, y: 4 })).toBe(false)
    expect(opensLinkOnRelease({ x: 12, y: 4 }, { x: 12, y: 6 })).toBe(false)
  })
})
