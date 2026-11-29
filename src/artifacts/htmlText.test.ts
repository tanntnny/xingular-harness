import { describe, expect, it } from 'vitest'

import { htmlText } from './types'

// KaTeX's output: the MathML copy (with the TeX source) and an aria-hidden visual copy of each formula.
const katex = (tex: string, visual: string): string =>
  `<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>${visual}</mi></mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="base"><span class="mord">${visual}</span></span></span></span>`

describe('htmlText', () => {
  it('reads a formula once, as its TeX source', () => {
    const html = `<h2>Price a bond</h2><p>Let ${katex('F', 'F')} be face value and ${katex('i_p', 'ip')} the yield.</p><div class="display">${katex('B=C(P/A,i_p,n)', 'B=C(P/A,ip,n)')}</div>`
    expect(htmlText(html)).toBe('## Price a bond\nLet $F$ be face value and $i_p$ the yield.\n$B=C(P/A,i_p,n)$')
  })

  it('reads a paragraph once, not again for each inline element in it', () => {
    expect(htmlText('<p>Press <a href="#">Save</a> and <span>wait</span>.</p><button><span>Open</span></button>')).toBe('Press Save and wait.\nOpen')
  })

  it('skips what assistive technology skips', () => {
    expect(htmlText('<p>Done <span aria-hidden="true">✓</span></p><div aria-hidden="true">decoration</div>')).toBe('Done')
  })

  it('keeps a standalone inline element outside any block', () => {
    expect(htmlText('<body><span>Status</span><a href="#">Next</a></body>')).toBe('Status\nNext')
  })
})
