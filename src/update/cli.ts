import { PACKAGE_VERSION } from '../core/version'
import { checkForUpdate, findPackageRoot, type UpdateStatus } from './check'
import { installUpdate } from './install'

export interface UpdateCliOptions {
  ask?: (question: string) => Promise<string>
  stateDir: string
  write?: (text: string) => void
  check?: typeof checkForUpdate
  install?: typeof installUpdate
}

export function updateStatusText(status: UpdateStatus): string {
  switch (status.state) {
    case 'available': return `Xingular Harness ${status.latest} is available (you have ${status.current}, ${status.channel} channel).`
    case 'current': return `You have the newest ${status.channel} version, ${status.current}.`
    case 'disabled': return `Update check skipped: ${status.reason}`
    default: return `Could not check for updates: ${status.reason ?? 'unknown error'}. Install by hand with: ${status.installCommand}`
  }
}

/** `xagent update [--check]`: checks npm now and, after the person agrees, installs the newer version. */
export async function runUpdateCli(argv: string[], options: UpdateCliOptions): Promise<number> {
  const write = options.write ?? ((text: string) => { process.stdout.write(text) })
  const status = await (options.check ?? checkForUpdate)({ version: PACKAGE_VERSION, stateDir: options.stateDir, packageRoot: findPackageRoot(), fresh: true })
  write(`${updateStatusText(status)}\n`)
  if (status.state !== 'available' || argv.includes('--check')) return status.state === 'unknown' ? 1 : 0
  if (!options.ask) {
    write(`Install it with: npm install -g @xingular/harness@${status.latest}\n`)
    return 0
  }
  const answer = (await options.ask(`Install @xingular/harness@${status.latest} with npm? [y/N] `)).trim().toLowerCase()
  if (answer !== 'y' && answer !== 'yes') {
    write('Nothing was installed.\n')
    return 0
  }
  const result = await (options.install ?? installUpdate)(status, { inherit: true })
  write(result.ok
    ? `Installed ${result.version}. Quit and reopen xagent to use it.\n`
    : `npm could not install the update. Try by hand: npm install -g @xingular/harness@${status.latest}\n`)
  return result.ok ? 0 : 1
}
