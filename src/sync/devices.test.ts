import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { memorySecretStore } from '../accounts/secrets'
import { DeviceRegistry } from './devices'
import { PeerServer, callPeerRpc, pollPairingDecision } from './peerTransport'

const dirs: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('DeviceRegistry pairing & PeerServer E2EE RPC', () => {
  it('pairs two devices with matching Vault Key fingerprint, exchanges sealed RPC, and blocks after revoke', async () => {
    const regA = new DeviceRegistry(tempDir('xagent-dev-a-'), memorySecretStore(), { label: 'MacBook Pro', platform: 'darwin' })
    const regB = new DeviceRegistry(tempDir('xagent-dev-b-'), memorySecretStore(), { label: 'Windows PC', platform: 'win32' })

    const serverA = new PeerServer(regA, { bindHost: '127.0.0.1' })
    serverA.onRpc('echo', async (_method, params, peer) => ({ got: params.hello, from: peer.label }))
    const endpointA = await serverA.start()

    try {
      const offer = await regA.startPairing(endpointA)
      const parsed = DeviceRegistry.parseJoinToken(offer.joinToken)
      expect(parsed.endpoint).toBe(endpointA)

      // Host B sends pair request over HTTP to Host A
      const selfB = await regB.self()
      const pairRes = await fetch(`${endpointA}/v1/pair/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ offerId: parsed.offerId, code: parsed.code, requester: selfB })
      })
      expect(pairRes.ok).toBe(true)
      const pending = regA.pendingPairRequest()
      expect(pending?.requester.id).toBe(selfB.id)

      // Host A confirms SAS -> seals Vault Key for Host B
      const confirmed = await regA.confirmPairing(parsed.offerId, true)
      expect(confirmed.accepted).toBe(true)
      expect(confirmed.sealedVaultKey).toBeTruthy()

      // Host B completes pairing and verifies identical Vault Key fingerprint
      const completed = await regB.completePairing(confirmed.hostDevice, confirmed.sealedVaultKey!)
      expect(completed.vaultFingerprint).toBe(await regA.fingerprint())

      // Host B invokes sealed Ed25519+X25519 RPC on Host A
      const peerA = await regB.findPeer(confirmed.hostDevice.id)
      const reply = await callPeerRpc<{ got: string; from: string }>(regB, peerA!, 'echo.ping', { hello: 'world' })
      expect(reply).toEqual({ got: 'world', from: 'Windows PC' })

      // Revoking Host B on Host A blocks further RPC and optionally rotates Vault Key
      const revoked = await regA.revokePeer(selfB.id, { rotateVaultKey: true })
      expect(revoked.revoked).toBe(true)
      expect(revoked.vaultFingerprint).not.toBe(completed.vaultFingerprint)
      await expect(callPeerRpc(regB, peerA!, 'echo.ping', { hello: 'again' })).rejects.toThrow(/unknown_peer|401|Peer RPC/)
    } finally {
      await serverA.stop()
    }
  })

  it('completes 1-click SAS pairing automatically via /v1/pair/poll when Host A approves', async () => {
    const regA = new DeviceRegistry(tempDir('xagent-poll-a-'), memorySecretStore(), { label: 'MacBook', platform: 'darwin' })
    const regB = new DeviceRegistry(tempDir('xagent-poll-b-'), memorySecretStore(), { label: 'Linux VM', platform: 'linux' })
    const serverA = new PeerServer(regA, { bindHost: '127.0.0.1' })
    const endpointA = await serverA.start()

    try {
      const offer = await regA.startPairing(endpointA)
      const parsed = DeviceRegistry.parseJoinToken(offer.joinToken)
      const selfB = await regB.self()

      const joinRes = await fetch(`${endpointA}/v1/pair/request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ offerId: parsed.offerId, code: parsed.code, requester: selfB })
      })
      expect(joinRes.ok).toBe(true)

      // Before approval, poll reports pending.
      const before = await pollPairingDecision(regB, { endpoint: endpointA, offerId: parsed.offerId })
      expect(before.status).toBe('pending')

      // Host A approves SAS -> Host B's next poll completes pairing and matches Vault fingerprint!
      await regA.confirmPairing(parsed.offerId, true)
      const after = await pollPairingDecision(regB, { endpoint: endpointA, offerId: parsed.offerId })
      expect(after.status).toBe('accepted')
      expect(after.vaultFingerprint).toBe(await regA.fingerprint())
      expect(after.peer?.label).toBe('MacBook')
    } finally {
      await serverA.stop()
    }
  })
})
