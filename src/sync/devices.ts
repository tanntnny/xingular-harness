// Persistent device identity, Vault Key lifecycle, and computer-to-computer pairing.
// Public device records live in `<stateDir>/devices.json`; all private keys and the Vault Key live
// exclusively in the configured `SecretStore`.
import { randomBytes, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { SecretStore } from '../accounts/secrets'
import { HarnessError } from '../core/errors'
import { readJsonOr, writeJson } from '../core/fs'
import {
  computeSas,
  fromB64,
  generateBoxKeypair,
  generateSignKeypair,
  generateVaultKey,
  openFromPeer,
  sealForPeer,
  toB64,
  unwrapVaultKeyWithPassphrase,
  VAULT_KEY_BYTES,
  vaultFingerprint,
  wrapVaultKeyWithPassphrase,
  type WrappedVaultKey
} from './crypto'
import type { DeviceInfo, PairOffer, PendingPairRequest } from './types'

const SECRET_VAULT_KEY = 'sync/vault-key'
const SECRET_SIGN_KEY = 'sync/device-sign-key'
const SECRET_BOX_KEY = 'sync/device-box-key'

interface StoredDevicesFile {
  version: 1
  self: DeviceInfo
  peers: DeviceInfo[]
}

interface ActiveOffer {
  offerId: string
  code: string
  expiresAtMs: number
  endpoint: string | null
  pending: {
    requester: DeviceInfo
    sas: string
    createdAt: string
    sealedVaultKey?: string
    accepted?: boolean
  } | null
}

const OFFER_TTL_MS = 5 * 60_000

export interface DeviceSecrets {
  vaultKey: Uint8Array
  signSecretKey: Uint8Array
  boxSecretKey: Uint8Array
}

export interface JoinOfferPayload {
  offerId: string
  code: string
  hostDevice: DeviceInfo
  endpoint: string | null
}

export class DeviceRegistry {
  private readonly filePath: string
  private state: StoredDevicesFile | null = null
  private secretsCache: DeviceSecrets | null = null
  private activeOffer: ActiveOffer | null = null

  constructor(
    stateDir: string,
    private readonly secrets: SecretStore,
    private readonly options: { label?: string; platform?: NodeJS.Platform; arch?: string; clock?: () => number } = {}
  ) {
    this.filePath = join(stateDir, 'devices.json')
  }

  private nowMs(): number {
    return (this.options.clock ?? Date.now)()
  }

  async init(): Promise<{ self: DeviceInfo; secrets: DeviceSecrets }> {
    if (this.state && this.secretsCache) return { self: this.state.self, secrets: this.secretsCache }
    const existing = readJsonOr<StoredDevicesFile | null>(this.filePath, null)
    const savedVault = await this.secrets.get(SECRET_VAULT_KEY)
    const savedSign = await this.secrets.get(SECRET_SIGN_KEY)
    const savedBox = await this.secrets.get(SECRET_BOX_KEY)

    if (existing?.version === 1 && existing.self?.id && savedVault && savedSign && savedBox) {
      this.state = existing
      this.secretsCache = {
        vaultKey: fromB64(savedVault),
        signSecretKey: fromB64(savedSign),
        boxSecretKey: fromB64(savedBox)
      }
      return { self: this.state.self, secrets: this.secretsCache }
    }

    const signPair = generateSignKeypair()
    const boxPair = generateBoxKeypair()
    const vaultKey = savedVault ? fromB64(savedVault) : generateVaultKey()
    const self: DeviceInfo = existing?.self?.id
      ? {
          ...existing.self,
          signPublicKey: toB64(signPair.publicKey),
          boxPublicKey: toB64(boxPair.publicKey)
        }
      : {
          id: randomUUID(),
          label: this.options.label ?? (hostname() || 'This computer'),
          platform: this.options.platform ?? process.platform,
          arch: this.options.arch ?? process.arch,
          signPublicKey: toB64(signPair.publicKey),
          boxPublicKey: toB64(boxPair.publicKey),
          endpoints: [],
          pairedAt: new Date(this.nowMs()).toISOString(),
          lastSeenAt: new Date(this.nowMs()).toISOString()
        }

    await this.secrets.set(SECRET_VAULT_KEY, toB64(vaultKey))
    await this.secrets.set(SECRET_SIGN_KEY, toB64(signPair.secretKey))
    await this.secrets.set(SECRET_BOX_KEY, toB64(boxPair.secretKey))

    this.state = { version: 1, self, peers: existing?.peers ?? [] }
    this.secretsCache = { vaultKey, signSecretKey: signPair.secretKey, boxSecretKey: boxPair.secretKey }
    this.save()
    return { self, secrets: this.secretsCache }
  }

  private save(): void {
    if (!this.state) return
    writeJson(this.filePath, this.state)
  }

  async self(): Promise<DeviceInfo> {
    return (await this.init()).self
  }

  async getSecrets(): Promise<DeviceSecrets> {
    return (await this.init()).secrets
  }

  async fingerprint(): Promise<string> {
    const { secrets } = await this.init()
    return vaultFingerprint(secrets.vaultKey)
  }

  async setLabel(label: string): Promise<DeviceInfo> {
    const trimmed = label.trim().slice(0, 80)
    if (!trimmed) throw new HarnessError('invalid_request', 'Device label cannot be empty.')
    await this.init()
    this.state!.self.label = trimmed
    this.save()
    return this.state!.self
  }

  async setEndpoints(endpoints: string[]): Promise<DeviceInfo> {
    await this.init()
    this.state!.self.endpoints = [...new Set(endpoints.filter((url) => typeof url === 'string' && url.length > 0))]
    this.save()
    return this.state!.self
  }

  async listPeers(): Promise<DeviceInfo[]> {
    await this.init()
    return this.state!.peers.filter((peer) => !peer.revokedAt)
  }

  async findPeer(deviceId: string): Promise<DeviceInfo | null> {
    await this.init()
    const peer = this.state!.peers.find((item) => item.id === deviceId && !item.revokedAt)
    return peer ?? null
  }

  async upsertPeer(peer: DeviceInfo): Promise<void> {
    await this.init()
    if (peer.id === this.state!.self.id) return
    const idx = this.state!.peers.findIndex((item) => item.id === peer.id)
    const entry: DeviceInfo = { ...peer, revokedAt: null, lastSeenAt: new Date(this.nowMs()).toISOString() }
    if (idx >= 0) this.state!.peers[idx] = entry
    else this.state!.peers.push(entry)
    this.save()
  }

  /** Step 1 (Host A): Create a short-lived pairing offer (encoded as a join token / QR payload). */
  async startPairing(endpoint: string | null = null): Promise<PairOffer & { joinToken: string }> {
    const { self } = await this.init()
    const offerId = randomUUID()
    const code = randomBytes(4).toString('hex').toUpperCase()
    const expiresAtMs = this.nowMs() + OFFER_TTL_MS
    this.activeOffer = { offerId, code, expiresAtMs, endpoint, pending: null }
    const payload: JoinOfferPayload = { offerId, code, hostDevice: self, endpoint }
    const joinToken = toB64(Buffer.from(JSON.stringify(payload), 'utf8'))
    return {
      offerId,
      code,
      sas: computeSas(offerId, self.signPublicKey, self.signPublicKey),
      expiresAt: new Date(expiresAtMs).toISOString(),
      hostDevice: self,
      endpoint,
      joinToken
    }
  }

  static parseJoinToken(joinToken: string): JoinOfferPayload {
    try {
      const parsed = JSON.parse(Buffer.from(fromB64(joinToken)).toString('utf8')) as JoinOfferPayload
      if (!parsed?.offerId || !parsed?.code || !parsed?.hostDevice?.id || !parsed?.hostDevice?.boxPublicKey) {
        throw new Error('incomplete')
      }
      return parsed
    } catch {
      throw new HarnessError('invalid_request', 'Invalid pairing code or token.')
    }
  }

  /** Step 2 (Host A receives join request from Host B): records pending confirmation & SAS. */
  async receivePairRequest(offerId: string, code: string, requester: DeviceInfo): Promise<PendingPairRequest> {
    const { self } = await this.init()
    if (!this.activeOffer || this.activeOffer.offerId !== offerId || this.activeOffer.code !== code) {
      throw new HarnessError('unauthorized', 'Pairing offer is invalid or has expired.')
    }
    if (this.nowMs() > this.activeOffer.expiresAtMs) {
      this.activeOffer = null
      throw new HarnessError('unauthorized', 'Pairing offer has expired.')
    }
    if (requester.id === self.id) {
      throw new HarnessError('invalid_request', 'Cannot pair a device with itself.')
    }
    const sas = computeSas(offerId, self.signPublicKey, requester.signPublicKey)
    const createdAt = new Date(this.nowMs()).toISOString()
    this.activeOffer.pending = { requester, sas, createdAt }
    return { offerId, sas, requester, createdAt }
  }

  pendingPairRequest(): PendingPairRequest | null {
    if (!this.activeOffer?.pending) return null
    if (this.nowMs() > this.activeOffer.expiresAtMs) {
      this.activeOffer = null
      return null
    }
    return {
      offerId: this.activeOffer.offerId,
      sas: this.activeOffer.pending.sas,
      requester: this.activeOffer.pending.requester,
      createdAt: this.activeOffer.pending.createdAt
    }
  }

  /** Step 3 (Host A person confirms SAS): seals Vault Key specifically for Host B's X25519 key. */
  async confirmPairing(offerId: string, allow: boolean): Promise<{ accepted: boolean; sealedVaultKey: string | null; hostDevice: DeviceInfo }> {
    const { self, secrets } = await this.init()
    if (!this.activeOffer || this.activeOffer.offerId !== offerId || !this.activeOffer.pending) {
      throw new HarnessError('not_found', 'No waiting pairing request matches this offer.')
    }
    const requester = this.activeOffer.pending.requester
    if (!allow) {
      this.activeOffer.pending.accepted = false
      this.activeOffer = null
      return { accepted: false, sealedVaultKey: null, hostDevice: self }
    }
    const sealedVaultKey = sealForPeer(secrets.vaultKey, requester.boxPublicKey, secrets.boxSecretKey)
    await this.upsertPeer(requester)
    this.activeOffer.pending.accepted = true
    this.activeOffer.pending.sealedVaultKey = sealedVaultKey
    return { accepted: true, sealedVaultKey, hostDevice: self }
  }

  /** Returns the current pairing decision for a waiting requester polling Host A. */
  pairingDecision(offerId: string, requesterId: string): { status: 'pending' | 'accepted' | 'rejected'; sealedVaultKey: string | null; hostDevice: DeviceInfo | null } {
    if (!this.activeOffer || this.activeOffer.offerId !== offerId || !this.activeOffer.pending || this.activeOffer.pending.requester.id !== requesterId) {
      return { status: 'rejected', sealedVaultKey: null, hostDevice: null }
    }
    if (this.nowMs() > this.activeOffer.expiresAtMs) {
      this.activeOffer = null
      return { status: 'rejected', sealedVaultKey: null, hostDevice: null }
    }
    if (this.activeOffer.pending.accepted === true && this.activeOffer.pending.sealedVaultKey) {
      const sealedVaultKey = this.activeOffer.pending.sealedVaultKey
      const hostDevice = this.state?.self ?? null
      this.activeOffer = null
      return { status: 'accepted', sealedVaultKey, hostDevice }
    }
    if (this.activeOffer.pending.accepted === false) {
      this.activeOffer = null
      return { status: 'rejected', sealedVaultKey: null, hostDevice: null }
    }
    return { status: 'pending', sealedVaultKey: null, hostDevice: null }
  }

  /** Step 4 (Host B accepts Host A's sealed Vault Key): installs Vault Key & trusts Host A. */
  async completePairing(hostDevice: DeviceInfo, sealedVaultKey: string): Promise<{ vaultFingerprint: string; peer: DeviceInfo }> {
    const { secrets } = await this.init()
    const vaultKey = openFromPeer(sealedVaultKey, hostDevice.boxPublicKey, secrets.boxSecretKey)
    if (vaultKey.length !== VAULT_KEY_BYTES) {
      throw new HarnessError('sync_auth_failed', 'Received invalid vault key during pairing.')
    }
    await this.secrets.set(SECRET_VAULT_KEY, toB64(vaultKey))
    this.secretsCache = { ...secrets, vaultKey }
    await this.upsertPeer(hostDevice)
    return { vaultFingerprint: vaultFingerprint(vaultKey), peer: hostDevice }
  }

  /** Revokes a paired device and optionally rotates the local Vault Key. */
  async revokePeer(deviceId: string, options: { rotateVaultKey?: boolean } = {}): Promise<{ revoked: boolean; vaultFingerprint: string }> {
    await this.init()
    const peer = this.state!.peers.find((item) => item.id === deviceId && !item.revokedAt)
    if (peer) {
      peer.revokedAt = new Date(this.nowMs()).toISOString()
      this.save()
    }
    if (options.rotateVaultKey) {
      const nextKey = generateVaultKey()
      await this.secrets.set(SECRET_VAULT_KEY, toB64(nextKey))
      this.secretsCache = { ...this.secretsCache!, vaultKey: nextKey }
    }
    return { revoked: Boolean(peer), vaultFingerprint: vaultFingerprint(this.secretsCache!.vaultKey) }
  }

  async exportWrappedVaultKey(passphrase: string): Promise<WrappedVaultKey> {
    const { secrets } = await this.init()
    return wrapVaultKeyWithPassphrase(secrets.vaultKey, passphrase)
  }

  async importWrappedVaultKey(bundle: WrappedVaultKey, passphrase: string): Promise<string> {
    const { secrets } = await this.init()
    const vaultKey = unwrapVaultKeyWithPassphrase(bundle, passphrase)
    await this.secrets.set(SECRET_VAULT_KEY, toB64(vaultKey))
    this.secretsCache = { ...secrets, vaultKey }
    return vaultFingerprint(vaultKey)
  }
}
