// specs/spaces spaces-01 and the Variation methods Bench uses (fv-02, fv-04, fv-07), through the server.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { createHarness, type Harness } from '../harness'
import { overrideFoundationForTest } from '../spaces/foundation'
import { methods } from './methods'

const open: Harness[] = []
const roots: string[] = []
afterEach(async () => {
  overrideFoundationForTest('chat', null)
  for (const harness of open.splice(0)) await harness.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'spaces-server-'))
  roots.push(base)
  const harness = createHarness({ dataRoot: join(base, 'data'), stateDir: join(base, 'state'), secrets: memorySecretStore() })
  open.push(harness)
  const call = methods(harness)
  return <T>(method: string, params: Record<string, unknown> = {}) => Promise.resolve().then(() => call[method]!(params)) as Promise<T>
}

type Space = { id: string; label: string; defaultAgent: string; foundation: { release: string; defaults: string } }

it('spaces-01: lists Chat, Code and Bench with their agents and Foundations; presets.list is the same', async () => {
  const call = setup()
  const spaces = await call<Space[]>('spaces.list')
  expect(spaces.map((space) => [space.id, space.label, space.defaultAgent])).toEqual([['chat', 'Chat', 'Chat'], ['code', 'Code', 'Code'], ['workbench', 'Bench', 'Meta Agent']])
  expect(spaces.every((space) => space.foundation.release && /^[0-9a-f]{16}$/.test(space.foundation.defaults))).toBe(true)
  expect(await call('presets.list')).toEqual(spaces)
  expect((await call<Space>('spaces.get', { space: 'bench' })).id).toBe('workbench')
  await expect(call('spaces.get', { space: 'team' })).rejects.toThrow(/Unknown space 'team'/)
})

it('saves drafts, inherits, keeps mine and adopts through the server', async () => {
  const call = setup()
  await call('spaces.seed')
  type Get = { head: { fingerprint: string }; files: { path: string; state: string }[]; needsRebase: boolean; drafts: { fingerprint: string; state: string }[] }
  const state = async (path: string) => (await call<Get>('variants.get', { scope: 'chat' })).files.find((file) => file.path === path)!.state
  const draft = await call<{ fingerprint: string; draft: { state: string } }>('variants.save', { scope: 'chat', edit: { 'guardrails.md': 'Mine.\n' }, draft: true })
  expect(draft.draft.state).toBe('open')
  expect(await state('guardrails.md')).toBe('inherited')
  await call('variants.adopt', { scope: 'chat', version: draft.fingerprint })
  expect(await state('guardrails.md')).toBe('pinned')
  overrideFoundationForTest('chat', { 'systemprompt.md': 'S\n', 'guardrails.md': 'New default.\n', 'memory.md': '', 'tool_guidance.md': 'T\n' })
  expect(await state('guardrails.md')).toBe('baseChanged')
  expect(await call('variants.baseCompare', { scope: 'chat', path: 'guardrails.md' })).toMatchObject({ current: 'New default.\n', pinned: 'Mine.\n' })
  await call('variants.save', { scope: 'chat', edit: {}, rebase: ['guardrails.md'] })
  expect(await state('guardrails.md')).toBe('pinned')
  await call('variants.save', { scope: 'chat', edit: {}, inherit: ['guardrails.md'] })
  expect(await state('guardrails.md')).toBe('inherited')
})

it('spaces-06: forks Chat as Tutor with its own history; the source is unchanged; a fork can be removed', async () => {
  const call = setup()
  await call('spaces.seed')
  const chatHead = (await call<{ head: { fingerprint: string } }>('variants.get', { scope: 'chat' })).head.fingerprint
  const tutor = await call<{ scope: string; name: string; basedOn: { scope: string; version: string } }>('spaces.fork', { space: 'chat', name: 'Tutor' })
  expect(tutor).toMatchObject({ scope: 'chat-tutor', name: 'Tutor', basedOn: { scope: 'chat', version: chatHead } })
  expect((await call<{ name: string }[]>('spaces.agents', { space: 'chat' })).map((agent) => agent.name)).toEqual(['Chat', 'Tutor'])
  await call('variants.save', { scope: 'chat-tutor', edit: { 'guardrails.md': 'Ask a question back before answering.\n' } })
  expect((await call<{ head: { fingerprint: string } }>('variants.get', { scope: 'chat' })).head.fingerprint).toBe(chatHead)
  expect((await call<{ space: string }>('variants.get', { scope: 'chat-tutor' })).space).toBe('chat')
  await expect(call('spaces.fork', { space: 'code', from: 'chat', name: 'X' })).rejects.toThrow(/stays in its source/)
  await expect(call('spaces.removeAgent', { scope: 'chat' })).rejects.toThrow(/Only a forked agent/)
  await call('spaces.removeAgent', { scope: 'chat-tutor' })
  expect((await call<unknown[]>('spaces.agents', { space: 'chat' })).length).toBe(1)
  expect((await call<{ head: { fingerprint: string } }>('variants.get', { scope: 'chat' })).head.fingerprint).toBe(chatHead)
})
