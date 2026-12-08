#!/usr/bin/env node
// The `xagent` command.
//
//   xagent serve --state <dir> [--data <dir>] [--name <product>] [--builtins <dir>]…
//                [--host-secrets] [--host-policy] [--host-tools] [--host-directory]
//       Serves the harness to a host process over stdin/stdout (newline-delimited JSON).
//   xagent wiki <command>     Project notes, skills and history, from inside a terminal session.
//   xagent refine <command>   Refine a variant from evidence (refine demo needs no model).
//   xagent mcp <command>      Connected apps, from inside a terminal session.
//   xagent plugins <command>  List, install, switch and trust plugins.
//   xagent web <command>      Search keys for web_search.
//   xagent browser <command>  How the agent's browser runs.
//   xagent desktop <command>  Which apps desktop control may use.
//   xagent worktree <command> Managed git worktrees of the repository you are in.
//   xagent specs <command>    Check specs, and commit an approved one (spec-workflow).
import { resolve } from 'node:path'

import { log } from './core/bus'
import { PACKAGE_VERSION } from './core/version'
import { createHarness, type HarnessOptions } from './harness'
import { runPluginsCli, terminalAsk } from './plugins/cli'
import { runHubCli } from './hub/cli'
import { runRefineCli } from './refine/cli'
import { runBrowserCli, runWebCli } from './world/cli'
import { remoteDirectory, remotePersonalShell, remotePolicy, remoteSecrets, remoteTools } from './server/remote'
import { RpcPeer, stdioTransport } from './server/rpc'
import { attach } from './server/serve'
import { runAppsCli, runWikiCli } from './terminal/cli'
import { findLegacyProfile, legacyProfileMessage, namesItsFolders } from './terminal/profileMigration'
import { runProfileCli } from './terminal/profileCli'
import { runStandaloneTerminal, standaloneArguments } from './terminal/standalone'
import { runWorktreeCli } from './worktrees/cli'
import { runUpdateCli } from './update/cli'

const USAGE = `Usage: xagent [--data <dir>] [--state <dir>]
       xagent <terminal | serve | daemon | attach | update | wiki | mcp | plugins | hub | refine | web | browser | desktop | worktree | profile> [arguments]

  --version          Print the package version
  update [--check]   Check npm for a newer version and offer to install it
  (no command)       Start the interactive Harness terminal
  terminal           Start the interactive Harness terminal
  serve --state <dir> [--data <dir>] [--name <product>] [--builtins <dir>]
        [--host-secrets] [--host-policy] [--host-tools] [--host-directory] [--host-personal-shell]
                     Serve the harness over newline-delimited JSON
  wiki <command>     Wiki, skill and history commands for a terminal session
  mcp <command>      Connected-app commands for a terminal session
  plugins <command>  List, install, switch and trust plugins (plugins help)
  hub <command>      Browse and install curated items (hub help)
  refine <command>   Refine a harness from evidence (refine demo, refine run)
  web <command>      Search keys for the web tools (web help)
  browser <command>  How the agent's browser runs (browser help)
  desktop <command>  Which apps desktop control may use (desktop help)
  worktree <command> Managed git worktrees (worktree help)
  specs <command>    Check specs; commit an approved spec (specs check | specs commit <capability>)
  profile <command>  Show, adopt or migrate the profile the terminal and the App share (profile show | adopt | migrate)

Standalone terminal options:
  --data <dir>       Data directory (interactive profile default; otherwise
                     ~/.xagent/data; npm run dev passes its own data root)
  --state <dir>      State directory (interactive profile default; otherwise
                     ~/.xagent/state; npm run dev passes its own state directory)
  --account-state <dir>
                     Sign in as the accounts kept in that state directory (its
                     accounts folder and secrets file); npm run dev shares the
                     installed command's account state by default
  --worktree [name], -w [name]
                     Start in a new managed worktree of this repository, or in
                     the named one
  --preset <name>    Domain preset: chat, workbench, or code (default: code)
  --variant <scope>  Run on this variant scope's head (default: interactive profile scope)
  --remote-control, --rc
                     Turn on /remote-control at start, to continue from a phone or iPad
  --daemon           Run in the long-lived harness for these folders (the default: started when
                     needed, so a reply keeps running when this window closes)
  --no-daemon        Run in this window's own harness (also XINGULAR_DAEMON=0)

Long-lived harness (ADR-0083, ADR-0085):
  daemon <start | stop | status>
                     Start, stop or check the harness that windows use by default
  attach [session]   Reattach a window to a reply that kept running after its window closed
  daemon run --host-config <file>
                     Start the harness with a host's launch options (a host that connects to it)
`

function flags(argv: string[]): { values: Record<string, string[]>; switches: Set<string> } {
  const values: Record<string, string[]> = {}
  const switches = new Set<string>()
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index]
    if (!name.startsWith('--')) continue
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      ;(values[name.slice(2)] ??= []).push(next)
      index += 1
    } else switches.add(name.slice(2))
  }
  return { values, switches }
}

function serveCommand(argv: string[]): Promise<number> {
  const { values, switches } = flags(argv)
  const stateArgument = values.state?.[0]
  if (!stateArgument) {
    process.stderr.write('serve needs --state <dir>.\n')
    return Promise.resolve(2)
  }
  // The socket path is built from this folder, so a relative one would depend on where the host ran.
  const stateDir = resolve(stateArgument)
  const peer = new RpcPeer(stdioTransport())
  const options: HarnessOptions = {
    stateDir,
    dataRoot: values.data?.[0] ? resolve(values.data[0]) : null,
    productName: values.name?.[0],
    builtins: values.builtins,
    ...(switches.has('host-secrets') ? { secrets: remoteSecrets(peer) } : {}),
    ...(switches.has('host-policy') ? { policy: remotePolicy(peer) } : {}),
    ...(switches.has('host-directory') ? { directory: remoteDirectory(peer) } : {}),
    ...(switches.has('host-personal-shell') ? { personalShell: remotePersonalShell(peer) } : {})
  }
  const harness = createHarness(options)
  if (switches.has('host-tools')) harness.sessions.provide(remoteTools(peer))
  attach(harness, peer)
  return new Promise<number>((resolve) => {
    let closing = false
    const shutdown = (): void => {
      if (closing) return
      closing = true
      void Promise.race([harness.close(), new Promise((done) => setTimeout(done, 5000))]).then(() => resolve(0))
    }
    peer.handle('harness.shutdown', () => void setImmediate(shutdown))
    process.stdin.on('end', shutdown)
    process.on('SIGTERM', shutdown)
    process.on('SIGINT', shutdown)
    peer.send({ notice: { type: 'ready' } })
    log('ready')
  })
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v')) {
    process.stdout.write(`${PACKAGE_VERSION}\n`)
    return 0
  }
  const [command, ...rest] = argv
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(USAGE)
    return 0
  }
  const terminalArgs = standaloneArguments(argv)
  if (terminalArgs !== null) return runStandaloneTerminal(terminalArgs)
  if (command === 'serve') return serveCommand(rest)
  if (command === 'daemon' || command === 'attach') {
    // ADR-0083: the long-lived harness for these folders, and reattaching a window to it.
    const positional = rest[0] && !rest[0].startsWith('-') ? rest[0] : undefined
    const given = positional ? rest.slice(1) : rest
    // A host that starts the daemon passes its launch options as a file (page 11).
    const configAt = given.indexOf('--host-config')
    const hostConfig = configAt >= 0 ? given[configAt + 1] : undefined
    if (configAt >= 0 && !hostConfig) throw new Error('--host-config needs a file path.')
    const { resolveStandaloneOptions } = await import('./terminal/standalone')
    // A host names its folders in its launch file; a window that names none uses the shared profile folder.
    if (!hostConfig && !namesItsFolders(given)) {
      const found = findLegacyProfile()
      if (found) throw new Error(legacyProfileMessage(found))
    }
    const { paths, profile } = resolveStandaloneOptions(configAt >= 0 ? [...given.slice(0, configAt), ...given.slice(configAt + 2)] : given)
    const daemon = await import('./terminal/daemon')
    return command === 'daemon' ? daemon.runDaemonCommand(positional, paths, profile, hostConfig) : daemon.runAttach(paths, profile, positional, process.cwd())
  }
  if (command === 'update') {
    const { resolveStandaloneOptions } = await import('./terminal/standalone')
    const { paths } = resolveStandaloneOptions(rest.filter(argument => argument !== '--check'))
    return runUpdateCli(rest, { ask: terminalAsk(), stateDir: paths.stateDir })
  }
  if (command === 'wiki') return runWikiCli(rest)
  if (command === 'mcp') return runAppsCli(rest)
  if (command === 'plugins') return runPluginsCli(rest, { ask: terminalAsk() })
  if (command === 'hub') return runHubCli(rest)
  if (command === 'refine') return runRefineCli(rest)
  if (command === 'web') return runWebCli(rest)
  if (command === 'browser') return runBrowserCli(rest)
  if (command === 'desktop') return (await import('./desktop/cli')).runDesktopCli(rest)
  if (command === 'worktree') return runWorktreeCli(rest)
  if (command === 'specs') return (await import('./specs/cli')).runSpecsCli(rest)
  if (command === 'devices') return (await import('./sync/cli')).runDevicesCli(rest)
  if (command === 'sync') return (await import('./sync/cli')).runSyncCli(rest)
  if (command === 'handoff') return (await import('./sync/cli')).runHandoffCli(rest)
  if (command === 'profile') return runProfileCli(rest, { ask: terminalAsk() })
  process.stdout.write(USAGE)
  return command ? 2 : 0
}

void main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
)
