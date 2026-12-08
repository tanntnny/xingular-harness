# Device sync

## Goal

Let a person pair multiple computers (macOS, Windows, and Linux/cloud VMs) into one end-to-end
encrypted **Sync vault** and selectively replicate conversations, projects, artifacts, memory, pins,
and Variations across them—both directly over Tailscale/LAN and asynchronously through a pluggable
object or folder store while a laptop is asleep.

See [glossary](../GLOSSARY.md) and [session handoff](../session-handoff/spec.md).

## Scope

- **In scope:**
  - Persistent device identity and E2EE Vault Key generation, passphrase derivation, and rotation;
  - Computer-to-computer pairing over Tailscale/LAN or pairing code with Short Authentication String
    (SAS) confirmation and revocation;
  - Pluggable `SyncTransport` interface with `PeerTransport` (Tailscale/LAN NaCl), `FolderTransport`
    (local/cloud-synced folder), `ObjectStoreTransport` (BYO S3 / Cloudflare R2 via SigV4), and
    `SyncServerTransport` contract;
  - Hybrid Logical Clock (HLC) causal ordering and deterministic conflict resolution (Pi `.jsonl`
    DAG branch preservation, content-addressed blob union, LWW metadata, `.conflict` markdown files);
  - Selective `SyncPolicy` (`chat` auto-sync by default, `code` opt-in per project/session, per-item
    overrides);
  - Server methods `devices.*` and `sync.*`, plus `xagent` terminal commands `/devices` and `/sync`.
- **Out of scope:**
  - Syncing provider API keys, OAuth tokens, browser cookies, or daemon locks;
  - Syncing raw `node_modules` or `.git/objects` folders;
  - Hosted multi-tenant sync server deployment (interface only in this phase).

## Decisions

- **Zero-trust client-side E2EE.** Every blob and log batch is encrypted with `nacl.secretbox`
  (XSalsa20-Poly1305) under the 32-byte Vault Key before leaving the device. Blob filenames use
  `HMAC-SHA256(vaultKey, sha256(plaintext))` so a remote store cannot correlate content across vaults.
- **Zero server-side locking.** Each device appends logs only under `devices/<deviceId>/` and writes
  immutable content-addressed objects under `blobs/<hash>.enc`. Any plain folder, S3 bucket, or R2
  bucket works without distributed locks.
- **No credentials sync.** API keys and OAuth tokens remain local in each computer's `SecretStore`.
  Synced sessions resolve their `provider/model` against local accounts on the receiving device.
- **Offline conversation divergence never loses turns.** Pi `.jsonl` entries carry `parentId`. When
  two offline machines append to the same conversation, their entries merge into the shared `.jsonl`
  DAG as sibling branches; the newer HLC head becomes active and the other remains reachable via
  `/history`.
- **Device-local paths stay local.** Logical projects replicate without absolute paths; each device
  binds its own local folder path in a local locator file.

## Intended behavior

### sync-01 — Device identity and pairing

Each daemon initializes a persistent `deviceId` and Ed25519/X25519 keypair, storing private keys in
`SecretStore`. Starting pairing produces a short-lived offer (`devices.pair.start`); a second device
joins (`devices.pair.join`), the person confirms the SAS (`devices.pair.confirm`), and the second
device receives the Vault Key and peer trust record. Revoking (`devices.revoke`) drops trust.

- **Check:** Two isolated Harness instances pair, verify identical Vault Key fingerprints, and refuse
  messages after `devices.revoke`.

### sync-02 — Selective sync policy

`sync.policy.get` defaults to `{ chat: 'auto', code: 'selective', artifacts: true, library: true, memory: true, variants: false }`.
`sync.policy.set` updates defaults or per-project / per-session `'sync' | 'local-only'` overrides
and replicates the policy itself.

- **Check:** Marking one Code session `'sync'` and one Chat session `'local-only'` replicates only
  the selected sessions across two Harness roots sharing a transport.

### sync-03 — Pluggable async & direct peer sync

`sync.configure` attaches a `folder`, `object-store` (S3/R2), or `peer` transport. `sync.now` pushes
local changes and pulls remote device logs, decrypting and applying runs, Pi histories, artifacts,
Wiki notes, pins, and optional Variations.

- **Check:** Two isolated roots converge via `FolderTransport` and via loopback `PeerTransport`;
  wrong Vault Key or tampered ciphertext fails closed with `sync_auth_failed`.

### sync-04 — Conflict preservation

Concurrent offline edits to the same Pi `.jsonl` preserve both branches as siblings under their
common ancestor; concurrent offline edits to the same Wiki page write a `.conflict-<device>-<ts>.md`
sibling file and record a conflict entry visible via `sync.conflicts.list`.

- **Check:** Simulated offline edits on two devices produce zero lost messages and zero silently
  overwritten Wiki text.
