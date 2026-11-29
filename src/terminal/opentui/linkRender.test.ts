import { MarkdownRenderable, SyntaxStyle } from '@opentui/core'
import { createTestRenderer } from '@opentui/core/testing'
import { describe, expect, it } from 'vitest'

import { linkTarget } from '../../core/links'
import { linkRun, paintLinkHover } from './linkHover'
import { linkifyMarkdown, markdownSyntaxStyles } from './markdown'
import { opentuiTheme } from './theme'

describe('a mentioned path in a rendered reply', () => {
  it('is a link the renderer can report under the pointer, and hover finds its whole block', async () => {
    const setup = await createTestRenderer({ width: 60, height: 6 })
    try {
      setup.renderer.capabilities && (setup.renderer.capabilities.hyperlinks = true)
      const content = linkifyMarkdown('Edit src/core/links.ts:40 now.', { base: '/work/app', exists: () => true })
      const markdown = new MarkdownRenderable(setup.renderer, {
        id: 'reply',
        content,
        conceal: true,
        syntaxStyle: SyntaxStyle.fromStyles(markdownSyntaxStyles(opentuiTheme), setup.renderer.nativeScene),
        width: 60
      })
      setup.renderer.root.add(markdown)
      // Markdown is tokenized off the main thread, so draw until the reply and its link have arrived.
      let frame = ''
      for (let pass = 0; pass < 100; pass++) {
        await setup.renderOnce()
        frame = setup.captureCharFrame()
        if (frame.includes('src/core/links.ts:40') && !frame.includes('](')) break
        await new Promise(done => setTimeout(done, 30))
      }
      const row = frame.split('\n').findIndex(line => line.includes('src/core/links.ts:40'))
      const column = frame.split('\n')[row]!.indexOf('src/core/links.ts:40')

      // The destination is concealed: the reader sees the path as written, not the file URL.
      expect(frame).not.toContain('file://')
      const raw = setup.renderer.getLinkAt(column + 2, row)
      expect(linkTarget(raw)).toEqual({ kind: 'path', path: '/work/app/src/core/links.ts' })

      const idAt = (x: number, y: number) => setup.renderer.getLinkIdAt(x, y)
      expect(linkRun(60, 6, idAt, column + 5, row)).toEqual([{ y: row, start: column, end: column + 'src/core/links.ts:40'.length }])
      expect(setup.renderer.getLinkAt(column - 2, row)).toBeNull()

      // The hover is painted over the finished frame: the whole path inverts, the text beside it does not.
      const id = idAt(column, row)
      setup.renderer.addPostProcessFn(buffer => {
        paintLinkHover({ width: buffer.width, height: buffer.height, attributes: buffer.buffers.attributes }, column + 5, row, id)
      })
      await setup.renderOnce()
      const inverted = setup.captureSpans().lines[row]!.spans
        .filter(span => (span.attributes & 32) !== 0)
        .map(span => span.text)
        .join('')
      expect(inverted).toBe('src/core/links.ts:40')
    } finally {
      await setup.dispose()
    }
  })
})
