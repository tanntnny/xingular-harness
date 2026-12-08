import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { memorySecretStore } from '../accounts/secrets'
import { DeviceRegistry } from './devices'
import { SyncEngine } from './engine'
import { FolderTransport } from './folderTransport'
import { parseListKeysXml, signAwsV4 } from './objectStoreTransport'
import { PeerServer } from './peerTransport'
import { shouldSyncSession, type SyncAdapterContext, type SyncLogEntry, type SyncNamespaceAdapter } from './types'

const dirs: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function makeMemoryAdapter(store: Map<string, string>): SyncNamespaceAdapter {
  let pushed = new Set<string>()
  return {
    namespace: 'test:kv',
    async collectChanges(ctx: SyncAdapterContext): Promise<SyncLogEntry[]> {
      const entries: SyncLogEntry[] = []
      for (const [k, v] of store) {
        const sig = `${k}=${v}`
        if (pushed.has(sig)) continue
        pushed.add(sig)
        const blobRef = await ctx.putBlob(Buffer.from(v, 'utf8'))
        entries.push({ id: `${k}-${ctx.tick()}`, hlc: ctx.tick(), deviceId: ctx.deviceId, namespace: 'test:kv', scopeId: k, op: 'put', blobRef })
      }
      return entries
    },
    async applyEntry(ctx: SyncAdapterContext, entry: SyncLogEntry): Promise<void> {
      if (!entry.blobRef) return
      const bytes = await ctx.getBlob(entry.blobRef)
      if (!bytes) return
      const value = Buffer.from(bytes).toString('utf8')
      store.set(entry.scopeId, value)
      pushed.add(`${entry.scopeId}=${value}`)
    }
  }
}

describe('SyncEngine, selective policy, FolderTransport & PeerSyncTransport', () => {
  it('evaluates selective SyncPolicy with Chat auto-sync and Code opt-in defaults', () => {
    const reg = new DeviceRegistry(tempDir('xagent-pol-'), memorySecretStore())
    const engine = new SyncEngine(() => null, tempDir('xagent-pol-state-'), reg, memorySecretStore())
    const policy = engine.getPolicy()
    expect(shouldSyncSession(policy, { sessionId: 'c1', space: 'chat' })).toBe(true)
    expect(shouldSyncSession(policy, { sessionId: 'k1', space: 'code' })).toBe(false)

    const updated = engine.setPolicy({
      sessions: { c1: 'local-only', k1: 'sync' },
      projects: { p1: 'sync' }
    })
    expect(shouldSyncSession(updated, { sessionId: 'c1', space: 'chat' })).toBe(false)
    expect(shouldSyncSession(updated, { sessionId: 'k1', space: 'code' })).toBe(true)
    expect(shouldSyncSession(updated, { sessionId: 'k2', space: 'code', projectId: 'p1' })).toBe(true)
  })

  it('syncs encrypted blobs, logs, and SyncPolicy across two paired devices via FolderTransport and PeerServer', async () => {
    const sharedFolder = tempDir('xagent-sync-folder-')
    const rootA = tempDir('xagent-root-a-')
    const rootB = tempDir('xagent-root-b-')
    const stateA = tempDir('xagent-state-a-')
    const stateB = tempDir('xagent-state-b-')

    const secretsA = memorySecretStore()
    const secretsB = memorySecretStore()
    const regA = new DeviceRegistry(stateA, secretsA, { label: 'Mac' })
    const regB = new DeviceRegistry(stateB, secretsB, { label: 'Windows' })

    // Pair B into A's vault
    const offer = await regA.startPairing(null)
    await regA.receivePairRequest(offer.offerId, offer.code, await regB.self())
    const conf = await regA.confirmPairing(offer.offerId, true)
    await regB.completePairing(conf.hostDevice, conf.sealedVaultKey!)

    const kvA = new Map<string, string>([['chat-1', 'hello from Mac']])
    const kvB = new Map<string, string>()

    const engineA = new SyncEngine(() => rootA, stateA, regA, secretsA)
    const engineB = new SyncEngine(() => rootB, stateB, regB, secretsB)
    engineA.registerAdapter(makeMemoryAdapter(kvA))
    engineB.registerAdapter(makeMemoryAdapter(kvB))
    await engineA.configure({ kind: 'folder', path: sharedFolder })
    await engineB.configure({ kind: 'folder', path: sharedFolder })

    engineA.setPolicy({ projects: { 'proj-1': 'sync' } })
    const pushRes = await engineA.syncNow()
    expect(pushRes.pushed).toBeGreaterThanOrEqual(2)

    const pullRes = await engineB.syncNow()
    expect(pullRes.pulled).toBeGreaterThanOrEqual(2)
    expect(kvB.get('chat-1')).toBe('hello from Mac')
    expect(engineB.getPolicy().projects['proj-1']).toBe('sync')

    // Now test Direct Peer sync over loopback PeerServer
    const serverA = new PeerServer(regA, { bindHost: '127.0.0.1' })
    engineA.attachPeerServer(serverA)
    const endpointA = await serverA.start()
    try {
      const selfA = await regA.self()
      await regB.upsertPeer({ ...selfA, endpoints: [endpointA] })
      kvB.set('chat-2', 'hello from Windows via direct peer')
      await engineB.syncNow({ peerDeviceId: selfA.id })
      await engineA.syncNow()
      expect(kvA.get('chat-2')).toBe('hello from Windows via direct peer')
    } finally {
      await serverA.stop()
    }
  })

  it('signs AWS SigV4 requests and parses S3 ListObjectsV2 XML keys', () => {
    const signed = signAwsV4({
      method: 'GET',
      url: new URL('https://example.r2.cloudflarestorage.com/my-bucket?list-type=2&prefix=devices%2F'),
      region: 'auto',
      service: 's3',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret-key',
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      date: new Date('2026-12-08T12:00:00.000Z')
    })
    expect(signed.authorization).toContain('AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261208/auto/s3/aws4_request')
    expect(signed['x-amz-date']).toBe('20261208T120000Z')

    const xml = '<ListBucketResult><Contents><Key>devices/dev-a/logs/001.enc</Key></Contents><Contents><Key>devices/dev-b/logs/002.enc</Key></Contents></ListBucketResult>'
    expect(parseListKeysXml(xml)).toEqual(['devices/dev-a/logs/001.enc', 'devices/dev-b/logs/002.enc'])
  })

  it('refuses decryption when another device uses a different Vault Key', async () => {
    const folder = tempDir('xagent-wrong-key-')
    const secretsA = memorySecretStore()
    const secretsC = memorySecretStore()
    const regA = new DeviceRegistry(tempDir('xagent-a-'), secretsA)
    const regC = new DeviceRegistry(tempDir('xagent-c-'), secretsC)
    const engineA = new SyncEngine(() => null, tempDir('xagent-sa-'), regA, secretsA)
    const engineC = new SyncEngine(() => null, tempDir('xagent-sc-'), regC, secretsC)
    engineA.setTransport(new FolderTransport(folder))
    engineC.setTransport(new FolderTransport(folder))
    engineA.registerAdapter(makeMemoryAdapter(new Map([['k', 'secret']])))
    engineC.registerAdapter(makeMemoryAdapter(new Map()))

    await engineA.syncNow()
    await expect(engineC.syncNow()).rejects.toThrow(/Failed to decrypt|sync_auth_failed/)
  })
})
