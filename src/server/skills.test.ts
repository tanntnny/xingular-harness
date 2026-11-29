import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { ownershipOf } from '../plugins/ownership'
import type { Plugin } from '../plugins/types'
import { methods } from './methods'

const open: Harness[] = []
const roots: string[] = []
afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'skills-server-'))
  roots.push(base)
  const root = join(base, 'data')
  mkdirSync(join(root, 'registry/skills/release'), { recursive: true })
  writeFileSync(join(root, 'registry/skills/release/SKILL.md'), '---\nname: release\ndescription: Write release notes.\n---\nSteps.\n')
  const harness = createHarness({ dataRoot: root, stateDir: join(base, 'state'), secrets: memorySecretStore() })
  open.push(harness)
  harness.accounts.create('Main', 'apiKey')
  const call = methods(harness)
  return { root, call: <T>(method: string, params: Record<string, unknown> = {}) => call[method](params) as Promise<T> }
}

it('gives every source one of the three owners', () => {
  expect(ownershipOf('builtin')).toBe('builtin')
  expect(ownershipOf('application')).toBe('builtin')
  expect(ownershipOf('pi')).toBe('builtin')
  expect(ownershipOf('package')).toBe('third-party')
  expect(ownershipOf('project')).toBe('third-party')
  expect(ownershipOf('yours')).toBe('yours')
  expect(ownershipOf('shared')).toBe('yours')
  expect(ownershipOf('home')).toBe('yours')
})

it('lists the person\'s own skill with its owner, and reads any skill by plugin and name', async () => {
  const { call } = setup()
  const plugins = await call<Plugin[]>('plugins.list')
  expect(plugins.find((plugin) => plugin.id === 'yours')).toMatchObject({ ownership: 'yours', required: null })
  expect(plugins.find((plugin) => plugin.id === 'builtin-skills')).toMatchObject({ ownership: 'builtin' })
  const listed = await call<{ name: string; description: string }[]>('skills.list')
  expect(listed.map((skill) => skill.name)).toEqual(expect.arrayContaining(['release', 'plan-spec', 'to-ticket']))
  const workflow = await call<{ content: string }>('skills.read', { pluginId: 'visual-spec', name: 'plan-spec' })
  expect(workflow.content).toContain('specs/data-flow.excalidraw')
  const own = await call<{ content: string; path: string }>('skills.read', { pluginId: 'yours', name: 'release' })
  expect(own).toMatchObject({ content: expect.stringContaining('Steps.'), path: expect.stringContaining('registry/skills/release/SKILL.md') })
  const shipped = await call<{ path: string }>('skills.read', { pluginId: 'builtin-skills', name: 'plugin-authoring' })
  expect(shipped.path).toContain('plugin-authoring/SKILL.md')
})

it('writes and removes a library skill through the renderer methods', async () => {
  const { root, call } = setup()
  const before = await call<{ content: string; hash: string }>('variants.readComponent', { id: 'skills/release' })
  const saved = await call<{ content: string; hash: string }>('variants.writeComponent', { id: 'skills/release', content: before.content.replace('Steps.', 'New steps.'), hash: before.hash })
  expect(saved.hash).not.toBe(before.hash)
  expect(() => call('variants.writeComponent', { id: 'skills/release', content: saved.content, hash: before.hash })).toThrow('changed on disk')
  await call('variants.removeComponent', { id: 'skills/release', hash: saved.hash })
  expect((await call<{ id: string }[]>('variants.components')).some((item) => item.id === 'skills/release')).toBe(false)
  expect(await call('variants.components')).toEqual(expect.any(Array))
  expect(join(root, 'trash/registry/skills')).toContain('trash')
})
