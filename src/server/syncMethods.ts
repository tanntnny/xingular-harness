// Harness server RPC methods for Device Pairing, E2EE Sync, Session Handoff, and Remote Attach.
import type { Harness } from '../harness'
import { invalid } from '../core/errors'
import { optional, text, type Params } from './params'
import type { Handler } from './rpc'
import type { RemoteInterfaceChoice } from '../remote/addresses'
import { DeviceRegistry } from '../sync/devices'
import { pollPairingDecision } from '../sync/peerTransport'
import type { WrappedVaultKey } from '../sync/crypto'
import type { SyncTransportConfig } from '../sync/types'
import type { HostSyncRecord } from '../sync/adapters/storeAdapters'

export function syncMethods(harness: Harness): Record<string, Handler> {
  return {
    // ---- Devices & Pairing -------------------------------------------------------------------------
    'devices.self': () => harness.devices.self(),
    'devices.setLabel': (params: Params) => harness.devices.setLabel(text(params, 'label')),
    'devices.list': async (params: Params) => {
      const status = await harness.sync.status({ probePeers: params.probe === true })
      return { self: status.device, peers: status.peers, vaultFingerprint: status.vaultFingerprint, peerEndpoint: harness.peerServer.url }
    },
    'devices.server.start': async (params: Params) => {
      const choice = (optional(params, 'interface') ?? 'auto') as RemoteInterfaceChoice
      const url = await harness.peerServer.start(choice)
      return { url }
    },
    'devices.server.stop': async () => {
      await harness.peerServer.stop()
      return { stopped: true }
    },
    'devices.pair.start': async (params: Params) => {
      let endpoint = harness.peerServer.url
      if (!endpoint && params.startServer !== false) {
        try {
          const choice = (optional(params, 'interface') ?? 'auto') as RemoteInterfaceChoice
          endpoint = await harness.peerServer.start(choice)
        } catch {
          endpoint = null
        }
      }
      return harness.devices.startPairing(endpoint)
    },
    'devices.pair.pending': () => ({ pending: harness.devices.pendingPairRequest() }),
    'devices.pair.join': async (params: Params) => {
      const token = text(params, 'joinToken')
      const offer = DeviceRegistry.parseJoinToken(token)
      const self = await harness.devices.self()
      if (!offer.endpoint) throw invalid('Pairing token has no reachable host endpoint.')
      const res = await fetch(`${offer.endpoint.replace(/\/+$/, '')}/v1/pair/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ offerId: offer.offerId, code: offer.code, requester: self })
      })
      if (!res.ok) throw invalid(`Pairing request rejected (${res.status}).`)
      const body = (await res.json()) as { pending?: { sas?: string; offerId?: string } }
      return { offerId: offer.offerId, sas: body.pending?.sas ?? null, hostDevice: offer.hostDevice, endpoint: offer.endpoint }
    },
    'devices.pair.poll': (params: Params) =>
      pollPairingDecision(harness.devices, { endpoint: text(params, 'endpoint'), offerId: text(params, 'offerId') }),
    'devices.pair.confirm': (params: Params) => {
      if (typeof params.allow !== 'boolean') throw invalid('allow boolean is required.')
      return harness.devices.confirmPairing(text(params, 'offerId'), params.allow)
    },
    'devices.pair.complete': (params: Params) => {
      if (!params.hostDevice || typeof params.hostDevice !== 'object') throw invalid('hostDevice is required.')
      return harness.devices.completePairing(params.hostDevice as Awaited<ReturnType<DeviceRegistry['self']>>, text(params, 'sealedVaultKey'))
    },
    'devices.revoke': (params: Params) =>
      harness.devices.revokePeer(text(params, 'deviceId'), { rotateVaultKey: params.rotateVaultKey === true }),
    'devices.vault.export': (params: Params) => harness.devices.exportWrappedVaultKey(text(params, 'passphrase')),
    'devices.vault.import': async (params: Params) => {
      if (!params.bundle || typeof params.bundle !== 'object') throw invalid('Wrapped vault key bundle is required.')
      const fingerprint = await harness.devices.importWrappedVaultKey(params.bundle as WrappedVaultKey, text(params, 'passphrase'))
      return { vaultFingerprint: fingerprint }
    },

    // ---- Sync Engine & Selective Policy ------------------------------------------------------------
    'sync.status': (params: Params) => harness.sync.status({ probePeers: params.probe === true }),
    'sync.configure': (params: Params) => {
      if (!params.config || typeof params.config !== 'object') throw invalid('Sync transport config is required.')
      return harness.sync.configure(params.config as SyncTransportConfig, optional(params, 'secret'))
    },
    'sync.policy.get': () => harness.sync.getPolicy(),
    'sync.policy.set': (params: Params) => harness.sync.setPolicy(params as Parameters<Harness['sync']['setPolicy']>[0]),
    'sync.now': (params: Params) => harness.sync.syncNow({ peerDeviceId: optional(params, 'peerDeviceId') ?? undefined }),
    'sync.auto': (params: Params) => {
      if (params.enabled === false) {
        harness.sync.stopAutoSync()
        return { enabled: false }
      }
      const intervalMs = typeof params.intervalMs === 'number' && Number.isFinite(params.intervalMs) ? params.intervalMs : 30_000
      harness.sync.startAutoSync(intervalMs)
      return { enabled: true, intervalMs }
    },
    'sync.conflicts.list': () => ({ conflicts: harness.sync.listConflicts() }),
    'sync.conflicts.resolve': (params: Params) => harness.sync.resolveConflict(text(params, 'conflictId')),
    'sync.host.enqueue': (params: Params) => {
      const records = Array.isArray(params.records) ? (params.records as HostSyncRecord[]) : []
      for (const record of records) harness.hostSyncOutbox.enqueue(record)
      return { queued: records.length }
    },
    'sync.host.drain': () => ({ records: harness.hostSyncOutbox.drainInbox() }),

    // ---- Session Handoff ---------------------------------------------------------------------------
    'sessions.handoff.send': (params: Params) => {
      const spaceRaw = optional(params, 'space') ?? 'chat'
      const space = spaceRaw === 'code' || spaceRaw === 'workbench' ? spaceRaw : 'chat'
      return harness.handoff.send({
        sessionId: text(params, 'sessionId'),
        targetDeviceId: optional(params, 'targetDeviceId') ?? null,
        space,
        title: optional(params, 'title') ?? undefined,
        cwd: text(params, 'cwd'),
        sessionDir: text(params, 'sessionDir'),
        projectId: optional(params, 'projectId') ?? null,
        model: optional(params, 'model') ?? null,
        moveAndResume: params.moveAndResume === true,
        hostThreadDir: optional(params, 'hostThreadDir') ?? null
      })
    },
    'sessions.handoff.list': async (params: Params) => {
      const incoming = params.poll === true ? await harness.handoff.pollAsyncIncoming() : harness.handoff.listIncoming()
      return { handoffs: incoming }
    },
    'sessions.handoff.accept': (params: Params) =>
      harness.handoff.accept({
        handoffId: text(params, 'handoffId'),
        targetRepoRoot: optional(params, 'targetRepoRoot') ?? null,
        targetSessionDir: optional(params, 'targetSessionDir') ?? null,
        targetHostThreadDir: optional(params, 'targetHostThreadDir') ?? null,
        overrideAccountOk: params.overrideAccountOk === true
      }),
    'sessions.handoff.cancel': (params: Params) => harness.handoff.cancel(text(params, 'handoffId')),
    'sessions.handoff.lease': (params: Params) => ({ lease: harness.handoff.getLease(text(params, 'sessionId')) }),

    // ---- Remote Attach -----------------------------------------------------------------------------
    'sessions.remote.list': async (params: Params) => ({
      sessions: await harness.peerAttach.listRemote(text(params, 'peerDeviceId'))
    }),
    'sessions.remote.attach': (params: Params) =>
      harness.peerAttach.attachRemote(text(params, 'peerDeviceId'), text(params, 'sessionId')),
    'sessions.remote.events': (params: Params) =>
      harness.peerAttach.pollRemoteEvents(text(params, 'peerDeviceId'), text(params, 'sessionId'), Number(params.cursor ?? 0)),
    'sessions.remote.send': (params: Params) =>
      harness.peerAttach.sendRemote(text(params, 'peerDeviceId'), text(params, 'sessionId'), text(params, 'text'), optional(params, 'context') ?? undefined),
    'sessions.remote.control': (params: Params) =>
      harness.peerAttach.controlRemote(text(params, 'peerDeviceId'), text(params, 'sessionId'), text(params, 'action'), params),
    'sessions.remote.pull': (params: Params) =>
      harness.peerAttach.pullRemote(text(params, 'peerDeviceId'), text(params, 'sessionId'))
  }
}
