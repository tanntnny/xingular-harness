// A personal shell is controlled by a person, separately from agent tool execution.
export interface PersonalShellSize {
  cols: number
  rows: number
}

export interface PersonalShellCreate extends PersonalShellSize {
  cwd: string
  /**
   * An opaque key the host chooses, such as the screen or conversation the shell was opened from.
   * The harness only stores and returns it, so a host can find its shells again after a reload.
   */
  owner?: string | null
}

/** What a host reports about one of its shells, for listing them; never the shell's output. */
export interface PersonalShellInfo {
  id: string
  owner: string | null
  cwd: string
  /** ISO time the shell started. */
  startedAt: string
  exited: boolean
  exitCode: number | null
  /** The name of the foreground process when the backend can tell, such as `zsh` or `node`. */
  foreground: string | null
  /** The shell program's own name, so a caller can tell an idle prompt from a running command. */
  shell: string | null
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
  /** The host's shells. A backend without it lists none. */
  list?(): Promise<PersonalShellInfo[]>
}
