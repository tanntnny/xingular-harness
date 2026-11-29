import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { sceneMistake } from './types'

const EXAMPLES = join(process.cwd(), 'builtin/skills/excalidraw-authoring/examples')
const files = (folder: string): string[] => readdirSync(join(EXAMPLES, folder)).filter((name) => name.endsWith('.excalidraw')).sort()
const read = (folder: string, name: string): string => readFileSync(join(EXAMPLES, folder, name), 'utf8')

describe('excalidraw-authoring examples', () => {
  it.skipIf(!existsSync(EXAMPLES))('ships the index and a set of pattern scenes that the artifact tools accept', () => {
    expect(existsSync(join(EXAMPLES, 'INDEX.md'))).toBe(true)
    expect(files('patterns').length).toBeGreaterThanOrEqual(20)
    for (const name of files('patterns')) {
      const scene = JSON.parse(read('patterns', name)) as { type?: string; elements?: unknown[] }
      expect(scene.type, name).toBe('excalidraw')
      expect(scene.elements?.length ?? 0, name).toBeGreaterThan(20)
      expect(sceneMistake(read('patterns', name)), name).toBeNull()
    }
  })

  it.skipIf(!existsSync(EXAMPLES))('ships anti-patterns that parse, and the two the tools refuse are refused for the stated reason', () => {
    for (const name of files('anti-patterns')) expect(() => JSON.parse(read('anti-patterns', name)), name).not.toThrow()
    expect(sceneMistake(read('anti-patterns', '01-arrow-glyphs-as-text.excalidraw'))).toContain('is only an arrow character')
    expect(sceneMistake(read('anti-patterns', '02-arrows-without-points.excalidraw'))).toContain('has no points')
  })
})
