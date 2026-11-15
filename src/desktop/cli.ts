// `xagent desktop`: what a person decides about desktop control on this device. Approving an app
// here, or in the desktop settings of a host, is the same act as answering the question card.
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { PROFILE_DIRECTORY } from '../core/interactiveProfile'
import { neverAllowed } from './apps'
import { approveApp, isBundleId, readDesktopConfig, revokeApp, setAlwaysAllow } from './config'
import { desktopStatus, type DesktopStatus } from './part'

export const DESKTOP_USAGE = `Usage: xagent desktop [status | apps | approve <bundle id> [--name <name>] | revoke <bundle id> | always-allow [on|off]] [--state <dir>]

  status                  Whether agent-desktop runs, what macOS allows, and the approved apps
  apps                    The apps you approved for desktop control
  approve <bundle id>     Approve an app by bundle id (the agent also asks the first time it needs one)
  revoke <bundle id>      Stop allowing an app
  always-allow [on|off]   Always allow desktop control across all non-forbidden apps without asking

Turn the plugin on with: xagent plugins (Desktop control).
`

export interface DesktopCliDependencies {
  home?: string
  write?: (text: string) => void
  status?: (stateDir: string) => Promise<DesktopStatus>
}

function stateOf(argv: string[], home: string): { args: string[]; stateDir: string } {
  const args: string[] = []
  let stateDir = join(home, PROFILE_DIRECTORY, 'state')
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--state') stateDir = resolve(argv[++index] ?? stateDir)
    else args.push(argv[index])
  }
  return { args, stateDir }
}

const apps = (list: DesktopStatus['approvedApps']): string => list.length ? list.map((app) => `  ${app.bundleId}  ${app.name}`).join('\n') : '  none'

export async function runDesktopCli(argv: string[], dependencies: DesktopCliDependencies = {}): Promise<number> {
  const write = dependencies.write ?? ((text: string) => void process.stdout.write(text))
  const { args, stateDir } = stateOf(argv, dependencies.home ?? homedir())
  const [command = 'status', ...rest] = args
  if (command === 'status') {
    const status = await (dependencies.status ?? ((dir: string) => desktopStatus({ stateDir: dir })))(stateDir)
    write(`agent-desktop:   ${status.available ? `${status.version} runs` : 'not available'}${status.reason ? `\n                  ${status.reason}` : ''}\n`)
    write(`Accessibility:   ${status.permissions?.accessibility ?? 'not checked'}\n`)
    write(`Screen Recording: ${status.permissions?.screenRecording ?? 'not checked'} (only desktop_screenshot needs it)\n`)
    write(`Always allow:    ${status.alwaysAllow ? 'enabled' : 'disabled'}\n`)
    write(`Approved apps:\n${apps(status.approvedApps)}\n`)
    if (status.permissions?.accessibility === 'denied') write('Allow Accessibility for the app that launches the Harness in System Settings > Privacy & Security.\n')
    return 0
  }
  if (command === 'always-allow') {
    const [action] = rest
    if (action === 'on' || action === 'enable' || action === 'true') {
      setAlwaysAllow(stateDir, true)
      write('Always allow:    enabled\n')
      return 0
    }
    if (action === 'off' || action === 'disable' || action === 'false') {
      setAlwaysAllow(stateDir, false)
      write('Always allow:    disabled\n')
      return 0
    }
    if (!action) {
      const config = readDesktopConfig(stateDir)
      write(`Always allow:    ${config.alwaysAllow ? 'enabled' : 'disabled'}\n`)
      return 0
    }
    write('Specify "on" or "off": xagent desktop always-allow [on|off]\n')
    return 2
  }
  if (command === 'apps') {
    write(`${apps(readDesktopConfig(stateDir).approvedApps)}\n`)
    return 0
  }
  if (command === 'approve') {
    const [bundleId, ...options] = rest
    const named = options.indexOf('--name')
    if (!isBundleId(bundleId)) {
      write('Name the app by its bundle id, like com.apple.TextEdit. `xagent desktop status` lists the apps you approved; the agent lists running apps with desktop_apps.\n')
      return 2
    }
    const never = neverAllowed(bundleId)
    if (never) {
      write(`${bundleId} cannot be approved: ${never}.\n`)
      return 2
    }
    const name = named >= 0 && options[named + 1] ? options[named + 1] : bundleId
    write(`Approved:\n${apps(approveApp(stateDir, { bundleId, name }).approvedApps)}\n`)
    return 0
  }
  if (command === 'revoke') {
    if (!isBundleId(rest[0])) {
      write('Name the app by its bundle id.\n')
      return 2
    }
    write(`Approved:\n${apps(revokeApp(stateDir, rest[0]).approvedApps)}\n`)
    return 0
  }
  write(DESKTOP_USAGE)
  return command === 'help' ? 0 : 2
}
