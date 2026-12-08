// Cross-device Session Handoff service: quiesces an active or idle session, packages its native Pi
// history, canonical runs, Continuation snapshot, planning folder, and managed workspace OR Git
// delta into a signed/encrypted `SessionHandoffBundle`, delivers via Direct Peer or Async Store,
// and hydrates safely on the target machine with cross-OS continuation context.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { HarnessError } from '../core/errors'
import { readJsonOr, writeJson } from '../core/fs'
import type { HostSection } from '../prompt/compile'
import { CONTINUATION_SECTION_ORDER, continuationOf, type Continuation } from '../sessions/continuation'
import { readAllRuns } from '../sessions/runIndex'
import { openVaultJson, sealVaultJson } from '../sync/crypto'
import type { SyncEngine } from '../sync/engine'
import { callPeerRpc, pingPeer } from '../sync/peerTransport'
import { captureGitDelta, hydrateGitDelta, isGitWorkingTree, type GitWorkspaceDelta } from './gitDelta'

export interface PackagedFile {
  relPath: string
  bytesB64: string
}

export interface SessionHandoffBundle {
  version: 1
  handoffId: string
  sessionId: string
  space: 'chat' | 'code' | 'workbench'
  title: string
  createdAt: string
  sourceDevice: { id: string; label: string; platform: NodeJS.Platform; arch: string }
  targetDeviceId: string | null
  moveAndResume: boolean
  model: string | null
  continuation: Continuation | null
  pathMap: {
    sourceCwd: string
    sourceWorkspaceRoot: string | null
    projectId: string | null
    gitRemoteUrl: string | null
  }
  runs: Array<{ runId: string; runJson: string; eventsJsonl: string }>
  piFiles: PackagedFile[]
  planFiles: PackagedFile[]
  hostFiles: PackagedFile[]
  managedWorkspaceFiles: PackagedFile[]
  gitDelta: GitWorkspaceDelta | null
}

export interface SessionLease {
  sessionId: string
  ownerDeviceId: string
  handoffId: string
  movedAt: string
}

export interface IncomingHandoffSummary {
  handoffId: string
  sessionId: string
  title: string
  space: 'chat' | 'code' | 'workbench'
  sourceDevice: SessionHandoffBundle['sourceDevice']
  createdAt: string
  moveAndResume: boolean
  hasGitDelta: boolean
  gitRemoteUrl: string | null
  projectId: string | null
  model: string | null
  status: 'pending' | 'accepted' | 'cancelled'
}

export type AcceptHandoffResult =
  | {
      status: 'needs_folder'
      handoffId: string
      sessionId: string
      gitRemoteUrl: string | null
      sourceCwd: string
      projectId: string | null
    }
  | {
      status: 'needs_account'
      handoffId: string
      sessionId: string
      model: string | null
    }
  | {
      status: 'ready'
      handoffId: string
      sessionId: string
      cwd: string
      worktreePath: string | null
      branch: string | null
      continuationSection: HostSection
      moveAndResume: boolean
      resumeRunId: string | null
      importedRuns: number
      importedFiles: number
    }

function collectDirFiles(baseDir: string, maxTotalBytes = 50 * 1024 * 1024): PackagedFile[] {
  if (!existsSync(baseDir)) return []
  const files: PackagedFile[] = []
  let total = 0
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      if (name === '.git' || name === 'node_modules') continue
      const full = join(dir, name)
      const st = statSync(full)
      if (st.isDirectory()) walk(full)
      else if (st.isFile()) {
        total += st.size
        if (total > maxTotalBytes) throw new HarnessError('too_large', 'Workspace files exceed handoff transfer limit.')
        files.push({
          relPath: relative(baseDir, full).replace(/\\/g, '/'),
          bytesB64: readFileSync(full).toString('base64')
        })
      }
    }
  }
  walk(baseDir)
  return files
}

function writePackagedFiles(targetBase: string, files: readonly PackagedFile[]): number {
  let count = 0
  for (const item of files) {
    if (item.relPath.includes('..') || item.relPath.startsWith('/')) continue
    const dest = join(targetBase, ...item.relPath.split('/'))
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, Buffer.from(item.bytesB64, 'base64'))
    count += 1
  }
  return count
}

/** Dynamic prompt section injected on the target computer when continuing a moved session. */
export function handoffContinuationSection(bundle: SessionHandoffBundle, newCwd: string, targetPlatform: NodeJS.Platform = process.platform): HostSection {
  const lines = [
    `This session was moved from ${bundle.sourceDevice.label} (${bundle.sourceDevice.platform}) to this computer (${targetPlatform}).`,
    `Previous working directory: ${bundle.pathMap.sourceCwd}`,
    `Current working directory: ${newCwd}`
  ]
  if (bundle.gitDelta) {
    lines.push(`Workspace Git state (commit ${bundle.gitDelta.headSha.slice(0, 12)}, staged/unstaged patches, and ${bundle.gitDelta.untracked.length} untracked file(s)) was hydrated into a dedicated worktree.`)
  } else if (bundle.managedWorkspaceFiles.length > 0) {
    lines.push(`Transferred ${bundle.managedWorkspaceFiles.length} managed workspace file(s) with the conversation.`)
  }
  if (bundle.sourceDevice.platform !== targetPlatform) {
    lines.push('Operating system changed during handoff: verify OS-specific paths, shell commands, and local tool availability before running commands.')
  }
  if (bundle.continuation?.lastTool) {
    lines.push(
      bundle.continuation.lastTool.finished
        ? `Last tool before handoff (${bundle.continuation.lastTool.name}) completed.`
        : `Last tool before handoff (${bundle.continuation.lastTool.name}) did not finish; inspect current state before repeating.`
    )
  }
  return {
    id: 'handoff-continuation',
    title: 'Moved from another computer',
    body: lines.join('\n'),
    budget: 1500,
    order: CONTINUATION_SECTION_ORDER + 1,
    dynamic: true
  }
}

export interface HandoffServiceOptions {
  dataRoot: () => string | null
  stateDir: string
  sync: SyncEngine
  pauseActiveSession?: (sessionId: string) => Promise<void>
  hasAccountForModel?: (model: string | null) => boolean
  onResume?: (input: { sessionId: string; cwd: string; resumeRunId: string | null; continuationSection: HostSection }) => Promise<void>
}

export class SessionHandoffService {
  private readonly incomingDir: string

  constructor(private readonly options: HandoffServiceOptions) {
    this.incomingDir = join(options.stateDir, 'handoffs-incoming')
    mkdirSync(this.incomingDir, { recursive: true })
    this.attachPeerHandlers()
  }

  private attachPeerHandlers(): void {
    const server = this.options.sync.getPeerServer()
    if (!server) return
    server.onRpc('handoff', async (method, params) => {
      if (method === 'handoff.deliver') {
        const handoffId = String(params.handoffId ?? '')
        const ciphertextB64 = String(params.ciphertextB64 ?? '')
        if (!handoffId || !ciphertextB64) throw new HarnessError('invalid_request', 'Missing handoff bundle payload.')
        const secrets = await this.options.sync.devices.getSecrets()
        const bundle = openVaultJson<SessionHandoffBundle>(secrets.vaultKey, Buffer.from(ciphertextB64, 'base64'))
        this.saveIncoming(bundle)
        return { accepted: true, handoffId: bundle.handoffId }
      }
      throw new HarnessError('not_found', `Unknown handoff peer method: ${method}`)
    })
  }

  rebindPeerServer(): void {
    this.attachPeerHandlers()
  }

  private leasePath(root: string, sessionId: string): string {
    return join(root, 'handoffs', 'leases', `${sessionId}.json`)
  }

  getLease(sessionId: string): SessionLease | null {
    const root = this.options.dataRoot()
    if (!root) return null
    return readJsonOr<SessionLease | null>(this.leasePath(root, sessionId), null)
  }

  private saveIncoming(bundle: SessionHandoffBundle): void {
    mkdirSync(this.incomingDir, { recursive: true })
    writeJson(join(this.incomingDir, `${bundle.handoffId}.json`), { status: 'pending', bundle })
  }

  /** Pulls any queued encrypted handoff bundles addressed to this device from the Async Store. */
  async pollAsyncIncoming(): Promise<IncomingHandoffSummary[]> {
    const transport = await this.options.sync.ensureTransport()
    if (!transport) return this.listIncoming()
    const { self, secrets } = await this.options.sync.devices.init()
    const batches = await transport.listLogs()
    for (const batch of batches) {
      if (batch.deviceId === self.id) continue
      try {
        const decoded = openVaultJson<{ version: number; kind?: string; targetDeviceId?: string; blobId?: string }>(secrets.vaultKey, batch.payload)
        if (decoded?.kind !== 'handoff-notice') continue
        if (decoded.targetDeviceId && decoded.targetDeviceId !== self.id) continue
        if (!decoded.blobId) continue
        const ct = await transport.getBlob(decoded.blobId)
        if (!ct) continue
        const bundle = openVaultJson<SessionHandoffBundle>(secrets.vaultKey, ct)
        const existingPath = join(this.incomingDir, `${bundle.handoffId}.json`)
        if (!existsSync(existingPath)) this.saveIncoming(bundle)
      } catch {
        // Ignore regular sync log batches that are not handoff notices.
      }
    }
    return this.listIncoming()
  }

  listIncoming(): IncomingHandoffSummary[] {
    if (!existsSync(this.incomingDir)) return []
    const out: IncomingHandoffSummary[] = []
    for (const file of readdirSync(this.incomingDir).filter((f) => f.endsWith('.json')).sort()) {
      const stored = readJsonOr<{ status?: string; bundle?: SessionHandoffBundle } | null>(join(this.incomingDir, file), null)
      if (!stored?.bundle) continue
      const b = stored.bundle
      out.push({
        handoffId: b.handoffId,
        sessionId: b.sessionId,
        title: b.title,
        space: b.space,
        sourceDevice: b.sourceDevice,
        createdAt: b.createdAt,
        moveAndResume: b.moveAndResume,
        hasGitDelta: Boolean(b.gitDelta),
        gitRemoteUrl: b.pathMap.gitRemoteUrl,
        projectId: b.pathMap.projectId,
        model: b.model,
        status: (stored.status as IncomingHandoffSummary['status']) ?? 'pending'
      })
    }
    return out
  }

  /** Packages and sends a session to a paired target device (via Direct Peer if online, else Async Store). */
  async send(input: {
    sessionId: string
    targetDeviceId?: string | null
    space: 'chat' | 'code' | 'workbench'
    title?: string
    cwd: string
    sessionDir: string
    projectId?: string | null
    model?: string | null
    moveAndResume?: boolean
    hostThreadDir?: string | null
  }): Promise<{ handoffId: string; delivery: 'peer' | 'async-store'; bundleBytes: number }> {
    const root = this.options.dataRoot()
    if (!root) throw new HarnessError('not_found', 'No data root is open.')
    if (this.options.pauseActiveSession) {
      await this.options.pauseActiveSession(input.sessionId)
    }

    const { self, secrets } = await this.options.sync.devices.init()
    const handoffId = randomUUID()

    // Collect canonical runs & continuation snapshot.
    const runRecords = readAllRuns(root)
      .filter((record) => record.sessionId === input.sessionId)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    const runs = runRecords.map((record) => {
      const dir = join(root, 'runs', record.id)
      return {
        runId: record.id,
        runJson: existsSync(join(dir, 'run.json')) ? readFileSync(join(dir, 'run.json'), 'utf8') : JSON.stringify(record),
        eventsJsonl: existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8') : ''
      }
    })
    const latestRun = runRecords.at(-1) ?? null
    const continuation = latestRun ? continuationOf(root, latestRun.id, input.sessionDir) : null

    const piFiles = collectDirFiles(input.sessionDir)
    const planDir = join(input.cwd, '.xagent', 'plan')
    const planFiles = collectDirFiles(planDir)

    const hostFiles: PackagedFile[] = []
    if (input.hostThreadDir && existsSync(input.hostThreadDir)) {
      for (const name of ['meta.json', 'thread.json']) {
        const full = join(input.hostThreadDir, name)
        if (existsSync(full)) hostFiles.push({ relPath: name, bytesB64: readFileSync(full).toString('base64') })
      }
    }

    let gitDelta: GitWorkspaceDelta | null = null
    let managedWorkspaceFiles: PackagedFile[] = []
    if (input.space === 'code' && isGitWorkingTree(input.cwd)) {
      gitDelta = captureGitDelta(input.cwd)
    } else if (input.space === 'chat') {
      managedWorkspaceFiles = collectDirFiles(input.cwd)
    }

    const bundle: SessionHandoffBundle = {
      version: 1,
      handoffId,
      sessionId: input.sessionId,
      space: input.space,
      title: input.title ?? input.sessionId,
      createdAt: new Date().toISOString(),
      sourceDevice: { id: self.id, label: self.label, platform: self.platform, arch: self.arch },
      targetDeviceId: input.targetDeviceId ?? null,
      moveAndResume: input.moveAndResume === true,
      model: input.model ?? latestRun?.model ?? null,
      continuation,
      pathMap: {
        sourceCwd: input.cwd,
        sourceWorkspaceRoot: latestRun?.workspaceRoot ?? null,
        projectId: input.projectId ?? null,
        gitRemoteUrl: gitDelta?.remoteUrl ?? null
      },
      runs,
      piFiles,
      planFiles,
      hostFiles,
      managedWorkspaceFiles,
      gitDelta
    }

    const sealed = sealVaultJson(secrets.vaultKey, bundle)
    let delivery: 'peer' | 'async-store' | null = null

    if (input.targetDeviceId) {
      const peer = await this.options.sync.devices.findPeer(input.targetDeviceId)
      if (peer && (await pingPeer(peer))) {
        await callPeerRpc(this.options.sync.devices, peer, 'handoff.deliver', {
          handoffId,
          ciphertextB64: Buffer.from(sealed).toString('base64')
        })
        delivery = 'peer'
      }
    }

    if (!delivery) {
      const transport = await this.options.sync.ensureTransport()
      if (!transport) {
        throw new HarnessError('peer_offline', 'Target device is offline and no Async Sync Store is configured.')
      }
      const blobId = `handoff-${handoffId}`
      await transport.putBlob(blobId, sealed)
      const notice = sealVaultJson(secrets.vaultKey, {
        version: 1,
        kind: 'handoff-notice',
        handoffId,
        targetDeviceId: input.targetDeviceId ?? null,
        blobId
      })
      await transport.appendLog(self.id, notice)
      delivery = 'async-store'
    }

    // Record session lease so Machine A knows this session moved.
    const lease: SessionLease = {
      sessionId: input.sessionId,
      ownerDeviceId: input.targetDeviceId ?? 'any-paired-device',
      handoffId,
      movedAt: new Date().toISOString()
    }
    writeJson(this.leasePath(root, input.sessionId), lease)

    return { handoffId, delivery, bundleBytes: sealed.byteLength }
  }

  /** Hydrates an incoming handoff bundle on this computer, safely creating a worktree for Code repos. */
  async accept(input: {
    handoffId: string
    targetRepoRoot?: string | null
    targetSessionDir?: string | null
    targetHostThreadDir?: string | null
    overrideAccountOk?: boolean
  }): Promise<AcceptHandoffResult> {
    const root = this.options.dataRoot()
    if (!root) throw new HarnessError('not_found', 'No data root is open.')
    const file = join(this.incomingDir, `${input.handoffId}.json`)
    const stored = readJsonOr<{ status?: string; bundle?: SessionHandoffBundle } | null>(file, null)
    if (!stored?.bundle) throw new HarnessError('not_found', 'Incoming handoff bundle was not found.')
    const bundle = stored.bundle

    if (bundle.gitDelta && !input.targetRepoRoot) {
      return {
        status: 'needs_folder',
        handoffId: bundle.handoffId,
        sessionId: bundle.sessionId,
        gitRemoteUrl: bundle.pathMap.gitRemoteUrl,
        sourceCwd: bundle.pathMap.sourceCwd,
        projectId: bundle.pathMap.projectId
      }
    }

    if (!input.overrideAccountOk && this.options.hasAccountForModel && !this.options.hasAccountForModel(bundle.model)) {
      return {
        status: 'needs_account',
        handoffId: bundle.handoffId,
        sessionId: bundle.sessionId,
        model: bundle.model
      }
    }

    // 1. Import runs.
    let importedRuns = 0
    for (const run of bundle.runs) {
      const dir = join(root, 'runs', run.runId)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'run.json'), run.runJson, 'utf8')
      if (run.eventsJsonl) writeFileSync(join(dir, 'events.jsonl'), run.eventsJsonl, 'utf8')
      importedRuns += 1
    }

    // 2. Import Pi histories and host thread metadata.
    const sessionDir = input.targetSessionDir ?? join(root, 'solo', 'threads', bundle.sessionId, 'pi')
    let importedFiles = writePackagedFiles(sessionDir, bundle.piFiles)
    if (bundle.hostFiles.length > 0) {
      const hostDir = input.targetHostThreadDir ?? join(root, 'solo', 'threads', bundle.sessionId)
      importedFiles += writePackagedFiles(hostDir, bundle.hostFiles)
    }

    // 3. Hydrate workspace (Git worktree for Code; managed workspace folder for Chat).
    let cwd: string
    let worktreePath: string | null = null
    let branch: string | null = null
    if (bundle.gitDelta && input.targetRepoRoot) {
      const hydrated = hydrateGitDelta(input.targetRepoRoot, bundle.gitDelta, bundle.handoffId)
      cwd = hydrated.worktreePath
      worktreePath = hydrated.worktreePath
      branch = hydrated.branch
      importedFiles += hydrated.appliedUntracked
    } else {
      cwd = join(root, 'solo', 'threads', bundle.sessionId, 'workspace')
      mkdirSync(cwd, { recursive: true })
      importedFiles += writePackagedFiles(cwd, bundle.managedWorkspaceFiles)
    }

    // 4. Import planning files into the new cwd's `.xagent/plan/`.
    if (bundle.planFiles.length > 0) {
      importedFiles += writePackagedFiles(join(cwd, '.xagent', 'plan'), bundle.planFiles)
    }

    const section = handoffContinuationSection(bundle, cwd)
    const self = await this.options.sync.devices.self()
    writeJson(this.leasePath(root, bundle.sessionId), {
      sessionId: bundle.sessionId,
      ownerDeviceId: self.id,
      handoffId: bundle.handoffId,
      movedAt: new Date().toISOString()
    } satisfies SessionLease)
    writeJson(file, { status: 'accepted', bundle })

    const resumeRunId = bundle.continuation?.runId ?? bundle.runs.at(-1)?.runId ?? null
    if (bundle.moveAndResume && this.options.onResume) {
      await this.options.onResume({ sessionId: bundle.sessionId, cwd, resumeRunId, continuationSection: section })
    }

    return {
      status: 'ready',
      handoffId: bundle.handoffId,
      sessionId: bundle.sessionId,
      cwd,
      worktreePath,
      branch,
      continuationSection: section,
      moveAndResume: bundle.moveAndResume,
      resumeRunId,
      importedRuns,
      importedFiles
    }
  }

  cancel(handoffId: string): { cancelled: boolean } {
    const file = join(this.incomingDir, `${handoffId}.json`)
    const stored = readJsonOr<{ status?: string; bundle?: SessionHandoffBundle } | null>(file, null)
    if (!stored?.bundle) return { cancelled: false }
    writeJson(file, { status: 'cancelled', bundle: stored.bundle })
    return { cancelled: true }
  }
}
