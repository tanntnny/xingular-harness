// A personal shell is controlled by a person, separately from agent tool execution.
export interface PersonalShellSize {
  cols: number
  rows: number
}

export interface PersonalShellCreate extends PersonalShellSize {
  cwd: string
}

export interface PersonalShellAttachment {
  id: string
  /** Base64-encoded PTY bytes since the requested cursor. */
  data: string
  cursor: string
  /** True when the host discarded output before the requested cursor. */
  truncated: boolean
  exited: boolean
  exitCode: number | null
}

/** Host-owned PTYs. These methods are for a person's UI and are never agent tools. */
export interface PersonalShellBackend {
  /** Optional per-call readiness, for backends whose availability depends on the caller. */
  available?(): boolean
  create(input: PersonalShellCreate): Promise<{ id: string }>
  attach(id: string, cursor: string | null): Promise<PersonalShellAttachment>
  write(id: string, data: string): Promise<void>
  resize(id: string, size: PersonalShellSize): Promise<void>
  close(id: string): Promise<void>
}
