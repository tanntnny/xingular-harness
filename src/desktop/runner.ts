// Runs one agent-desktop command and reads the single JSON envelope it prints. The child gets no
// shell, a scrubbed environment, its own process group (killed whole on timeout or interrupt), and
// a cap on what it may print. Flags that widen what a command may do are refused here, so no tool
// can pass them whatever the model asks for.
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'

import type { DesktopBinary } from './binary'

export interface DesktopError {
  code: string
  message: string
  suggestion?: string
  /** The program's own word on whether repeating the command is safe: only `safe` means it. */
  retry: string
  delivery: string
}

export interface Envelope {
  ok: boolean
  command: string
  data: unknown
  error: DesktopError | null
}

export interface RunOptions {
  binary: DesktopBinary
  /** The program's state folder (`AGENT_DESKTOP_HOME`), kept under the Harness state directory. */
  home: string
  /** Text for the command's standard input; keeps typed text out of the process list. */
  stdin?: string
  timeoutMs?: number
  signal?: AbortSignal
  maxOutput?: number
}

/** Flags no tool may pass: physical input, bypassing a safety check, tracing, sessions, and debug files with screen content. */
const FORBIDDEN = new Set(['--headed', '--force', '--debug', '--trace', '--trace-strict', '--session', '--agent-id', '--screenshot', '--screenshots', '--cursor', '--multi-agent'])
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_OUTPUT = 2 * 1024 * 1024

function failure(code: string, message: string, retry = 'unknown'): Envelope {
  return { ok: false, command: '', data: null, error: { code, message, retry, delivery: 'unknown' } }
}

function parse(stdout: string, stderr: string): Envelope {
  try {
    const value = JSON.parse(stdout) as { ok?: unknown; command?: unknown; data?: unknown; error?: { code?: unknown; message?: unknown; suggestion?: unknown; disposition?: { retry?: unknown; delivery?: unknown } } }
    if (typeof value.ok !== 'boolean') throw new Error('no ok field')
    if (value.ok) return { ok: true, command: String(value.command ?? ''), data: value.data ?? null, error: null }
    const error = value.error ?? {}
    return {
      ok: false, command: String(value.command ?? ''), data: null,
      error: {
        code: typeof error.code === 'string' ? error.code : 'INTERNAL', message: typeof error.message === 'string' ? error.message : 'The command failed.',
        ...(typeof error.suggestion === 'string' ? { suggestion: error.suggestion } : {}),
        retry: typeof error.disposition?.retry === 'string' ? error.disposition.retry : 'unknown', delivery: typeof error.disposition?.delivery === 'string' ? error.disposition.delivery : 'unknown'
      }
    }
  } catch {
    return failure('BAD_OUTPUT', `agent-desktop printed something that is not its JSON envelope${stderr.trim() ? `: ${stderr.trim().slice(-300)}` : '.'}`)
  }
}

export function runDesktop(args: readonly string[], options: RunOptions): Promise<Envelope> {
  const forbidden = args.find((arg) => FORBIDDEN.has(arg.split('=')[0]))
  if (forbidden) return Promise.resolve(failure('FORBIDDEN_FLAG', `${forbidden} is never passed to agent-desktop.`, 'safe'))
  if (options.signal?.aborted) return Promise.resolve(failure('INTERRUPTED', 'The run was interrupted before the command started.', 'safe'))
  mkdirSync(options.home, { recursive: true, mode: 0o700 })
  chmodSync(options.home, 0o700)
  const maxOutput = options.maxOutput ?? DEFAULT_MAX_OUTPUT

  return new Promise((resolve) => {
    const child = spawn(options.binary.binary, [...args], {
      shell: false,
      detached: true,
      stdio: [options.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      env: {
        PATH: '/usr/bin:/bin',
        HOME: homedir(),
        TMPDIR: process.env.TMPDIR ?? tmpdir(),
        LANG: 'en_US.UTF-8',
        AGENT_DESKTOP_HOME: options.home,
        AGENT_DESKTOP_MACOS_HELPER_PATH: options.binary.helper
      }
    })
    let stdout = ''
    let stderr = ''
    let done = false
    const kill = (): void => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL')
      } catch { /* already gone */ }
    }
    const finish = (envelope: Envelope): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      kill()
      resolve(envelope)
    }
    const onAbort = (): void => finish(failure('INTERRUPTED', 'The run was interrupted while the command ran. Its outcome is unknown.'))
    const timer = setTimeout(() => finish(failure('LOCAL_TIMEOUT', `agent-desktop did not answer within ${Math.round((options.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)} seconds. Its outcome is unknown.`)), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout!.setEncoding('utf8')
    child.stderr!.setEncoding('utf8')
    child.stdout!.on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > maxOutput) finish(failure('OUTPUT_TOO_LARGE', `agent-desktop printed more than ${Math.round(maxOutput / 1024)} KiB. Ask for less: a smaller window, a root ref, or the skeleton.`, 'safe'))
    })
    child.stderr!.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4096) })
    child.on('error', (error) => finish(failure('SPAWN_FAILED', `agent-desktop could not start: ${error.message}`, 'safe')))
    child.on('close', () => finish(parse(stdout, stderr)))
    if (options.stdin !== undefined) {
      child.stdin!.on('error', () => undefined)
      child.stdin!.end(options.stdin)
    }
  })
}
