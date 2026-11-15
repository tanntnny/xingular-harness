import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'

import { interactiveProfilePath } from '../core/interactiveProfile'
import { runProfileCli } from './profileCli'

const homes: string[] = []
const tempHome = (): string => {
  const path = mkdtempSync(join(tmpdir(), 'harness-profile-cli-'))
  homes.push(path)
  return path
}
afterEach(() => {
  for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true })
})

async function run(argv: string[], home: string): Promise<{ code: number; out: string }> {
  let out = ''
  const code = await runProfileCli(argv, { home, cwd: home, write: (text) => { out += text } })
  return { code, out }
}

test('show reports the legacy default without writing anything', async () => {
  const home = tempHome()
  const { code, out } = await run(['show'], home)
  expect(code).toBe(0)
  expect(out).toContain(join(home, '.xagent', 'data'))
  expect(out).toContain('Not written')
  expect(existsSync(interactiveProfilePath(home))).toBe(false)
})

test('adopt writes the shared file-backed profile, creates no roots and is idempotent', async () => {
  const home = tempHome()
  expect((await run(['adopt'], home)).code).toBe(0)
  const written = JSON.parse(readFileSync(interactiveProfilePath(home), 'utf8'))
  expect(written).toEqual({
    version: 1,
    dataRoot: join(home, '.xagent', 'data'),
    stateDir: join(home, '.xagent', 'state'),
    defaultVariantScope: 'default',
    secretBackend: { kind: 'file', path: join(home, '.xagent', 'state', 'secrets.json') }
  })
  expect(existsSync(join(home, '.xagent', 'data'))).toBe(false)
  expect(await run(['adopt'], home)).toMatchObject({ code: 0, out: 'The profile is already adopted.\n' })
})

test('adopt never replaces a different existing profile', async () => {
  const home = tempHome()
  expect((await run(['adopt'], home)).code).toBe(0)
  const before = readFileSync(interactiveProfilePath(home), 'utf8')
  const other = await run(['adopt', '--data', join(home, 'elsewhere')], home)
  expect(other.code).toBe(1)
  expect(other.out).toContain('never replaced')
  expect(readFileSync(interactiveProfilePath(home), 'utf8')).toBe(before)
})

test('an unknown command prints usage', async () => {
  expect((await run(['bogus'], tempHome())).code).toBe(2)
})

function legacyFolder(home: string): string {
  const old = join(home, '.xingular-harness')
  mkdirSync(join(old, 'data'), { recursive: true })
  mkdirSync(join(old, 'state'), { recursive: true })
  writeFileSync(join(old, 'data', 'note.md'), 'keep')
  return old
}

test('migrate moves the retired folder when told to, and says so when there is nothing to move', async () => {
  const home = tempHome()
  expect((await run(['migrate', '--yes'], home)).out).toContain('Nothing to move')
  legacyFolder(home)
  const moved = await run(['migrate', '--yes'], home)
  expect(moved.code).toBe(0)
  expect(readFileSync(join(home, '.xagent', 'data', 'note.md'), 'utf8')).toBe('keep')
  expect(existsSync(join(home, '.xingular-harness'))).toBe(false)
})

test('migrate without a terminal or --yes asks for one and moves nothing', async () => {
  const home = tempHome()
  legacyFolder(home)
  expect(await run(['migrate'], home)).toMatchObject({ code: 2 })
  expect(existsSync(join(home, '.xingular-harness'))).toBe(true)
  expect(existsSync(join(home, '.xagent'))).toBe(false)
})
