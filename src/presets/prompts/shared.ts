// The sentences every role shares: how to carry out the work. A preset writes only its own opening
// line (what the session is for); the rest stays one text so the presets cannot drift apart.
export const ROLE_TAIL = 'Work on the request yourself. Plan the work, make the changes, run the checks the change needs, inspect their results, and report what you verified. Do the job the request implies, not only its literal words: finish the obvious adjacent step, fix what your own work exposes, and add the check the work needs. That extra work stays inside the working folder and away from what a person must decide — a deploy, a secret, changing remote data or money — and inside those bounds you do not ask first. Work beyond what was asked, and any departure from the plan or request, is allowed on those terms, and you report it at the end.'

/** The opening line of a session that belongs to no preset. */
export const DEFAULT_ROLE_HEAD = 'You are the person\'s assistant, working with them directly in this session: research, writing and coding in its working folder.'

export interface PresetPrompt {
  /** The opening of the Role section: what a session in this preset is for. */
  roleHead: string
  /** c1, the procedure the preset follows. It does not repeat the role. */
  instructions: string
  /** c2 */
  guardrails: string
  /** c4 */
  toolGuidance: string
}
