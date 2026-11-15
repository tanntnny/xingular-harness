import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'

import { findLegacyProfile, legacyProfileMessage, migrateProfile, namesItsFolders, offerProfileMigration, rerootProfile } from './profileMigration'

const homes: string[] = []
const tempHome = (): string => {
  const path = mkdtempSync(join(tmpdir(), 'harness-profile-migration-'))
  homes.push(path)
  return path
}
afterEach(() => {
  for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true })
})

function retired(home: string, profile = false): string {
  const old = join(home, '.xingular-harness')
  mkdirSync(join(old, 'data'), { recursive: true })
  mkdirSync(join(old, 'state'), { recursive: true })
  writeFileSync(join(old, 'data', 'note.md'), 'keep')
  if (profile) {
    writeFileSync(join(old, 'profile.json'), JSON.stringify({
      version: 1,
      dataRoot: join(old, 'data'),
      stateDir: join(old, 'state'),
      defaultVariantScope: 'default',
      secretBackend: { kind: 'file', path: join(old, 'state', 'secrets.json') }
    }))
  }
  return old
}

const never = async (): Promise<null> => null

test('offers only when the retired folder holds something and the new one is absent', () => {
  const home = tempHome()
  expect(findLegacyProfile(home)).toBeNull()
  mkdirSync(join(home, '.xingular-harness'))
  expect(findLegacyProfile(home)).toBeNull()
  retired(home)
  expect(findLegacyProfile(home)).toEqual({ from: join(home, '.xingular-harness'), to: join(home, '.xagent') })
  mkdirSync(join(home, '.xagent', 'data'), { recursive: true })
  expect(findLegacyProfile(home)).toBeNull()
})

test('a new folder that holds only another tool\'s files still gets the offer', () => {
  const home = tempHome()
  retired(home)
  mkdirSync(join(home, '.xagent', 'proxy'), { recursive: true })
  expect(findLegacyProfile(home)).toEqual({ from: join(home, '.xingular-harness'), to: join(home, '.xagent') })
})

test('moving into a folder that holds only another tool\'s files keeps both sets and removes the empty old folder', async () => {
  const home = tempHome()
  const old = retired(home, true)
  mkdirSync(join(home, '.xagent', 'proxy'), { recursive: true })
  writeFileSync(join(home, '.xagent', 'proxy', 'ca.pem'), 'other')
  await migrateProfile(findLegacyProfile(home)!, { home, liveOwner: never })
  expect(existsSync(old)).toBe(false)
  expect(readFileSync(join(home, '.xagent', 'proxy', 'ca.pem'), 'utf8')).toBe('other')
  expect(readFileSync(join(home, '.xagent', 'data', 'note.md'), 'utf8')).toBe('keep')
  expect(JSON.parse(readFileSync(join(home, '.xagent', 'profile.json'), 'utf8')).stateDir).toBe(join(home, '.xagent', 'state'))
})

test('a name both folders have stops the merge before anything moves', async () => {
  const home = tempHome()
  const old = retired(home)
  mkdirSync(join(old, 'proxy'), { recursive: true })
  mkdirSync(join(home, '.xagent', 'proxy'), { recursive: true })
  await expect(migrateProfile(findLegacyProfile(home)!, { home, liveOwner: never })).rejects.toThrow('already has proxy')
  expect(existsSync(join(old, 'data', 'note.md'))).toBe(true)
  expect(existsSync(join(home, '.xagent', 'data'))).toBe(false)
})

test('a failing profile rewrite after a merge puts every entry back', async () => {
  const home = tempHome()
  const old = retired(home)
  writeFileSync(join(old, 'profile.json'), '{ not valid')
  mkdirSync(join(home, '.xagent', 'proxy'), { recursive: true })
  await expect(migrateProfile(findLegacyProfile(home)!, { home, liveOwner: never })).rejects.toThrow('put back')
  expect(readFileSync(join(old, 'data', 'note.md'), 'utf8')).toBe('keep')
  expect(existsSync(join(home, '.xagent', 'proxy'))).toBe(true)
  expect(existsSync(join(home, '.xagent', 'data'))).toBe(false)
})

test('a symbolic link in place of the retired folder is never offered', () => {
  const home = tempHome()
  const elsewhere = join(home, 'elsewhere')
  mkdirSync(join(elsewhere, 'data'), { recursive: true })
  symlinkSync(elsewhere, join(home, '.xingular-harness'))
  expect(findLegacyProfile(home)).toBeNull()
})

test('a launch that names its folders is not asked', () => {
  expect(namesItsFolders(['--data', '/x'])).toBe(true)
  expect(namesItsFolders(['--state', '/x'])).toBe(true)
  expect(namesItsFolders(['--worktree'])).toBe(false)
})

test('migrating renames the folder, keeps every file and deletes nothing', async () => {
  const home = tempHome()
  const old = retired(home)
  await migrateProfile(findLegacyProfile(home)!, { home, liveOwner: never })
  expect(existsSync(old)).toBe(false)
  expect(readFileSync(join(home, '.xagent', 'data', 'note.md'), 'utf8')).toBe('keep')
})

test('migrating re-roots the profile file and leaves paths outside the folder alone', async () => {
  const home = tempHome()
  const old = retired(home, true)
  const found = findLegacyProfile(home)!
  const outside = join(home, 'vault')
  const profile = JSON.parse(readFileSync(join(old, 'profile.json'), 'utf8'))
  profile.dataRoot = outside
  writeFileSync(join(old, 'profile.json'), JSON.stringify(profile))
  await migrateProfile(found, { home, liveOwner: never })
  const written = JSON.parse(readFileSync(join(home, '.xagent', 'profile.json'), 'utf8'))
  expect(written.dataRoot).toBe(outside)
  expect(written.stateDir).toBe(join(home, '.xagent', 'state'))
  expect(written.secretBackend).toEqual({ kind: 'file', path: join(home, '.xagent', 'state', 'secrets.json') })
})

test('rerootProfile moves only paths inside the retired folder, not look-alike siblings', () => {
  const found = { from: '/h/.xingular-harness', to: '/h/.xagent' }
  const out = rerootProfile({
    version: 1, dataRoot: '/h/.xingular-harness-dev/data', stateDir: '/h/.xingular-harness/state',
    defaultVariantScope: 'default', secretBackend: { kind: 'host', id: 'xingular-agent-keychain' }
  }, found)
  expect(out.dataRoot).toBe('/h/.xingular-harness-dev/data')
  expect(out.stateDir).toBe('/h/.xagent/state')
})

test('a live Harness blocks the move and nothing changes', async () => {
  const home = tempHome()
  const old = retired(home)
  await expect(migrateProfile(findLegacyProfile(home)!, { home, liveOwner: async () => process.pid })).rejects.toThrow(`process ${process.pid}`)
  expect(existsSync(join(old, 'data', 'note.md'))).toBe(true)
  expect(existsSync(join(home, '.xagent'))).toBe(false)
})

test('leftover lock and socket files of an ended process are cleared', async () => {
  const home = tempHome()
  const old = retired(home)
  writeFileSync(join(old, 'state', 'harness.lock'), '{}')
  writeFileSync(join(old, 'state', 'harness.sock'), '')
  await migrateProfile(findLegacyProfile(home)!, { home, liveOwner: never })
  expect(existsSync(join(home, '.xagent', 'state', 'harness.lock'))).toBe(false)
  expect(existsSync(join(home, '.xagent', 'state', 'harness.sock'))).toBe(false)
})

test('a move that fails leaves the folder where it was', async () => {
  const home = tempHome()
  const old = retired(home)
  const failing = (): void => { throw Object.assign(new Error('EXDEV: cross-device link'), { code: 'EXDEV' }) }
  await expect(migrateProfile(findLegacyProfile(home)!, { home, liveOwner: never, rename: failing })).rejects.toThrow('Nothing was changed')
  expect(readFileSync(join(old, 'data', 'note.md'), 'utf8')).toBe('keep')
  expect(existsSync(join(home, '.xagent'))).toBe(false)
})

test('a profile file that cannot be rewritten puts the folder back', async () => {
  const home = tempHome()
  const old = retired(home)
  writeFileSync(join(old, 'profile.json'), '{ not valid')
  await expect(migrateProfile(findLegacyProfile(home)!, { home, liveOwner: never })).rejects.toThrow('put back')
  expect(existsSync(join(old, 'data', 'note.md'))).toBe(true)
  expect(existsSync(join(home, '.xagent'))).toBe(false)
})

test('the offer asks, moves on yes and says what it moved', async () => {
  const home = tempHome()
  retired(home)
  let out = ''
  const questions: string[] = []
  const result = await offerProfileMigration([], { home, liveOwner: never, write: (text) => { out += text }, ask: async (question) => { questions.push(question); return 'y' } })
  expect(result).toBe('migrated')
  expect(questions).toHaveLength(1)
  expect(out).toContain('Close other xagent windows')
  expect(existsSync(join(home, '.xagent', 'data', 'note.md'))).toBe(true)
})

test('anything but yes declines, moves nothing and tells how to continue', async () => {
  for (const answer of ['', 'n', 'no', 'maybe']) {
    const home = tempHome()
    const old = retired(home)
    let out = ''
    const result = await offerProfileMigration([], { home, liveOwner: never, write: (text) => { out += text }, ask: async () => answer })
    expect(result).toBe('declined')
    expect(out).toContain('xagent profile migrate')
    expect(out).toContain(`--data ${join(old, 'data')}`)
    expect(existsSync(join(home, '.xagent'))).toBe(false)
  }
})

test('no offer when nothing is there, or when the launch names its folders', async () => {
  const home = tempHome()
  const ask = async (): Promise<string> => { throw new Error('should not ask') }
  expect(await offerProfileMigration([], { home, ask })).toBe('none')
  retired(home)
  expect(await offerProfileMigration(['--data', join(home, 'd'), '--state', join(home, 's')], { home, ask })).toBe('none')
})

test('without anyone to ask, the launch stops with how to migrate', async () => {
  const home = tempHome()
  retired(home)
  await expect(offerProfileMigration([], { home })).rejects.toThrow(legacyProfileMessage(findLegacyProfile(home)!))
  expect(existsSync(join(home, '.xagent'))).toBe(false)
})

