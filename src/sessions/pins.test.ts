import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { forgetSession, pinStoreFile, pinsAmong, readPins, setPin } from './pins'

const root = (): string => mkdtempSync(join(tmpdir(), 'xh-pins-'))
const store = (dir: string) => ({ root: dir })
const clock = (...stamps: string[]) => {
  let index = 0
  return () => stamps[Math.min(index++, stamps.length - 1)]!
}

describe('session pins', () => {
  it('pins a session, keeps its place on a second pin, and unpins it', async () => {
    const dir = root()
    const at = clock('2026-01-01T00:00:01.000Z', '2026-01-01T00:00:02.000Z')
    const first = await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'a', pinned: true, catalog: ['a', 'b'] }, at)
    expect(first).toEqual({ sessionId: 'a', pinnedAt: '2026-01-01T00:00:01.000Z' })
    // A second pin keeps the original time, so the row does not jump.
    expect(await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'a', pinned: true, catalog: ['a', 'b'] }, at)).toEqual(first)
    expect(readPins(store(dir), 'solo:chat')).toEqual([first])
    expect(await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'a', pinned: false, catalog: ['a', 'b'] })).toBeNull()
    // A second unpin changes nothing and does not fail, so a retry is safe.
    expect(await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'a', pinned: false, catalog: ['a', 'b'] })).toBeNull()
    expect(readPins(store(dir), 'solo:chat')).toEqual([])
  })

  it('refuses a session the catalog does not list, and a catalog id that looks like a path', async () => {
    const dir = root()
    await expect(setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'gone', pinned: true, catalog: ['a'] })).rejects.toThrow('not in this catalog')
    await expect(setPin(store(dir), { catalogId: '/Users/someone/pi', sessionId: 'a', pinned: true, catalog: ['a'] })).rejects.toThrow('cannot look like a path')
    await expect(setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'a', pinned: 'yes', catalog: ['a'] })).rejects.toThrow('boolean')
    await expect(setPin(store(dir), { catalogId: '', sessionId: 'a', pinned: true, catalog: ['a'] })).rejects.toThrow('catalog id')
    await expect(setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'a', pinned: true, catalog: 'a' })).rejects.toThrow('array')
  })

  it('lists newest pin first, tie-broken by session id, and ignores a pin whose session is gone', async () => {
    const dir = root()
    await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'b', pinned: true, catalog: ['a', 'b', 'c'] }, clock('2026-01-01T00:00:05.000Z'))
    await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'a', pinned: true, catalog: ['a', 'b', 'c'] }, clock('2026-01-01T00:00:05.000Z'))
    await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'c', pinned: true, catalog: ['a', 'b', 'c'] }, clock('2026-01-01T00:00:09.000Z'))
    expect(readPins(store(dir), 'solo:chat').map(pin => pin.sessionId)).toEqual(['c', 'a', 'b'])
    // The store keeps a pin for a session the catalog no longer lists; the list simply does not show it.
    expect(pinsAmong(store(dir), 'solo:chat', ['b']).map(pin => pin.sessionId)).toEqual(['b'])
    expect(pinsAmong(store(dir), 'solo:chat', ['a', 'b', 'c']).map(pin => pin.sessionId)).toEqual(['c', 'a', 'b'])
    expect(pinsAmong(store(dir), 'solo:chat', ['a', 'b', 'c', 'nope']).map(pin => pin.sessionId)).toEqual(['c', 'a', 'b'])
    expect(() => pinsAmong(store(dir), 'solo:chat', 'a' as unknown as string[])).toThrow('array')
  })

  it('survives a restart and keeps two catalogs and two data roots apart', async () => {
    const dir = root()
    await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'a', pinned: true, catalog: ['a'] })
    expect(readPins({ root: dir }, 'solo:chat')).toHaveLength(1)
    expect(readPins({ root: dir }, 'solo:code')).toEqual([])
    expect(readPins({ root: dir }, 'solo:workbench')).toEqual([])
    // Another data root is another set of pins.
    expect(readPins({ root: root() }, 'solo:chat')).toEqual([])
  })

  it('writes no data root, title or path into the store', async () => {
    const dir = root()
    await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'thread-1', pinned: true, catalog: ['thread-1'] })
    const saved = JSON.parse(readFileSync(pinStoreFile({ root: dir }, 'solo:chat'), 'utf8'))
    expect(saved).toEqual({ version: 1, catalog: 'solo:chat', pins: [{ sessionId: 'thread-1', pinnedAt: expect.any(String) }] })
    expect(readFileSync(pinStoreFile({ root: dir }, 'solo:chat'), 'utf8')).not.toContain(dir)
  })

  it('fails a read of an unreadable store instead of answering an empty list', async () => {
    const dir = root()
    const file = pinStoreFile({ root: dir }, 'solo:chat')
    await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'a', pinned: true, catalog: ['a'] })
    writeFileSync(file, '{ not json')
    expect(() => readPins(store(dir), 'solo:chat')).toThrow('could not be read')
  })

  it('forgets one session across catalogs when it is removed', async () => {
    const dir = root()
    await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'a', pinned: true, catalog: ['a', 'b'] })
    await setPin(store(dir), { catalogId: 'solo:code', sessionId: 'a', pinned: true, catalog: ['a'] })
    await setPin(store(dir), { catalogId: 'solo:chat', sessionId: 'b', pinned: true, catalog: ['a', 'b'] })
    await forgetSession(dir, 'a', ['solo:chat', 'solo:code'])
    expect(readPins(store(dir), 'solo:chat').map(pin => pin.sessionId)).toEqual(['b'])
    expect(readPins(store(dir), 'solo:code')).toEqual([])
  })

  it('keeps independent writes instead of losing one to the other', async () => {
    const dir = root()
    await Promise.all(['a', 'b', 'c'].map(sessionId => setPin(store(dir), { catalogId: 'solo:chat', sessionId, pinned: true, catalog: ['a', 'b', 'c'] })))
    expect(readPins(store(dir), 'solo:chat').map(pin => pin.sessionId).sort()).toEqual(['a', 'b', 'c'])
  })
})
