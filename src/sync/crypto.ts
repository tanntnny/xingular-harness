// Client-side zero-trust E2EE primitives for Xingular Sync, built on TweetNaCl (XSalsa20-Poly1305,
// Ed25519, X25519) and Node's built-in crypto (SHA-256, HMAC-SHA256, scrypt).
import { createHash, createHmac, randomBytes, scryptSync } from 'node:crypto'
import nacl from 'tweetnacl'
import { HarnessError } from '../core/errors'

export const VAULT_KEY_BYTES = nacl.secretbox.keyLength
const NONCE_BYTES = nacl.secretbox.nonceLength
const ENVELOPE_MAGIC = Buffer.from('XGS1', 'ascii')

export const toB64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url')
export const fromB64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64url'))

export function generateVaultKey(): Uint8Array {
  return new Uint8Array(randomBytes(VAULT_KEY_BYTES))
}

export function vaultFingerprint(key: Uint8Array): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16)
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Keyed content-addressed identifier so remote stores cannot correlate identical files across vaults. */
export function blindBlobId(vaultKey: Uint8Array, plaintextSha256: string): string {
  return createHmac('sha256', Buffer.from(vaultKey)).update(plaintextSha256).digest('hex')
}

/** Encrypts arbitrary bytes into a versioned authenticated envelope: `XGS1 || nonce(24) || box`. */
export function sealVaultBytes(vaultKey: Uint8Array, plaintext: Uint8Array): Uint8Array {
  if (vaultKey.length !== VAULT_KEY_BYTES) throw new HarnessError('sync_auth_failed', 'Invalid sync vault key length.')
  const nonce = new Uint8Array(randomBytes(NONCE_BYTES))
  const boxed = nacl.secretbox(plaintext, nonce, vaultKey)
  const out = new Uint8Array(ENVELOPE_MAGIC.length + NONCE_BYTES + boxed.length)
  out.set(ENVELOPE_MAGIC, 0)
  out.set(nonce, ENVELOPE_MAGIC.length)
  out.set(boxed, ENVELOPE_MAGIC.length + NONCE_BYTES)
  return out
}

export function openVaultBytes(vaultKey: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  if (vaultKey.length !== VAULT_KEY_BYTES) throw new HarnessError('sync_auth_failed', 'Invalid sync vault key length.')
  const headerLen = ENVELOPE_MAGIC.length + NONCE_BYTES
  if (ciphertext.length <= headerLen + nacl.secretbox.overheadLength) {
    throw new HarnessError('sync_auth_failed', 'Encrypted sync payload is truncated or malformed.')
  }
  for (let i = 0; i < ENVELOPE_MAGIC.length; i += 1) {
    if (ciphertext[i] !== ENVELOPE_MAGIC[i]) throw new HarnessError('sync_auth_failed', 'Unsupported sync envelope header.')
  }
  const nonce = ciphertext.subarray(ENVELOPE_MAGIC.length, headerLen)
  const boxed = ciphertext.subarray(headerLen)
  const opened = nacl.secretbox.open(boxed, nonce, vaultKey)
  if (!opened) throw new HarnessError('sync_auth_failed', 'Failed to decrypt sync payload (wrong vault key or tampered data).')
  return opened
}

export function sealVaultJson(vaultKey: Uint8Array, value: unknown): Uint8Array {
  return sealVaultBytes(vaultKey, Buffer.from(JSON.stringify(value), 'utf8'))
}

export function openVaultJson<T>(vaultKey: Uint8Array, ciphertext: Uint8Array): T {
  const plain = openVaultBytes(vaultKey, ciphertext)
  try {
    return JSON.parse(Buffer.from(plain).toString('utf8')) as T
  } catch {
    throw new HarnessError('sync_auth_failed', 'Decrypted sync payload is not valid JSON.')
  }
}

export interface WrappedVaultKey {
  v: 1
  kdf: 'scrypt'
  salt: string
  wrapped: string
  fingerprint: string
}

/** Wraps the Vault Key with a user recovery passphrase using scrypt + XSalsa20-Poly1305. */
export function wrapVaultKeyWithPassphrase(vaultKey: Uint8Array, passphrase: string): WrappedVaultKey {
  if (!passphrase || passphrase.length < 8) {
    throw new HarnessError('invalid_request', 'Recovery passphrase must be at least 8 characters.')
  }
  const salt = randomBytes(16)
  const derived = new Uint8Array(scryptSync(passphrase, salt, VAULT_KEY_BYTES, { N: 16384, r: 8, p: 1 }))
  const wrapped = sealVaultBytes(derived, vaultKey)
  return { v: 1, kdf: 'scrypt', salt: toB64(salt), wrapped: toB64(wrapped), fingerprint: vaultFingerprint(vaultKey) }
}

export function unwrapVaultKeyWithPassphrase(bundle: WrappedVaultKey, passphrase: string): Uint8Array {
  if (bundle?.v !== 1 || bundle.kdf !== 'scrypt' || typeof bundle.salt !== 'string' || typeof bundle.wrapped !== 'string') {
    throw new HarnessError('invalid_request', 'Invalid wrapped vault key bundle.')
  }
  const salt = fromB64(bundle.salt)
  const derived = new Uint8Array(scryptSync(passphrase, salt, VAULT_KEY_BYTES, { N: 16384, r: 8, p: 1 }))
  const key = openVaultBytes(derived, fromB64(bundle.wrapped))
  if (key.length !== VAULT_KEY_BYTES) throw new HarnessError('sync_auth_failed', 'Unwrapped vault key has invalid length.')
  if (bundle.fingerprint && vaultFingerprint(key) !== bundle.fingerprint) {
    throw new HarnessError('sync_auth_failed', 'Unwrapped vault key fingerprint mismatch.')
  }
  return key
}

export function generateSignKeypair(): { publicKey: Uint8Array; secretKey: Uint8Array } {
  return nacl.sign.keyPair()
}

export function generateBoxKeypair(): { publicKey: Uint8Array; secretKey: Uint8Array } {
  return nacl.box.keyPair()
}

export function signDetached(message: Uint8Array, signSecretKey: Uint8Array): string {
  return toB64(nacl.sign.detached(message, signSecretKey))
}

export function verifyDetached(message: Uint8Array, signatureB64: string, signPublicKeyB64: string): boolean {
  try {
    return nacl.sign.detached.verify(message, fromB64(signatureB64), fromB64(signPublicKeyB64))
  } catch {
    return false
  }
}

/** Seals a payload from sender's X25519 key to recipient's X25519 public key (used during pairing & peer RPC). */
export function sealForPeer(payload: Uint8Array, recipientBoxPubB64: string, senderBoxSecret: Uint8Array): string {
  const nonce = new Uint8Array(randomBytes(nacl.box.nonceLength))
  const boxed = nacl.box(payload, nonce, fromB64(recipientBoxPubB64), senderBoxSecret)
  const out = new Uint8Array(nonce.length + boxed.length)
  out.set(nonce, 0)
  out.set(boxed, nonce.length)
  return toB64(out)
}

export function openFromPeer(frame: string, senderBoxPubB64: string, recipientBoxSecret: Uint8Array): Uint8Array {
  const raw = fromB64(frame)
  const nonceLen = nacl.box.nonceLength
  if (raw.length <= nonceLen + nacl.box.overheadLength) {
    throw new HarnessError('sync_auth_failed', 'Sealed peer frame is malformed.')
  }
  const opened = nacl.box.open(raw.subarray(nonceLen), raw.subarray(0, nonceLen), fromB64(senderBoxPubB64), recipientBoxSecret)
  if (!opened) throw new HarnessError('sync_auth_failed', 'Sealed peer frame could not be authenticated.')
  return opened
}

/** 6-digit Short Authentication String derived symmetrically from two devices' public keys and an offer id. */
export function computeSas(offerId: string, pubA: string, pubB: string): string {
  const ordered = [pubA, pubB].sort()
  const digest = createHash('sha256').update(`${offerId}:${ordered[0]}:${ordered[1]}`).digest()
  const num = digest.readUInt32BE(0) % 1_000_000
  return String(num).padStart(6, '0')
}
