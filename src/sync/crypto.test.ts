import { describe, expect, it } from 'vitest'
import {
  blindBlobId,
  computeSas,
  generateBoxKeypair,
  generateSignKeypair,
  generateVaultKey,
  openFromPeer,
  openVaultBytes,
  openVaultJson,
  sealForPeer,
  sealVaultBytes,
  sealVaultJson,
  sha256Hex,
  signDetached,
  toB64,
  unwrapVaultKeyWithPassphrase,
  vaultFingerprint,
  verifyDetached,
  wrapVaultKeyWithPassphrase
} from './crypto'
import { HlcClock, compareHlc, parseHlc } from './hlc'

describe('sync E2EE crypto & HLC', () => {
  it('seals and opens binary and JSON payloads, rejecting wrong keys and tampered bytes', () => {
    const keyA = generateVaultKey()
    const keyB = generateVaultKey()
    const plain = Buffer.from('hello cross-device xingular', 'utf8')
    const ct = sealVaultBytes(keyA, plain)
    expect(Buffer.from(openVaultBytes(keyA, ct)).toString('utf8')).toBe('hello cross-device xingular')

    expect(() => openVaultBytes(keyB, ct)).toThrow(/sync_auth_failed|Failed to decrypt/)
    const tampered = new Uint8Array(ct)
    tampered[tampered.length - 1] ^= 0xff
    expect(() => openVaultBytes(keyA, tampered)).toThrow(/Failed to decrypt/)

    const jsonCt = sealVaultJson(keyA, { ok: true, count: 42 })
    expect(openVaultJson(keyA, jsonCt)).toEqual({ ok: true, count: 42 })
  })

  it('produces keyed blind blob IDs that differ across vaults for identical plaintext', () => {
    const hash = sha256Hex(Buffer.from('same file'))
    const idA = blindBlobId(generateVaultKey(), hash)
    const idB = blindBlobId(generateVaultKey(), hash)
    expect(idA).not.toBe(idB)
    expect(idA).toMatch(/^[a-f0-9]{64}$/)
  })

  it('wraps and unwraps a Vault Key with a recovery passphrase', () => {
    const key = generateVaultKey()
    const wrapped = wrapVaultKeyWithPassphrase(key, 'correct-horse-battery')
    expect(wrapped.fingerprint).toBe(vaultFingerprint(key))
    const recovered = unwrapVaultKeyWithPassphrase(wrapped, 'correct-horse-battery')
    expect(vaultFingerprint(recovered)).toBe(vaultFingerprint(key))
    expect(() => unwrapVaultKeyWithPassphrase(wrapped, 'wrong-passphrase')).toThrow()
  })

  it('authenticates peer-to-peer box frames, signatures, and symmetric SAS', () => {
    const signA = generateSignKeypair()
    const signB = generateSignKeypair()
    const boxA = generateBoxKeypair()
    const boxB = generateBoxKeypair()

    const msg = Buffer.from('handoff-payload')
    const sig = signDetached(msg, signA.secretKey)
    expect(verifyDetached(msg, sig, toB64(signA.publicKey))).toBe(true)
    expect(verifyDetached(msg, sig, toB64(signB.publicKey))).toBe(false)

    const frame = sealForPeer(msg, toB64(boxB.publicKey), boxA.secretKey)
    expect(Buffer.from(openFromPeer(frame, toB64(boxA.publicKey), boxB.secretKey)).toString('utf8')).toBe('handoff-payload')

    const sas1 = computeSas('offer-1', toB64(signA.publicKey), toB64(signB.publicKey))
    const sas2 = computeSas('offer-1', toB64(signB.publicKey), toB64(signA.publicKey))
    expect(sas1).toBe(sas2)
    expect(sas1).toMatch(/^\d{6}$/)
  })

  it('maintains monotonic HLC ordering even when physical clocks drift backward', () => {
    let clockMs = 1_700_000_000_000
    const a = new HlcClock('dev-a', () => clockMs)
    const b = new HlcClock('dev-b', () => clockMs - 5_000)

    const t1 = a.tick()
    const t2 = a.tick()
    expect(compareHlc(t1, t2)).toBe(-1)
    expect(parseHlc(t1)?.deviceId).toBe('dev-a')

    const t3 = b.receive(t2)
    expect(compareHlc(t2, t3)).toBe(-1)
    expect(parseHlc(t3)?.ms).toBeGreaterThanOrEqual(clockMs)
  })
})
