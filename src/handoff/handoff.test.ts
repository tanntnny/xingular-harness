import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { memorySecretStore } from '../accounts/secrets'
import type { RunEvent } from '../sessions/contracts'
import type { RemoteSessionPort } from '../remote/service'
import { PeerRemoteAttach } from '../remote/peerAttach'
import { DeviceRegistry } from '../sync/devices'
import { SyncEngine } from '../sync/engine'
import { PeerServer } from '../sync/peerTransport'
import { SessionHandoffService } from './service'

const dirs: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('SessionHandoffService & PeerRemoteAttach end-to-end', () => {
  it('moves an active Chat session from MacBook to Windows via Direct Peer with cross-OS continuation & resume callback', async () => {
    const rootA = tempDir('xagent-ho-a-')
    const rootB = tempDir('xagent-ho-b-')
    const stateA = tempDir('xagent-ho-sa-')
    const stateB = tempDir('xagent-ho-sb-')

    const secretsA = memorySecretStore()
    const secretsB = memorySecretStore()
    const regA = new DeviceRegistry(stateA, secretsA, { label: 'MacBook Pro', platform: 'darwin', arch: 'arm64' })
    const regB = new DeviceRegistry(stateB, secretsB, { label: 'Windows PC', platform: 'win32', arch: 'x64' })

    const serverB = new PeerServer(regB, { bindHost: '127.0.0.1' })
    const endpointB = await serverB.start()

    try {
      // Pair A and B
      const offer = await regB.startPairing(endpointB)
      await regB.receivePairRequest(offer.offerId, offer.code, await regA.self())
      const conf = await regB.confirmPairing(offer.offerId, true)
      await regA.completePairing(conf.hostDevice, conf.sealedVaultKey!)
      await regA.upsertPeer({ ...(await regB.self()), endpoints: [endpointB] })

      const syncA = new SyncEngine(() => rootA, stateA, regA, secretsA)
      const syncB = new SyncEngine(() => rootB, stateB, regB, secretsB)
      syncB.attachPeerServer(serverB)

      let pausedSession: string | null = null
      let resumed: { sessionId: string; cwd: string } | null = null as { sessionId: string; cwd: string } | null
      const handoffA = new SessionHandoffService({
        dataRoot: () => rootA,
        stateDir: stateA,
        sync: syncA,
        pauseActiveSession: async (id) => { pausedSession = id }
      })
      const handoffB = new SessionHandoffService({
        dataRoot: () => rootB,
        stateDir: stateB,
        sync: syncB,
        onResume: async (input) => { resumed = { sessionId: input.sessionId, cwd: input.cwd } }
      })

      // Seed Chat thread + Pi history + managed workspace file + plan draft on MacBook
      const threadDirA = join(rootA, 'solo', 'threads', 'chat-99')
      const piDirA = join(threadDirA, 'pi')
      const wsDirA = join(threadDirA, 'workspace')
      mkdirSync(piDirA, { recursive: true })
      mkdirSync(join(wsDirA, '.xagent', 'plan', 'study'), { recursive: true })
      writeFileSync(join(threadDirA, 'meta.json'), JSON.stringify({ id: 'chat-99', title: 'Exam prep', preset: 'chat' }))
      writeFileSync(join(threadDirA, 'thread.json'), JSON.stringify({ id: 'chat-99', turns: [{ id: 't1', role: 'user', text: 'Quiz me' }] }))
      writeFileSync(join(piDirA, 'session.jsonl'), `${JSON.stringify({ type: 'session', id: 'pi-99' })}\n`)
      writeFileSync(join(wsDirA, 'notes.md'), '# Study Notes')
      writeFileSync(join(wsDirA, '.xagent', 'plan', 'study', 'plan.md'), '# Study Plan')

      const selfB = await regB.self()
      const sent = await handoffA.send({
        sessionId: 'chat-99',
        targetDeviceId: selfB.id,
        space: 'chat',
        title: 'Exam prep',
        cwd: wsDirA,
        sessionDir: piDirA,
        hostThreadDir: threadDirA,
        moveAndResume: true
      })
      expect(pausedSession).toBe('chat-99')
      expect(sent.delivery).toBe('peer')
      expect(handoffA.getLease('chat-99')?.ownerDeviceId).toBe(selfB.id)

      const incoming = handoffB.listIncoming()
      expect(incoming.length).toBe(1)
      expect(incoming[0].title).toBe('Exam prep')

      const accepted = await handoffB.accept({ handoffId: sent.handoffId })
      expect(accepted.status).toBe('ready')
      if (accepted.status === 'ready') {
        expect(readFileSync(join(accepted.cwd, 'notes.md'), 'utf8')).toBe('# Study Notes')
        expect(readFileSync(join(accepted.cwd, '.xagent', 'plan', 'study', 'plan.md'), 'utf8')).toBe('# Study Plan')
        expect(existsSync(join(rootB, 'solo', 'threads', 'chat-99', 'meta.json'))).toBe(true)
        expect(accepted.continuationSection.body).toContain('MacBook Pro (darwin)')
        expect(resumed?.sessionId).toBe('chat-99')
      }
    } finally {
      await serverB.stop()
    }
  })

  it('attaches remotely to a live session on a paired peer, streams events, sends prompts, and triggers Pull', async () => {
    const stateA = tempDir('xagent-ra-sa-')
    const stateB = tempDir('xagent-ra-sb-')
    const secretsA = memorySecretStore()
    const secretsB = memorySecretStore()
    const regA = new DeviceRegistry(stateA, secretsA, { label: 'Linux VM', platform: 'linux' })
    const regB = new DeviceRegistry(stateB, secretsB, { label: 'MacBook', platform: 'darwin' })

    const serverA = new PeerServer(regA, { bindHost: '127.0.0.1' })
    const endpointA = await serverA.start()

    try {
      const offer = await regA.startPairing(endpointA)
      await regA.receivePairRequest(offer.offerId, offer.code, await regB.self())
      const conf = await regA.confirmPairing(offer.offerId, true)
      await regB.completePairing(conf.hostDevice, conf.sealedVaultKey!)
      await regB.upsertPeer({ ...(await regA.self()), endpoints: [endpointA] })

      const syncA = new SyncEngine(() => null, stateA, regA, secretsA)
      const syncB = new SyncEngine(() => null, stateB, regB, secretsB)
      syncA.attachPeerServer(serverA)

      const listeners = new Set<(event: RunEvent) => void>()
      const sentPrompts: string[] = []
      const fakePort: RemoteSessionPort = {
        sessionId: 'vm-session-1',
        title: () => 'Training job',
        send: async (prompt) => {
          sentPrompts.push(prompt)
          for (const l of listeners) {
            l({ id: 'e1', runId: 'r1', sessionId: 'vm-session-1', type: 'message.delta', timestamp: new Date().toISOString(), payload: { messageId: 'm1', text: 'working...' } } as unknown as RunEvent)
          }
          return { runId: 'r1' }
        },
        control: async (call) => (call === 'terminal.pending.wait' ? { revision: 1, requests: [] } : { ok: true }),
        history: () => [],
        listen: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
        state: () => ({ ready: true, active: true })
      }

      let pulledBy: string | null = null
      const attachA = new PeerRemoteAttach({
        sync: syncA,
        listLiveIds: () => ['vm-session-1'],
        makePort: () => fakePort,
        onPullRequest: async (_sid, requesterId) => {
          pulledBy = requesterId
          return { handoffId: 'ho-pull-1', delivery: 'peer' }
        }
      })
      const attachB = new PeerRemoteAttach({
        sync: syncB,
        listLiveIds: () => [],
        makePort: () => { throw new Error('unused') },
        onPullRequest: async () => { throw new Error('unused') }
      })

      const peerA = await regA.self()
      const live = await attachB.listRemote(peerA.id)
      expect(live).toHaveLength(1)
      expect(live[0].title).toBe('Training job')
      expect(live[0].deviceLabel).toBe('Linux VM')

      const snap = (await attachB.attachRemote(peerA.id, 'vm-session-1')) as { cursor: number }
      await attachB.sendRemote(peerA.id, 'vm-session-1', 'Check GPU memory')
      expect(sentPrompts).toEqual(['Check GPU memory'])

      const ev = (await attachB.pollRemoteEvents(peerA.id, 'vm-session-1', snap.cursor)) as { events: Array<{ event: { kind: string; text?: string } }> }
      expect(ev.events[0]?.event).toMatchObject({ kind: 'delta', text: 'working...' })

      const pulled = await attachB.pullRemote(peerA.id, 'vm-session-1')
      expect(pulled).toEqual({ handoffId: 'ho-pull-1', delivery: 'peer' })
      expect(pulledBy).toBe((await regB.self()).id)

      attachA.close()
      attachB.close()
    } finally {
      await serverA.stop()
    }
  })
})
