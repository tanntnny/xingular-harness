import { isAbsolute } from 'node:path'
import { HarnessError, invalid } from '../core/errors'
import type { PersonalShellBackend, PersonalShellCreate, PersonalShellInfo, PersonalShellSize } from './contracts'

const identifier = (id: unknown): string => {
  if (typeof id !== 'string' || !id || id.length > 256) throw invalid('id must be a non-empty shell identifier.')
  return id
}

const size = (input: PersonalShellSize): PersonalShellSize => {
  if (!Number.isInteger(input?.cols) || !Number.isInteger(input?.rows) || input.cols < 1 || input.cols > 1000 || input.rows < 1 || input.rows > 1000) throw invalid('cols and rows must be integers between 1 and 1000.')
  return { cols: input.cols, rows: input.rows }
}

const ownerOf = (owner: unknown): string | null => {
  if (owner === undefined || owner === null) return null
  if (typeof owner !== 'string' || !owner || owner.length > 256 || owner.includes('\0')) throw invalid('owner must be a non-empty string of at most 256 characters.')
  return owner
}

const text = (value: unknown, limit = 4096): string | null => typeof value === 'string' && value && value.length <= limit ? value : null

/** One reported shell, or null when the host's entry is not usable. */
function shellInfo(value: unknown): PersonalShellInfo | null {
  if (typeof value !== 'object' || value === null) return null
  const entry = value as Record<string, unknown>
  const id = text(entry.id, 256)
  const cwd = text(entry.cwd)
  if (!id || !cwd) return null
  return {
    id,
    owner: text(entry.owner, 256),
    cwd,
    startedAt: text(entry.startedAt, 64) ?? new Date(0).toISOString(),
    exited: entry.exited === true,
    exitCode: typeof entry.exitCode === 'number' && Number.isInteger(entry.exitCode) ? entry.exitCode : null,
    foreground: text(entry.foreground, 256),
    shell: text(entry.shell, 256)
  }
}

/**
 * Person-facing transport for a host-owned shell, never registered as an agent tool. `changed` is
 * told whenever the set of shells or one shell's state may differ, so listeners read `list` again.
 */
export class PersonalShells {
  constructor(private readonly backend?: PersonalShellBackend, private readonly changed: () => void = () => undefined) {}

  status(): { available: boolean; reason: string | null } {
    return this.backend && (this.backend.available?.() ?? true) ? { available: true, reason: null } : { available: false, reason: 'No host personal shell backend is connected.' }
  }

  private host(): PersonalShellBackend {
    if (!this.backend) throw new HarnessError('host_unavailable', 'Personal shell is unavailable: no host backend is connected.')
    return this.backend
  }

  create(input: PersonalShellCreate) {
    if (typeof input?.cwd !== 'string' || !isAbsolute(input.cwd) || input.cwd.includes('\0')) throw invalid('cwd must be an absolute directory path.')
    const owner = ownerOf(input.owner)
    return this.host().create({ cwd: input.cwd, ...size(input), ...(owner ? { owner } : {}) }).then(created => {
      this.changed()
      return created
    })
  }

  attach(id: string, cursor: unknown = null) {
    if (cursor !== null && (typeof cursor !== 'string' || !cursor || cursor.length > 256)) throw invalid('cursor must be a non-empty string or null.')
    return this.host().attach(identifier(id), cursor)
  }
  write(id: string, data: string) {
    if (typeof data !== 'string' || data.length > 1_000_000) throw invalid('data must be text of at most 1000000 characters.')
    return this.host().write(identifier(id), data)
  }
  resize(id: string, dimensions: PersonalShellSize) { return this.host().resize(identifier(id), size(dimensions)) }
  async close(id: string): Promise<void> {
    await this.host().close(identifier(id))
    this.changed()
  }

  /** Every shell the host reports, oldest first. No backend, or one that cannot list, lists none. */
  async list(): Promise<PersonalShellInfo[]> {
    if (!this.backend?.list || !(this.backend.available?.() ?? true)) return []
    const reported = await this.backend.list()
    return (Array.isArray(reported) ? reported : [])
      .map(shellInfo)
      .filter((entry): entry is PersonalShellInfo => entry !== null)
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
  }

  /** The host says a shell changed on its own, such as one that exited. */
  reportChanged(): null {
    this.changed()
    return null
  }
}
