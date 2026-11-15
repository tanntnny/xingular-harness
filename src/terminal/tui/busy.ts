// What a page or command waits for (INV-TUI-9). A page wraps each slow call in `run`; its overlay
// draws the label with a spinner while one is pending, so a wait never looks like a hang.

/** What each slow Harness call is doing, in words for the person. Anything not listed reads "Working…". */
const CALL_LABELS: Array<[RegExp, string]> = [
  [/^plugins\.install$/, 'Installing the package…'],
  [/^plugins\.update$/, 'Updating the package…'],
  [/^plugins\.remove$/, 'Removing the package…'],
  [/^plugins\.proposals\./, 'Applying the proposal…'],
  [/^plugins\./, 'Updating plugins…'],
  [/^hub\.install$/, 'Installing from the Marketplace…'],
  [/^hub\.uninstall$/, 'Uninstalling…'],
  [/^hub\.list$/, 'Reading the catalog…'],
  [/^hub\.marketplaces\.add$/, 'Adding the marketplace…'],
  [/^hub\.marketplaces\.refresh$/, 'Refreshing the marketplace…'],
  [/^hub\.marketplaces\./, 'Updating marketplaces…'],
  [/^connections\.test$/, 'Testing the connection…'],
  [/^connections\.signIn$/, 'Waiting for sign-in in your browser…'],
  [/^connections\./, 'Updating the connection…'],
  [/^accounts\.loginStart$/, 'Starting sign-in…'],
  [/^accounts\.refresh$/, 'Checking accounts…'],
  [/^accounts\.setApiKey$/, 'Saving the key…'],
  [/^accounts\./, 'Updating accounts…'],
  [/^terminal\.worktrees\.create$/, 'Creating the worktree…'],
  [/^terminal\.worktrees\.switch$/, 'Switching worktree…'],
  [/^terminal\.worktrees\.prune$/, 'Pruning worktrees…'],
  [/^terminal\.worktrees\.handoff$/, 'Handing the work off…'],
  [/^terminal\.worktrees\.remove$/, 'Removing the worktree…'],
  [/^terminal\.worktrees\.restore$/, 'Restoring the worktree…'],
  [/^terminal\.worktrees\./, 'Working on worktrees…'],
  [/^terminal\.variant\.switch$/, 'Switching variant…'],
  [/^terminal\.variant\.revert$/, 'Reverting variant components…'],
  [/^terminal\.variant\./, 'Updating the variant…'],
  [/^terminal\.refine\./, 'Working on the refinement…'],
  [/^terminal\.annotations\.(attach|open|launch|bridgeInject)$/, 'Connecting to the page…'],
  [/^terminal\.annotations\.send$/, 'Sending annotations to the agent…'],
  [/^terminal\.annotations\.review/, 'Updating the annotation review…'],
  [/^terminal\.agents\./, 'Updating agents…'],
  [/^terminal\.remoteControl\./, 'Updating remote control…'],
  [/^terminal\.update\./, 'Checking for updates…']
]

export function describeCall(method: string): string {
  return CALL_LABELS.find(([pattern]) => pattern.test(method))?.[1] ?? 'Working…'
}

export class Waiting {
  private readonly pending: string[] = []

  constructor(private readonly changed: () => void = () => {}) {}

  /** The label of the latest pending wait, or undefined when nothing waits. */
  get label(): string | undefined { return this.pending.at(-1) }

  async run<T>(label: string, work: () => Promise<T>): Promise<T> {
    this.pending.push(label)
    this.changed()
    try {
      return await work()
    } finally {
      this.pending.splice(this.pending.lastIndexOf(label), 1)
      this.changed()
    }
  }

  /** `call` with every request shown as a wait while it is pending. */
  wrap<F extends (method: string, ...rest: never[]) => Promise<unknown>>(call: F): F {
    return ((method: string, ...rest: never[]) => this.run(describeCall(method), () => call(method, ...rest))) as unknown as F
  }
}
