// Next steps: the agent offers one to four ways forward under its reply. A reply step is text the
// person may send as their own message, exactly as if they typed it; an open step shows a file or
// Changes. The tool never waits: the person chooses, or types, after the reply ends.
import { existsSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

import { MAX_NEXT_STEPS, MAX_NEXT_STEP_LABEL, MAX_NEXT_STEP_MESSAGE, nextStepSchema, type NextStep } from '../sessions/contracts'
import type { ToolSpec } from './types'

export const NEXT_STEPS = 'next_steps'
export const NEXT_STEPS_RESULT = 'Shown to the person. End your reply; they will choose or type.'

export const NEXT_STEPS_GUIDANCE =
  'Offer Next steps only at a decision point: a plan is ready, a spec is ready for review or approval, tickets are written, or there are two or three clear follow-ups. ' +
  'Never on every reply, never instead of ask_user when you are blocked on an answer, and never for an action you could take yourself. ' +
  'A reply step is a message the person sends as their own; give it a mode only when the next turn must be planned (plan) or must leave Plan mode (normal).'

/** A refusal naming the field, or the validated steps. */
export function validateNextSteps(input: Record<string, unknown>, cwd: string): { steps: NextStep[] } | { error: string } {
  const raw = input.steps
  if (!Array.isArray(raw)) return { error: 'steps is required: a list of 1 to 4 steps.' }
  if (raw.length < 1 || raw.length > MAX_NEXT_STEPS) return { error: `steps must hold 1 to ${MAX_NEXT_STEPS} steps; it has ${raw.length}.` }
  const steps: NextStep[] = []
  for (const [index, entry] of raw.entries()) {
    const at = `steps[${index}]`
    const value = entry as Record<string, unknown> | null
    if (!value || typeof value !== 'object') return { error: `${at} must be an object.` }
    if (typeof value.label === 'string' && value.label.length > MAX_NEXT_STEP_LABEL) return { error: `${at}.label is over ${MAX_NEXT_STEP_LABEL} characters.` }
    if (value.kind === 'reply' && typeof value.message === 'string' && value.message.length > MAX_NEXT_STEP_MESSAGE) return { error: `${at}.message is over ${MAX_NEXT_STEP_MESSAGE} characters.` }
    if (value.kind === 'open' && value.target && typeof value.target === 'object' && 'changes' in value.target) {
      const scope = (value.target as { changes?: { scope?: unknown } }).changes?.scope
      if (scope !== undefined && scope !== 'uncommitted' && scope !== 'branch' && !(scope && typeof scope === 'object' && typeof (scope as { turn?: unknown }).turn === 'string')) {
        return { error: `${at}.target.changes.scope is unknown: use uncommitted, branch or {turn: runId}.` }
      }
    }
    const parsed = nextStepSchema.safeParse(value)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return { error: `${at}${issue?.path.length ? `.${issue.path.join('.')}` : ''} is invalid${issue?.message ? `: ${issue.message}` : ''}.` }
    }
    const step = parsed.data
    if (step.kind === 'open' && 'file' in step.target) {
      const file = step.target.file
      const target = resolve(cwd, file)
      let inside = false
      try {
        const real = realpathSync(target)
        const base = realpathSync(cwd)
        const rel = relative(base, real)
        inside = !rel.startsWith('..') && !isAbsolute(rel) && statSync(real).isFile()
      } catch { inside = false }
      if (isAbsolute(file) || !existsSync(target) || !inside) return { error: `${at}.target.file must name an existing file under the working folder.` }
    }
    if (step.kind === 'open' && 'changes' in step.target) {
      const paths = step.target.changes.paths ?? []
      if (paths.some(path => isAbsolute(path) || path.split('/').includes('..'))) return { error: `${at}.target.changes.paths must be paths from the top of the repository.` }
    }
    steps.push(step)
  }
  return { steps }
}

export function nextStepsTool(input: { runId: string; cwd: string; emit: (type: 'next_steps.offered', payload: { runId: string; steps: NextStep[] }) => void | Promise<unknown> }): ToolSpec {
  return {
    name: NEXT_STEPS,
    label: 'Offer next steps',
    description:
      'Show the person one to four Next steps under your reply. A reply step is a message they can send with one press, as if they typed it; an open step shows a file or the Changes view. ' +
      `${NEXT_STEPS_GUIDANCE} The call returns at once; end your reply after it. Only the last call in a reply counts.`,
    parameters: (Type) => Type.Object({
      steps: Type.Array(Type.Union([
        Type.Object({
          kind: Type.Literal('reply'),
          label: Type.String({ description: 'The chip text, at most 40 characters' }),
          message: Type.String({ description: 'The message sent as the person, at most 2,000 characters' }),
          mode: Type.Optional(Type.Union([Type.Literal('plan'), Type.Literal('normal')], { description: 'Switch the composer to this mode before sending' })),
          send: Type.Optional(Type.Boolean({ description: 'false puts the text in the composer for the person to finish' }))
        }),
        Type.Object({
          kind: Type.Literal('open'),
          label: Type.String({ description: 'The chip text, at most 40 characters' }),
          target: Type.Union([
            Type.Object({ file: Type.String({ description: 'A file under the working folder' }) }),
            Type.Object({ changes: Type.Object({
              scope: Type.Optional(Type.Unsafe({ description: 'uncommitted (default), branch, or {turn: runId}' })),
              paths: Type.Optional(Type.Array(Type.String(), { description: 'Path prefixes from the top of the repository, such as specs/' }))
            }) })
          ])
        })
      ]), { minItems: 1, maxItems: MAX_NEXT_STEPS })
    }),
    readOnly: true,
    planModeSafe: () => true,
    execute: async (args) => {
      const result = validateNextSteps(args, input.cwd)
      if ('error' in result) return result.error
      await input.emit('next_steps.offered', { runId: input.runId, steps: result.steps })
      return NEXT_STEPS_RESULT
    }
  }
}
