// `xagent profile`: show or explicitly adopt the interactive profile that the terminal and a host share.
import { homedir } from 'node:os'

import { join } from 'node:path'

import { adoptInteractiveProfile, interactiveProfilePath, PROFILE_DIRECTORY, readInteractiveProfile } from '../core/interactiveProfile'
import { resolveStandaloneOptions } from './standalone'
import { findLegacyProfile, migrateProfile, RETIRED_PROFILE_DIRECTORY } from './profileMigration'

export const PROFILE_USAGE = `Usage: xagent profile <command> [--data <dir>] [--state <dir>]

  show     Print the profile this launch resolves, and whether it is written to disk
  migrate  Move a profile still in ~/.xingular-harness to ~/.xagent. It asks first; --yes skips
           the question. It only renames the folder and refuses while another Harness uses it.
  adopt    Write the resolved profile to ~/.xagent/profile.json so a host (the App)
           uses the same data and state folders. It never replaces an existing profile,
           creates the folders, merges data or copies credentials.
`

interface Dependencies {
  home?: string
  cwd?: string
  write?: (text: string) => void
  /** Asks a question on the terminal; absent when there is no TTY. */
  ask?: (question: string) => Promise<string>
  rename?: (from: string, to: string) => void
}

export async function runProfileCli(argv: string[], dependencies: Dependencies = {}): Promise<number> {
  const write = dependencies.write ?? ((text: string) => void process.stdout.write(text))
  const home = dependencies.home ?? homedir()
  const [command, ...rest] = argv
  if (command === 'migrate') {
    const found = findLegacyProfile(home)
    if (!found) {
      write(`Nothing to move: ${join(home, RETIRED_PROFILE_DIRECTORY)} is absent or empty, or ${join(home, PROFILE_DIRECTORY)} already exists.\n`)
      return 0
    }
    const yes = rest.includes('--yes')
    if (!yes && !dependencies.ask) {
      write('This needs a terminal to ask, or --yes to approve.\n')
      return 2
    }
    const answer = yes ? 'y' : (await dependencies.ask!(`Move ${found.from} to ${found.to}? Close other xagent windows and any application that uses this profile first. [y/N] `)).trim().toLowerCase()
    if (answer !== 'y' && answer !== 'yes') {
      write('Not moved.\n')
      return 1
    }
    try {
      await migrateProfile(found, { home, ...(dependencies.rename ? { rename: dependencies.rename } : {}) })
    } catch (error) {
      write(`${(error as Error).message}\n`)
      return 1
    }
    write(`Moved ${found.from} to ${found.to}.\n`)
    return 0
  }
  if (command !== 'show' && command !== 'adopt') {
    write(PROFILE_USAGE)
    return command ? 2 : 0
  }
  const { profile } = resolveStandaloneOptions(rest, home, dependencies.cwd ?? process.cwd(), {})
  const existing = readInteractiveProfile({ home })
  if (command === 'show') {
    write(`${JSON.stringify(profile, null, 2)}\n`)
    write(existing ? `Written: ${interactiveProfilePath(home)}\n` : 'Not written: this is the legacy default. Run `xagent profile adopt` to share it.\n')
    return 0
  }
  if (existing) {
    const same = JSON.stringify(existing) === JSON.stringify(profile)
    write(same ? 'The profile is already adopted.\n' : `A profile already exists at ${interactiveProfilePath(home)}; it is never replaced. Remove it by hand to adopt another.\n`)
    return same ? 0 : 1
  }
  adoptInteractiveProfile(profile, { home })
  write(`Adopted ${interactiveProfilePath(home)}\n  data   ${profile.dataRoot}\n  state  ${profile.stateDir}\n`)
  return 0
}
