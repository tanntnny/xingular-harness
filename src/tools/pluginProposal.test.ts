import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

import { createEnv } from '../core/env'
import { list } from '../plugins/proposals'
import { harnessTools } from './harnessTools'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('offers a skill request that only saves a pending skill proposal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'skill-tool-'))
  roots.push(root)
  const tool = harnessTools(createEnv(root), { sessionId: 'session-1', runId: 'run-1' }).find((item) => item.name === 'request_skill')!
  expect(tool.readOnly).toBe(false)
  const result = await tool.execute({ name: 'release-notes', description: 'Write release notes', instructions: '# Steps\n\nRead the commits.\n' })
  expect(result).toContain('not created or loaded until')
  expect(list(root)).toMatchObject([{ name: 'release-notes', target: 'skill', status: 'pending', origin: { sessionId: 'session-1', runId: 'run-1' } }])
})

it('offers a write-classified tool that only creates a pending proposal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-tool-'))
  roots.push(root)
  const tool = harnessTools(createEnv(root), { sessionId: 'session-2', runId: 'run-2' }).find((item) => item.name === 'plugin_propose')!
  expect(tool.readOnly).toBe(false)
  const result = await tool.execute({ name: 'tui-design', description: 'Audit terminal design', files: { 'skills/tui-design/SKILL.md': '---\nname: tui-design\ndescription: Audit terminal design\n---\nInspect the terminal.\n' } })
  expect(result).toContain('not installed or enabled')
  expect(list(root)).toMatchObject([{ name: 'tui-design', status: 'pending', origin: { sessionId: 'session-2', runId: 'run-2' } }])
})

it('lists a skill request\'s supporting files and notes the ones SKILL.md never names', async () => {
  const root = mkdtempSync(join(tmpdir(), 'skill-tool-'))
  roots.push(root)
  const tool = harnessTools(createEnv(root), { sessionId: 'session-3', runId: 'run-3' }).find((item) => item.name === 'request_skill')!
  const result = await tool.execute({ name: 'api-check', description: 'Check the API', instructions: 'Read references/api.md.\n', files: { 'references/api.md': '# API\n', 'scripts/check.py': 'print(1)\n' } })
  expect(result).toContain('with 2 supporting files: references/api.md, scripts/check.py')
  expect(result).toContain('SKILL.md never names scripts/check.py')
  expect(list(root)[0].files).toHaveProperty(['skills/api-check/scripts/check.py'])
})

it('requests an explicit edit of an existing skill without writing it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'skill-tool-'))
  roots.push(root)
  const folder = join(root, 'registry/skills/release-notes')
  mkdirSync(folder, { recursive: true })
  const primary = join(folder, 'SKILL.md')
  const body = '---\nname: release-notes\ndescription: Write release notes\n---\nOriginal instructions.\n'
  writeFileSync(primary, body)
  const tool = harnessTools(createEnv(root), { sessionId: 'session-4', runId: 'run-4' }).find((item) => item.name === 'request_skill')!
  expect(await tool.execute({ action: 'edit', name: 'release-notes', instructions: 'New instructions.' })).toContain('Proposed changes to $release-notes')
  expect(list(root)).toMatchObject([{ status: 'pending', edit: { before: { 'skills/release-notes/SKILL.md': body } }, origin: { sessionId: 'session-4', runId: 'run-4' } }])
  expect(readFileSync(primary, 'utf8')).toBe(body)
})
