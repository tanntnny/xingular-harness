// Share links, saved in the state folder (owner-only). The records are the truth; an artifact's
// `sharedWith` only mirrors them (`link:<shareId>`).
//
// <stateDir>/artifact-shares.json  { version: 1, port, shares: [{ id, artifactId, token, scope, interface, createdAt }] }
import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'

import { readJson } from '../../core/fs'

export const shareSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  artifactId: z.string().min(1),
  /** 32 random bytes, base64url: the whole key to the link. */
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  /** Only `network` today; `cloud` is reserved for a later transport behind the same methods. */
  scope: z.literal('network'),
  interface: z.enum(['lan', 'tailscale']),
  createdAt: z.string()
})
export type ArtifactShare = z.infer<typeof shareSchema>

const fileSchema = z.object({
  version: z.literal(1),
  port: z.number().int().min(1).max(65_535).nullable(),
  shares: z.array(shareSchema)
})
export type ShareFile = z.infer<typeof fileSchema>

export class ShareRecords {
  private readonly path: string
  private state: ShareFile

  constructor(stateDir: string) {
    this.path = join(stateDir, 'artifact-shares.json')
    this.state = ShareRecords.load(this.path)
  }

  private static load(path: string): ShareFile {
    try {
      const parsed = fileSchema.safeParse(readJson<unknown>(path))
      if (parsed.success) return parsed.data
    } catch {
      // An unreadable file holds no usable shares; it is replaced on the next save.
    }
    return { version: 1, port: null, shares: [] }
  }

  get port(): number | null {
    return this.state.port
  }

  all(): ArtifactShare[] {
    return [...this.state.shares]
  }

  add(share: ArtifactShare): void {
    this.save({ ...this.state, shares: [...this.state.shares, share] })
  }

  remove(predicate: (share: ArtifactShare) => boolean): ArtifactShare[] {
    const removed = this.state.shares.filter(predicate)
    if (removed.length) this.save({ ...this.state, shares: this.state.shares.filter((share) => !predicate(share)) })
    return removed
  }

  setPort(port: number): void {
    if (this.state.port !== port) this.save({ ...this.state, port })
  }

  private save(next: ShareFile): void {
    // Written owner-only from the first byte, then renamed into place.
    mkdirSync(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
      renameSync(temporary, this.path)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
    this.state = next
  }
}
