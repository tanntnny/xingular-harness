export type SyncDecision = 'sync' | 'local-only'

export interface SyncPolicy {
  version: 1
  defaults: {
    chat: 'auto' | 'selective'
    code: 'auto' | 'selective'
    artifacts: boolean
    library: boolean
    memory: boolean
    variants: boolean
  }
  projects: Record<string, SyncDecision>
  sessions: Record<string, SyncDecision>
}

export const DEFAULT_SYNC_POLICY: SyncPolicy = {
  version: 1,
  defaults: {
    chat: 'auto',
    code: 'selective',
    artifacts: true,
    library: true,
    memory: true,
    variants: false
  },
  projects: {},
  sessions: {}
}

export interface DeviceInfo {
  id: string
  label: string
  platform: NodeJS.Platform
  arch: string
  signPublicKey: string
  boxPublicKey: string
  endpoints: string[]
  pairedAt: string
  lastSeenAt: string | null
  revokedAt?: string | null
}

export interface PairOffer {
  offerId: string
  code: string
  sas: string
  expiresAt: string
  hostDevice: DeviceInfo
  endpoint: string | null
}

export interface PendingPairRequest {
  offerId: string
  sas: string
  requester: DeviceInfo
  createdAt: string
}

export interface SyncBlobRef {
  id: string
  sha256: string
  size: number
}

export interface SyncLogEntry {
  id: string
  hlc: string
  deviceId: string
  namespace: string
  scopeId: string
  op: 'put' | 'delete' | 'branch' | 'handoff'
  blobRef?: SyncBlobRef
  meta?: Record<string, unknown>
}

export interface SyncConflict {
  id: string
  namespace: string
  scopeId: string
  path: string
  conflictPath: string
  localDeviceId: string
  remoteDeviceId: string
  detectedAt: string
  resolvedAt?: string | null
}

export interface RemoteLogBatch {
  deviceId: string
  cursor: string
  payload: Uint8Array
}

export interface SyncTransport {
  readonly kind: 'peer' | 'object-store' | 'folder' | 'sync-server'
  putBlob(id: string, ciphertext: Uint8Array): Promise<void>
  getBlob(id: string): Promise<Uint8Array | null>
  hasBlob(id: string): Promise<boolean>
  appendLog(deviceId: string, batch: Uint8Array): Promise<string>
  listLogs(since?: Record<string, string>): Promise<RemoteLogBatch[]>
  subscribe?(onUpdate: (deviceId: string) => void): () => void
}

export type SyncTransportConfig =
  | { kind: 'none' }
  | { kind: 'folder'; path: string }
  | {
      kind: 'object-store'
      endpoint: string
      bucket: string
      region: string
      prefix?: string
      accessKeyId: string
      /** Secret reference stored in SecretStore, never persisted plaintext in config. */
      secretKeyRef?: string
      forcePathStyle?: boolean
    }
  | {
      kind: 'sync-server'
      url: string
      tokenRef?: string
    }

export interface SyncAdapterContext {
  deviceId: string
  policy: SyncPolicy
  tick: () => string
  putBlob: (bytes: Uint8Array) => Promise<SyncBlobRef>
  getBlob: (ref: SyncBlobRef) => Promise<Uint8Array | null>
  recordConflict: (conflict: Omit<SyncConflict, 'id' | 'detectedAt'>) => void
}

export interface SyncNamespaceAdapter {
  readonly namespace: string
  collectChanges(ctx: SyncAdapterContext, sinceHlc: string | null): Promise<SyncLogEntry[]>
  applyEntry(ctx: SyncAdapterContext, entry: SyncLogEntry): Promise<void>
}

export interface SyncStatus {
  device: DeviceInfo
  vaultFingerprint: string
  transport: { kind: SyncTransportConfig['kind']; configured: boolean; detail: string | null }
  peers: Array<DeviceInfo & { online: boolean }>
  lastSyncedAt: string | null
  conflicts: SyncConflict[]
  policy: SyncPolicy
}

export function shouldSyncSession(
  policy: SyncPolicy,
  input: { sessionId: string; space: 'chat' | 'code' | 'workbench'; projectId?: string | null }
): boolean {
  const explicitSession = policy.sessions[input.sessionId]
  if (explicitSession) return explicitSession === 'sync'
  if (input.projectId) {
    const explicitProject = policy.projects[input.projectId]
    if (explicitProject) return explicitProject === 'sync'
  }
  if (input.space === 'chat') return policy.defaults.chat === 'auto'
  if (input.space === 'code') return policy.defaults.code === 'auto'
  return false
}
