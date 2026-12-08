import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { memorySecretStore } from '../../accounts/secrets'
import { DeviceRegistry } from '../devices'
import { SyncEngine } from '../engine'
import { createSessionsSyncAdapter, mergePiJsonl } from './sessionsAdapter'
import { createTreeSyncAdapter, createWikiSyncAdapter, HostSyncOutbox } from './storeAdapters'

const dirs: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('Harness sync adapters (Pi DAG merge, selective runs, Wiki conflicts, Artifacts, Host records)', () => {
  it('merges divergent offline Pi .jsonl histories as sibling branches without dropping any turn', () => {
    const header = JSON.stringify({ type: 'session', id: 'sess-1' })
    const rootMsg = JSON.stringify({ id: 'm1', parentId: null, type: 'message', timestamp: '2026-12-08T10:00:00Z', message: { role: 'user', content: 'start' } })
    const macTurn = JSON.stringify({ id: 'm2-mac', parentId: 'm1', type: 'message', timestamp: '2026-12-08T10:01:00Z', message: { role: 'user', content: 'mac branch' } })
    const winTurn = JSON.stringify({ id: 'm2-win', parentId: 'm1', type: 'message', timestamp: '2026-12-08T10:02:00Z', message: { role: 'user', content: 'win branch' } })

    const { merged, diverged } = mergePiJsonl(`${header}\n${rootMsg}\n${macTurn}\n`, `${header}\n${rootMsg}\n${winTurn}\n`)
    expect(diverged).toBe(true)
    const lines = merged.trim().split('\n').map((l) => JSON.parse(l) as { id?: string })
    expect(lines.map((l) => l.id)).toEqual(['sess-1', 'm1', 'm2-mac', 'm2-win'])
  })

  it('syncs selected Chat/Code runs, Artifacts, Host records, and preserves concurrent Wiki conflicts', async () => {
    const folder = tempDir('xagent-adp-sync-')
    const rootA = tempDir('xagent-adp-a-')
    const rootB = tempDir('xagent-adp-b-')
    const stateA = tempDir('xagent-adp-sa-')
    const stateB = tempDir('xagent-adp-sb-')

    const secretsA = memorySecretStore()
    const secretsB = memorySecretStore()
    const regA = new DeviceRegistry(stateA, secretsA, { label: 'MacBook' })
    const regB = new DeviceRegistry(stateB, secretsB, { label: 'Windows' })
    const offer = await regA.startPairing(null)
    await regA.receivePairRequest(offer.offerId, offer.code, await regB.self())
    const conf = await regA.confirmPairing(offer.offerId, true)
    await regB.completePairing(conf.hostDevice, conf.sealedVaultKey!)

    const engineA = new SyncEngine(() => rootA, stateA, regA, secretsA)
    const engineB = new SyncEngine(() => rootB, stateB, regB, secretsB)
    const hostOutboxA = new HostSyncOutbox()
    const hostOutboxB = new HostSyncOutbox()

    for (const [engine, getRoot, outbox] of [
      [engineA, () => rootA, hostOutboxA],
      [engineB, () => rootB, hostOutboxB]
    ] as const) {
      engine.registerAdapter(createSessionsSyncAdapter(getRoot))
      engine.registerAdapter(createWikiSyncAdapter(getRoot))
      engine.registerAdapter(createTreeSyncAdapter({ namespace: 'harness:artifacts', subDir: 'artifacts', enabled: (c) => c.policy.defaults.artifacts, getRoot }))
      engine.registerAdapter(outbox)
      await engine.configure({ kind: 'folder', path: folder })
    }

    // Write one Chat run (synced by default) and one Code run (local-only by default) on A
    mkdirSync(join(rootA, 'runs', 'run-chat'), { recursive: true })
    writeFileSync(join(rootA, 'runs', 'run-chat', 'run.json'), JSON.stringify({ id: 'run-chat', sessionId: 'chat-1', preset: 'chat' }))
    writeFileSync(join(rootA, 'runs', 'run-chat', 'events.jsonl'), '{"type":"started"}\n')
    mkdirSync(join(rootA, 'runs', 'run-code'), { recursive: true })
    writeFileSync(join(rootA, 'runs', 'run-code', 'run.json'), JSON.stringify({ id: 'run-code', sessionId: 'code-1', preset: 'code' }))

    // Write Artifact + Wiki note + Host record on A
    mkdirSync(join(rootA, 'artifacts', 'art-1'), { recursive: true })
    writeFileSync(join(rootA, 'artifacts', 'art-1', 'doc.md'), '# Shared Doc')
    mkdirSync(join(rootA, 'wiki', 'user'), { recursive: true })
    writeFileSync(join(rootA, 'wiki', 'user', 'prefs.md'), 'Initial memory')
    hostOutboxA.enqueue({ key: 'project:p1', bytesB64: Buffer.from(JSON.stringify({ id: 'p1', name: 'Study' })).toString('base64') })

    await engineA.syncNow()
    await engineB.syncNow()

    expect(existsSync(join(rootB, 'runs', 'run-chat', 'run.json'))).toBe(true)
    expect(existsSync(join(rootB, 'runs', 'run-code', 'run.json'))).toBe(false)
    expect(readFileSync(join(rootB, 'artifacts', 'art-1', 'doc.md'), 'utf8')).toBe('# Shared Doc')
    expect(readFileSync(join(rootB, 'wiki', 'user', 'prefs.md'), 'utf8')).toBe('Initial memory')
    expect(hostOutboxB.drainInbox().map((r) => r.key)).toEqual(['project:p1'])

    // Now simulate concurrent offline edits to `wiki/user/prefs.md` on both A and B
    writeFileSync(join(rootA, 'wiki', 'user', 'prefs.md'), 'Edited on Mac')
    writeFileSync(join(rootB, 'wiki', 'user', 'prefs.md'), 'Edited on Windows')
    await engineA.syncNow()
    await engineB.syncNow()

    expect(readFileSync(join(rootB, 'wiki', 'user', 'prefs.md'), 'utf8')).toBe('Edited on Windows')
    const conflicts = engineB.listConflicts()
    expect(conflicts.length).toBe(1)
    expect(conflicts[0].conflictPath).toContain('.conflict-')
    expect(readFileSync(join(rootB, conflicts[0].conflictPath), 'utf8')).toBe('Edited on Mac')
  })
})
