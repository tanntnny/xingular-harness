// `xagent specs`: check a spec root, and commit a capability's approved spec.
import { checkSpecs, commitSpec, formatCheck } from './specs'

export const SPECS_USAGE = `Usage: xagent specs <command>

  check [folder]             Check the spec root: a spec.md, both boards valid, no conflict markers
  commit <capability>        After the person approves in the chat: commit only that capability's
                             spec paths with a Spec-Approved trailer, leaving all other work as it is
`

export async function runSpecsCli(argv: readonly string[], dependencies: { cwd?: string; write?: (text: string) => void; error?: (text: string) => void } = {}): Promise<number> {
  const cwd = dependencies.cwd ?? process.cwd()
  const write = dependencies.write ?? ((text: string) => void process.stdout.write(text))
  const error = dependencies.error ?? ((text: string) => void process.stderr.write(text))
  const [command, ...rest] = argv
  try {
    if (command === 'check') {
      const result = checkSpecs(rest[0] ?? cwd)
      ;(result.problems.length ? error : write)(formatCheck(result))
      return result.problems.length ? 1 : 0
    }
    if (command === 'commit') {
      const capability = rest[0]
      if (!capability) { error(SPECS_USAGE); return 2 }
      const result = await commitSpec(capability, cwd)
      write(`${result.empty ? 'Recorded the approval (the spec was already committed)' : 'Committed the approved spec'} on ${result.branch}: ${result.commit}\nSpec-Approved: ${capability}\n`)
      return 0
    }
    ;(command ? error : write)(SPECS_USAGE)
    return command ? 2 : 0
  } catch (failure) {
    error(`${failure instanceof Error ? failure.message : String(failure)}\n`)
    return 1
  }
}
