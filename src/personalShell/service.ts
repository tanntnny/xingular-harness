import { isAbsolute } from 'node:path'
import { HarnessError, invalid } from '../core/errors'
import type { PersonalShellBackend, PersonalShellCreate, PersonalShellSize } from './contracts'

const identifier = (id: unknown): string => {
  if (typeof id !== 'string' || !id || id.length > 256) throw invalid('id must be a non-empty shell identifier.')
  return id
}

const size = (input: PersonalShellSize): PersonalShellSize => {
  if (!Number.isInteger(input?.cols) || !Number.isInteger(input?.rows) || input.cols < 1 || input.cols > 1000 || input.rows < 1 || input.rows > 1000) throw invalid('cols and rows must be integers between 1 and 1000.')
  return { cols: input.cols, rows: input.rows }
}

/** Person-facing transport for a host-owned shell, never registered as an agent tool. */
export class PersonalShells {
  constructor(private readonly backend?: PersonalShellBackend) {}

  status(): { available: boolean; reason: string | null } {
    return this.backend && (this.backend.available?.() ?? true) ? { available: true, reason: null } : { available: false, reason: 'No host personal shell backend is connected.' }
  }

  private host(): PersonalShellBackend {
    if (!this.backend) throw new HarnessError('host_unavailable', 'Personal shell is unavailable: no host backend is connected.')
    return this.backend
  }

  create(input: PersonalShellCreate) {
    if (typeof input?.cwd !== 'string' || !isAbsolute(input.cwd) || input.cwd.includes('\0')) throw invalid('cwd must be an absolute directory path.')
    return this.host().create({ cwd: input.cwd, ...size(input) })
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
  close(id: string) { return this.host().close(identifier(id)) }
}
