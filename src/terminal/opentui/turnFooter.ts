// What the last reply left above an empty composer: its Plan draft as a file (Enter opens it), the
// files it changed (`/changes`), and its Next steps as a numbered strip. Alt+number sends a reply
// step as the person's message, Alt+Shift+number puts its text in the composer, and an open step
// opens Changes or prints the file. Any send clears the footer (specs/planning plan-07, next-05).
import { MAX_NEXT_STEPS, type NextStep, type NextStepsOffer } from '../../sessions/contracts'

export interface TurnFooterPlan { title: string; path: string; absolutePath: string }
export interface TurnFooterView {
  plan?: TurnFooterPlan
  changes?: { files: number; additions: number; deletions: number }
  offer?: NextStepsOffer & { runId: string }
  steps: NextStep[]
}

export interface TurnFooterKey {
  name?: string
  sequence?: string
  shift?: boolean
  meta?: boolean
  option?: boolean
  ctrl?: boolean
}

export type TurnFooterAction =
  | { kind: 'open-plan'; plan: TurnFooterPlan }
  | { kind: 'send'; step: Extract<NextStep, { kind: 'reply' }> }
  | { kind: 'fill'; step: Extract<NextStep, { kind: 'reply' }> }
  | { kind: 'open'; step: Extract<NextStep, { kind: 'open' }> }
  | { kind: 'hide' }
  | { kind: 'decline' }

// Alt+Shift+digit arrives as the shifted symbol on most layouts.
const SHIFTED: Record<string, number> = { '!': 1, '@': 2 }

export function footerText(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ')
}

/** The strip's text includes an explicit primary marker only when supplied. */
export function stepsLine(steps: readonly NextStep[]): string {
  return steps.map((step, index) => `${index + 1} ${footerText(step.label)}${step.primary ? ' (primary)' : ''}`).join(' · ')
}

export function changesLine(changes: NonNullable<TurnFooterView['changes']>): string {
  return `${changes.files} file${changes.files === 1 ? '' : 's'} changed (+${changes.additions} −${changes.deletions}) · /changes`
}

export class TurnFooter {
  private current: TurnFooterView | null = null

  show(view: TurnFooterView): void {
    const steps = view.offer?.dismissed ? [] : view.steps.slice(0, MAX_NEXT_STEPS)
    this.current = view.plan || view.changes || steps.length || view.offer?.dismissed ? { ...view, steps } : null
  }

  clear(): void {
    this.current = null
  }

  get view(): TurnFooterView | null {
    return this.current
  }

  /** The action a key takes, or null when the key belongs to the composer. */
  handle(key: TurnFooterKey, draftEmpty: boolean): TurnFooterAction | null {
    const view = this.current
    if (!view || !draftEmpty) return null
    if ((key.name === 'return' || key.name === 'enter') && view.plan && !key.meta && !key.option) return { kind: 'open-plan', plan: view.plan }
    if (key.name === 'escape') return { kind: 'hide' }
    const alt = key.meta || key.option
    if (!alt || key.ctrl) return null
    const raw = key.name ?? key.sequence?.replace(/^\x1b/u, '') ?? ''
    const shifted = SHIFTED[raw] ?? (key.shift && /^[12]$/u.test(raw) ? Number(raw) : undefined)
    const number = shifted ?? (/^[12]$/u.test(raw) ? Number(raw) : undefined)
    if (number === undefined) return null
    const step = view.steps[number - 1]
    if (!step) return null
    if (step.kind === 'open') return shifted === undefined ? { kind: 'open', step } : null
    if (step.kind === 'dismiss') return shifted === undefined && view.offer ? { kind: 'decline' } : null
    if (shifted !== undefined || step.send === false) return { kind: 'fill', step }
    return { kind: 'send', step }
  }
}
