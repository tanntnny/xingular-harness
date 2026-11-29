// The standalone host prepares an isolated Harness terminal and supervises its frontend.
import { spawn as nodeSpawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

import { inheritedCredentialVars } from '../accounts/env'
import { fileSecretStore, type SecretStore } from '../accounts/secrets'
import { setLogSink } from '../core/bus'
import { TERMINAL_PRODUCT_NAME } from '../core/env'
import { interactiveProfileSecretStore, resolveInteractiveProfile, type InteractiveProfile, type InteractiveProfileOverrides, type SecretBackendDescriptor } from '../core/interactiveProfile'
import { createHarness, type Harness, type HarnessOptions } from '../harness'
import { DEFAULT_TUI_PRESET, isPresetId, parseSelectablePresetId, type PresetId, PRESETS } from '../presets/presets'
import { seedVariant } from '../variant/seed'
import * as variantStore from '../variant/store'
import type { TerminalLaunch } from './terminals'
import { REMOTE_CONTROL_ENV } from './client'
import { offerProfileMigration, terminalQuestion } from './profileMigration'

export interface StandalonePaths {
  dataRoot: string
  stateDir: string
  /**
   * `--account-state <dir>`: sign in as the accounts kept in that state directory. A launch that
   * shares it and the state's `secrets.json` sees the same sign-in, so one sign-in serves both.
   */
  accountState?: string | null
  /** `--worktree [name]`: start in a new managed worktree (true) or the named one. */
  worktree?: string | true | null
  /** `--preset <chat|workbench|code>`: domain preset to launch in. */
  preset?: PresetId | null
  /** `--variant <scope>`: run on that scope's head, as a host's agent of that scope does. */
  variant?: string | null
  /** `--remote-control`, `--rc`: turn on `/remote-control` as the terminal opens. */
  remoteControl?: boolean
  /**
   * `--daemon`: run in the long-lived harness for these folders, starting it when it is not running,
   * so a reply outlives this window (ADR-0083). The frontend is then a client of the harness.
   * `--no-daemon` and `XINGULAR_DAEMON=0` keep the window's own harness; the flag wins over the
   * environment, and either wins over `DAEMON_BY_DEFAULT`.
   */
  daemon?: boolean
  /** Where `daemon` came from: a launch that asked for it by name is told when it cannot have it; a default is not. */
  daemonSource?: 'flag' | 'environment' | 'default'
}

export interface StandaloneDependencies {
  home?: string
  cwd?: string
  stdinIsTTY?: boolean
  stdoutIsTTY?: boolean
  createSessionId?: () => string
  createHarness?: (options: HarnessOptions) => Harness
  hostSecretStore?: (descriptor: Extract<SecretBackendDescriptor, { kind: 'host' }>) => SecretStore | Promise<SecretStore>
  spawn?: typeof nodeSpawn
  /** Asks the person a question on the terminal; tests supply their own answers. */
  ask?: (question: string) => Promise<string>
}

export function standaloneArguments(argv: string[]): string[] | null {
  const command = argv[0]
  if (!command || command.startsWith('-')) return argv
  return command === 'terminal' ? argv.slice(1) : null
}

export interface ResolvedStandaloneOptions {
  paths: StandalonePaths
  profile: InteractiveProfile
}

/** Whether a window with neither the flag nor the environment variable runs in the long-lived harness (ADR-0085). */
export const DAEMON_BY_DEFAULT = true
export const DAEMON_ENV = 'XINGULAR_DAEMON'

function daemonFromEnvironment(value: string | undefined): boolean | undefined {
  const text = value?.trim().toLowerCase()
  if (text === '0' || text === 'false' || text === 'off' || text === 'no') return false
  if (text === '1' || text === 'true' || text === 'on' || text === 'yes') return true
  return undefined
}

/** The flag beats the environment, which beats the default. The default is off where the daemon cannot run. */
function daemonChoice(flag: boolean | undefined, environment: boolean | undefined): Pick<StandalonePaths, 'daemon' | 'daemonSource'> {
  if (flag !== undefined) return flag ? { daemon: true, daemonSource: 'flag' } : {}
  if (environment !== undefined) return environment ? { daemon: true, daemonSource: 'environment' } : {}
  return DAEMON_BY_DEFAULT && process.platform !== 'win32' ? { daemon: true, daemonSource: 'default' } : {}
}

export function resolveStandaloneOptions(argv: string[], home = homedir(), cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env): ResolvedStandaloneOptions {
  const overrides: InteractiveProfileOverrides = {}
  const given = new Set<string>()
  let worktree: StandalonePaths['worktree']
  let preset: StandalonePaths['preset']
  let variant: StandalonePaths['variant']
  let accountState: StandalonePaths['accountState']
  let remoteControl = false
  let daemon: boolean | undefined
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--remote-control' || argument === '--rc') {
      remoteControl = true
      continue
    }
    if (argument === '--daemon' || argument === '--no-daemon') {
      daemon = argument === '--daemon'
      continue
    }
    if (argument === '--worktree' || argument === '-w') {
      const name = argv[index + 1]
      if (name && !name.startsWith('-')) {
        worktree = name
        index += 1
      } else worktree = true
      continue
    }
    if (argument === '--preset') {
      const value = argv[index + 1]
      if (!value || value.startsWith('-')) throw new Error('--preset needs chat, workbench or code.')
      preset = parseSelectablePresetId(value)
      index += 1
      continue
    }
    if (argument === '--variant') {
      const scope = argv[index + 1]
      if (!scope || scope.startsWith('-')) throw new Error('--variant needs a variant scope.')
      variant = scope
      index += 1
      continue
    }
    if (argument === '--account-state') {
      const value = argv[index + 1]
      if (!value || value.startsWith('--')) throw new Error('--account-state needs a state directory path.')
      accountState = resolve(cwd, value)
      index += 1
      continue
    }
    if (argument !== '--data' && argument !== '--state') throw new Error(`Unknown standalone option: ${argument}`)
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) throw new Error(`${argument} needs a directory path.`)
    if (argument === '--data') overrides.dataRoot = resolve(cwd, value)
    else overrides.stateDir = resolve(cwd, value)
    given.add(argument)
    index += 1
  }

  // A home that is not a folder path (for example HOME set to the word "HOME") would put the
  // defaults, and the session socket, in whatever folder the command was started from.
  if (!isAbsolute(home) && !(given.has('--data') && given.has('--state'))) {
    throw new Error(`The home folder "${home}" is not an absolute path, so the default data and state folders cannot be placed. Set HOME to your home folder, or pass --data and --state with absolute folders.`)
  }

  // `npm run dev` passes these roots explicitly. Keep its profile and credentials separate from
  // the installed interactive profile, even when that production profile selects a host store.
  const devRoot = isAbsolute(home) ? join(home, '.xingular-harness-dev') : null
  const devData = devRoot ? join(devRoot, 'data') : null
  const devState = devRoot ? join(devRoot, 'state') : null
  const development = !!devRoot && (overrides.dataRoot === devData || overrides.stateDir === devState)
  const resolvedProfile: InteractiveProfile = isAbsolute(home)
    ? resolveInteractiveProfile({
        home,
        ...(development ? {
          configPath: join(devRoot!, 'profile.json'),
          legacyDefaults: {
            dataRoot: devData!,
            stateDir: devState!,
            defaultVariantScope: 'default',
            secretBackend: { kind: 'file', path: join(devState!, 'secrets.json') }
          }
        } : {}),
        overrides
      })
    : {
        version: 1,
        dataRoot: overrides.dataRoot!,
        stateDir: overrides.stateDir!,
        defaultVariantScope: 'default',
        secretBackend: { kind: 'file', path: join(overrides.stateDir!, 'secrets.json') }
      }
  // The standalone development launch has no host adapter and must not use the App's Keychain.
  const profile: InteractiveProfile = development
    ? { ...resolvedProfile, secretBackend: { kind: 'file', path: join(resolvedProfile.stateDir, 'secrets.json') } }
    : resolvedProfile
  return {
    profile,
    paths: {
      dataRoot: profile.dataRoot,
      stateDir: profile.stateDir,
      ...(accountState !== undefined ? { accountState } : {}),
      ...(worktree !== undefined ? { worktree } : {}),
      ...(preset !== undefined ? { preset } : {}),
      ...(variant !== undefined ? { variant } : {}),
      ...(remoteControl ? { remoteControl } : {}),
      ...daemonChoice(daemon, daemonFromEnvironment(env[DAEMON_ENV]))
    }
  }
}

/** The harness a standalone launch, or the long-lived harness for the same folders, runs. */
export async function createStandaloneHarness(paths: StandalonePaths, profile: InteractiveProfile, dependencies: Pick<StandaloneDependencies, 'createHarness' | 'hostSecretStore'> = {}, extra: Partial<HarnessOptions> = {}): Promise<Harness> {
  // `--account-state` takes both halves of another state's account identity, so its credentials
  // come from that state's own file store rather than from this launch's profile backend.
  const secrets = extra.secrets ?? (paths.accountState
    ? fileSecretStore(join(paths.accountState, 'secrets.json'))
    : await interactiveProfileSecretStore(profile, dependencies.hostSecretStore))
  const makeHarness = dependencies.createHarness ?? createHarness
  return makeHarness({
    dataRoot: paths.dataRoot,
    stateDir: paths.stateDir,
    ...(paths.accountState ? { accountsDir: join(paths.accountState, 'accounts') } : {}),
    productName: TERMINAL_PRODUCT_NAME,
    ...extra,
    secrets
  })
}

/** What every launch needs before its first terminal: the profile's default variant and an account. */
export function ensureStandaloneDefaults(harness: Harness, paths: StandalonePaths, profile: InteractiveProfile): string {
  const variantScope = paths.variant ?? paths.preset ?? profile.defaultVariantScope
  if ((variantScope === profile.defaultVariantScope || isPresetId(variantScope)) && !variantStore.head(paths.dataRoot, variantScope)) {
    variantStore.seed(
      paths.dataRoot,
      variantScope,
      seedVariant(paths.dataRoot, isPresetId(variantScope) ? { agentId: variantScope } : {}),
      isPresetId(variantScope) ? `Initial ${variantScope} preset variant` : 'interactive profile default'
    )
  }
  if (harness.accounts.overview().accounts.length === 0) harness.accounts.create('Default', 'subscription')
  return variantScope
}

/** Where a terminal in `cwd` keeps its compiled instructions and native history. */
export function terminalSessionFolder(dataRoot: string, cwd: string): string {
  return join(dataRoot, 'sessions', 'terminal', createHash('sha256').update(cwd).digest('hex'))
}

export function parseStandaloneOptions(argv: string[], home = homedir(), cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env): StandalonePaths {
  return resolveStandaloneOptions(argv, home, cwd, env).paths
}

function processEnvironment(overrides: Record<string, string | null>): NodeJS.ProcessEnv {
  const environment = { ...process.env }
  // The harness that prepared the launch (a daemon, started from another window) names the credential
  // variables of its own environment; this window's are dropped too, so none bypasses the account's sign-in.
  for (const name of inheritedCredentialVars(environment)) delete environment[name]
  for (const [name, value] of Object.entries(overrides)) {
    if (value === null) delete environment[name]
    else environment[name] = value
  }
  return environment
}

function exitCode(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code
  if (signal === 'SIGINT') return 130
  if (signal === 'SIGTERM') return 143
  if (signal === 'SIGHUP') return 129
  return 1
}

function spawnError(error: Error, launch: TerminalLaunch): Error {
  const code = (error as NodeJS.ErrnoException).code
  if (code !== 'ENOENT' && code !== 'EACCES' && code !== 'EPERM') return error
  const problem = code === 'ENOENT' ? 'was not found' : `could not start (${code})`
  return new Error(`Could not start the Harness terminal. The Bun executable "${launch.program}" ${problem}; install Bun or set XINGULAR_HARNESS_BUN, then run npm run build:tui.`, { cause: error })
}

export function spawnFrontend(launch: TerminalLaunch, cwd: string, spawn = nodeSpawn): Promise<number> {
  return new Promise((resolveExit, reject) => {
    const child = spawn(launch.program, launch.args, {
      cwd,
      env: processEnvironment(launch.env),
      stdio: 'inherit'
    })
    let settled = false
    let fatal = false
    const cleanup = (): void => {
      process.off('SIGINT', onInterrupt)
      process.off('SIGTERM', onTerminate)
      process.off('SIGHUP', onHangup)
      process.off('uncaughtException', onFatal)
      process.off('unhandledRejection', onFatal)
    }
    const finish = (action: () => void): void => {
      if (settled) return
      settled = true
      cleanup()
      action()
    }
    // Ctrl+C is delivered to both processes in the foreground process group. Keep this host
    // alive while the frontend handles it so the account credentials and harness socket are cleaned up.
    const onInterrupt = (): void => undefined
    const onTerminate = (): void => {
      child.kill('SIGTERM')
    }
    // The window closed: its frontend gets the same hangup and should end. One that is still there
    // after a moment has no terminal left to restore, so it is ended, and this host carries on
    // (a detached reply keeps running in the long-lived harness).
    const onHangup = (): void => {
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      }, 3000).unref()
    }
    // A client frontend's plugins run in this process (ADR-0083). An error nothing caught ends it, as
    // it ends an in-process frontend, but the window closes first so the terminal is left as it was.
    const onFatal = (error: unknown): void => {
      if (fatal) return
      fatal = true
      process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
      child.kill('SIGTERM')
      setTimeout(() => process.exit(1), 5000).unref()
    }

    process.on('SIGINT', onInterrupt)
    process.on('uncaughtException', onFatal)
    process.on('unhandledRejection', onFatal)
    process.on('SIGTERM', onTerminate)
    process.on('SIGHUP', onHangup)
    child.once('error', (error) => finish(() => reject(spawnError(error, launch))))
    child.once('exit', (code, signal) => {
      if (fatal) process.exit(1)
      finish(() => resolveExit(exitCode(code, signal)))
    })
  })
}

/**
 * `--worktree`: the named worktree of the repository in `cwd`, or a new managed one. Older managed
 * worktrees beyond the kept number are pruned (unsaved work is kept as a snapshot).
 */
async function enterWorktree(harness: Harness, cwd: string, wanted: string | true): Promise<{ id: string; path: string }> {
  const name = wanted === true ? undefined : wanted
  const existing = name ? (await harness.worktrees.list(cwd)).find((record) => record.name === name) : undefined
  if (existing) return existing
  const created = await harness.worktrees.create({ repo: cwd, ...(name ? { name } : {}) })
  process.stdout.write(`Working in worktree ${created.worktree.name} (${created.worktree.path}).\n`)
  if (created.setup.state === 'untrusted') process.stdout.write('This repository has a setup script you have not trusted; read .xharness/worktree-setup, then run: xagent worktree trust-setup\n')
  if (created.setup.state === 'failed') process.stdout.write(`The worktree setup script failed; see ${created.setup.log}.\n`)
  await harness.worktrees.prune({ repo: cwd }).catch(() => undefined)
  return created.worktree
}

/** Why this launch cannot use the long-lived harness, or null. */
function daemonUnsupported(dependencies: StandaloneDependencies, environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  // The daemon's socket and lock are Unix ones.
  if (platform === 'win32') return 'it is not available on Windows.'
  // Plugins that draw their own terminal components run in the window's own process.
  if (environment.XINGULAR_TERMINAL_RUNTIME === 'inprocess') return 'XINGULAR_TERMINAL_RUNTIME=inprocess runs the window in its own harness.'
  if (dependencies.createHarness) return 'the embedding program supplied its own harness.'
  return null
}

export async function runStandaloneTerminal(argv: string[], dependencies: StandaloneDependencies = {}): Promise<number> {
  if (!(dependencies.stdinIsTTY ?? process.stdin.isTTY) || !(dependencies.stdoutIsTTY ?? process.stdout.isTTY)) {
    throw new Error('The interactive Harness terminal needs a TTY. Run it from a terminal, or use `xagent serve` for a host process.')
  }

  let cwd = resolve(dependencies.cwd ?? process.cwd())
  // A profile still in the retired folder is moved first, with the person's approval, or the launch stops.
  const migration = await offerProfileMigration(argv, { home: dependencies.home ?? homedir(), ask: dependencies.ask ?? terminalQuestion() })
  if (migration === 'declined') return 1
  const { paths, profile } = resolveStandaloneOptions(argv, dependencies.home, cwd)
  if (paths.daemon) {
    const why = daemonUnsupported(dependencies)
    if (why && paths.daemonSource !== 'default') throw new Error(`The long-lived harness cannot be used: ${why} Run with --no-daemon.`)
    if (!why) {
      const { DAEMON_VERSION_MISMATCH, runDaemonTerminal } = await import('./daemon')
      // Credentials the application keeps (a host secret backend) are reachable only through a daemon that
      // application is connected to; a daemon this window starts could not read them.
      const hostCredentials = profile.secretBackend.kind === 'host' && !dependencies.hostSecretStore
      try {
        return await runDaemonTerminal({ paths, profile, cwd, startDaemon: !hostCredentials, ...(dependencies.spawn ? { spawn: dependencies.spawn } : {}), ...(dependencies.createSessionId ? { createSessionId: dependencies.createSessionId } : {}) })
      } catch (error) {
        const { code, beforeFrontend } = error as { code?: string; beforeFrontend?: boolean }
        // No harness holds the application's credentials: say so, as the window's own harness would.
        if (hostCredentials && code === 'daemon_not_running') await interactiveProfileSecretStore(profile, dependencies.hostSecretStore)
        // Nothing has drawn on the terminal yet. An older harness still serves other windows or a reply (do
        // not kill it), the folder cannot hold the socket, or the daemon would not start: this window runs
        // alone. A window that asked for the daemon by name is told instead, except where nobody could have
        // had it (a version or folder that differs).
        const fallsBack = code === DAEMON_VERSION_MISMATCH || code === 'socket_path_too_long' || (paths.daemonSource === 'default' && beforeFrontend === true)
        if (!fallsBack) throw error
        process.stderr.write(`${(error as Error).message}\nThis window runs in its own harness.\n`)
      }
    }
  }
  const harness = await createStandaloneHarness(paths, profile, dependencies)
  const newSessionId = dependencies.createSessionId ?? randomUUID
  let current = { sessionId: newSessionId(), accountId: null as string | null, nativeSessionId: null as string | null }
  // The frontend draws on this terminal, so the host's diagnostics go to a file the person can read instead.
  const logFile = join(paths.stateDir, 'harness.log')
  setLogSink((text) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${text}\n`)
    } catch {
      // Diagnostics are best effort; a full disk must not stop the terminal.
    }
  })

  try {
    await harness.ready
    let variantScope = ensureStandaloneDefaults(harness, paths, profile)
    let activePreset: PresetId = paths.preset ?? DEFAULT_TUI_PRESET
    let presetSelected = !!paths.preset

    let worktreeId: string | null = null
    if (paths.worktree) {
      const worktree = await enterWorktree(harness, cwd, paths.worktree)
      cwd = worktree.path
      worktreeId = worktree.id
    }
    // The version this conversation runs: the head at start, or one the person switched to (PROP-0052).
    let variantVersion: string | null = null
    for (;;) {
      const sessionFolder = terminalSessionFolder(paths.dataRoot, cwd)
      const runFields = {
        ...(worktreeId ? { worktreeId } : {}),
        ...(presetSelected ? { preset: activePreset } : {})
      }
      const launch = await harness.terminals.prepare({
        ...current,
        cwd,
        sessionFolder,
        variant: { scope: variantScope, ...(variantVersion ? { version: variantVersion } : {}) },
        ...(Object.keys(runFields).length > 0 ? { run: runFields } : {})
      })
      const code = await spawnFrontend(paths.remoteControl ? { ...launch, env: { ...launch.env, [REMOTE_CONTROL_ENV]: '1' } } : launch, cwd, dependencies.spawn)
      // `/accounts`, `/worktree`, and `/preset` ask for a switch and end the frontend. An account switch resumes
      // the conversation; a folder switch starts a new one there.
      const next = harness.terminals.takeRelaunch(current.sessionId)
      if (!next) return code
      if (next.cwd) {
        process.stdout.write(`Opening ${next.cwd}.\n`)
        cwd = next.cwd
        worktreeId = next.worktreeId ?? null
      } else if (next.preset) {
        activePreset = next.preset
        presetSelected = true
        variantScope = ensureStandaloneDefaults(harness, { ...paths, preset: next.preset, variant: undefined }, profile)
        variantVersion = null
        process.stdout.write(`Switching this terminal to ${PRESETS[next.preset].label}.\n`)
      } else if (next.variantVersion) {
        process.stdout.write(`Switching this conversation to variant version ${next.variantVersion.slice(0, 8)}.\n`)
        variantVersion = next.variantVersion
      } else process.stdout.write(`Switching this session to account ${harness.accounts.find(next.accountId).label}.\n`)
      await harness.terminals.dispose(current.sessionId)
      current = { sessionId: newSessionId(), accountId: next.accountId, nativeSessionId: next.nativeSessionId }
    }
  } finally {
    await harness.terminals.dispose(current.sessionId)
    await harness.close()
    setLogSink(null)
  }
}
