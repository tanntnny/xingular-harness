import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

import { MAX_NEXT_STEPS, MAX_NEXT_STEP_LABEL, MAX_NEXT_STEP_MESSAGE, nextStepSchema, nextStepsContextSchema, type NextStep, type NextStepsOffered } from '../sessions/contracts'
import type { ToolSpec } from './types'

export const NEXT_STEPS = 'next_steps'
export const NEXT_STEPS_RESULT = 'Shown to the person. End your reply; they will choose or type.'

export const NEXT_STEPS_GUIDANCE =
  'Offer Next steps only at a decision point: a plan is ready, a spec is ready for review or approval, tickets are written, or there are one or two clear follow-ups. ' +
  'Never on every reply, never instead of ask_user when you are blocked on an answer, and never for an action you could take yourself. Use task-specific labels; people can give feedback through the composer. ' +
  'A reply step is a message the person sends as their own; give it a mode only when the next turn must be planned (plan) or must leave Plan mode (normal).'

/** A refusal naming the field, or the validated steps. */
export function validateNextSteps(input: Record<string, unknown>, cwd: string): Omit<NextStepsOffered, 'runId' | 'offerId'> | { error: string } {
  const context = nextStepsContextSchema.safeParse(input)
  if (!context.success) return { error: `${context.error.issues[0]?.path.join('.')} must be text.` }
  const raw = input.steps
  if (!Array.isArray(raw)) return { error: `steps is required: a list of 1 to ${MAX_NEXT_STEPS} steps.` }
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
      if (!nextStepFile(cwd, file)) return { error: `${at}.target.file must name an existing file under the working folder.` }
    }
    if (step.kind === 'open' && 'changes' in step.target) {
      const paths = step.target.changes.paths ?? []
      if (paths.some(path => isAbsolute(path) || path.split('/').includes('..'))) return { error: `${at}.target.changes.paths must be paths from the top of the repository.` }
    }
    steps.push(step)
  }
  if (steps.filter(step => step.primary).length > 1) return { error: 'At most one step may be marked primary.' }
  return { steps, ...context.data }
}

export function nextStepsTool(input: { runId: string; cwd: string; emit: (type: 'next_steps.offered', payload: NextStepsOffered & { offerId: string }) => void | Promise<unknown> }): ToolSpec {
  return {
    name: NEXT_STEPS,
    label: 'Offer next steps',
    description:
      'Offer one or two contextual actions. A reply sends an ordinary message, open shows a file or Changes, and dismiss closes the offer without sending anything. ' +
      `${NEXT_STEPS_GUIDANCE} The call returns at once; end your reply after it. Only the last call in a reply counts.`,
    parameters: (Type) => Type.Object({
      title: Type.Optional(Type.String({ description: 'A short heading for this decision (defaults to Next steps)' })),
      description: Type.Optional(Type.String({ description: 'Optional context about what the person is deciding' })),
      steps: Type.Array(Type.Union([
        Type.Object({
          kind: Type.Literal('reply'),
          label: Type.String({ maxLength: MAX_NEXT_STEP_LABEL, description: 'The action label' }),
          primary: Type.Optional(Type.Boolean({ description: 'Mark one recommended action if useful' })),
          message: Type.String({ maxLength: MAX_NEXT_STEP_MESSAGE, description: 'The message sent as the person' }),
          mode: Type.Optional(Type.Union([Type.Literal('plan'), Type.Literal('normal')], { description: 'Switch the composer to this mode before sending' })),
          send: Type.Optional(Type.Boolean({ description: 'false puts the text in the composer for the person to finish' }))
        }),
        Type.Object({
          kind: Type.Literal('open'),
          label: Type.String({ maxLength: MAX_NEXT_STEP_LABEL, description: 'The action label' }),
          primary: Type.Optional(Type.Boolean({ description: 'Mark one recommended action if useful' })),
          target: Type.Union([
            Type.Object({ file: Type.String({ description: 'A file under the working folder' }) }),
            Type.Object({ changes: Type.Object({
              scope: Type.Optional(Type.Unsafe({ description: 'uncommitted (default), branch, or {turn: runId}' })),
              paths: Type.Optional(Type.Array(Type.String(), { description: 'Path prefixes from the top of the repository, such as specs/' }))
            }) })
          ])
        }),
        Type.Object({
          kind: Type.Literal('dismiss'),
          label: Type.String({ maxLength: MAX_NEXT_STEP_LABEL, description: 'The action label' }),
          primary: Type.Optional(Type.Boolean({ description: 'Mark one recommended action if useful' }))
        })
      ]), { minItems: 1, maxItems: MAX_NEXT_STEPS })
    }),
    readOnly: true,
    planModeSafe: () => true,
    execute: async (args) => {
      const result = validateNextSteps(args, input.cwd)
      if ('error' in result) return result.error
      await input.emit('next_steps.offered', { runId: input.runId, offerId: randomUUID(), ...result })
      return NEXT_STEPS_RESULT
    }
  }
}

/** Resolve an offered file again when opened: a symlink can change between offer and activation. */
export function nextStepFile(cwd: string, file: string): string | null {
  if (isAbsolute(file)) return null
  try {
    const real = realpathSync(resolve(cwd, file))
    const rel = relative(realpathSync(cwd), real)
    return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) && statSync(real).isFile() ? real : null
  } catch {
    return null
  }
}
