// What the last reply left above an empty composer: its Plan draft as a file (Enter opens it), the
// files it changed (`/changes`), and its Next steps as a numbered strip. Alt+number sends a reply
// step as the person's message, Alt+Shift+number puts its text in the composer, and an open step
// opens Changes or prints the file. Any send clears the footer (specs/planning plan-07, next-05).
import type { NextStep } from '../../sessions/contracts'

export interface TurnFooterPlan { title: string; path: string; absolutePath: string }
export interface TurnFooterView {
  plan?: TurnFooterPlan
  changes?: { files: number; additions: number; deletions: number }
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
  | { kind: 'dismiss' }

// Alt+Shift+digit arrives as the shifted symbol on most layouts.
const SHIFTED: Record<string, number> = { '!': 1, '@': 2, '#': 3, '$': 4 }

/** The strip's text: `1 Start implementing · 2 Revise the plan together`. */
export function stepsLine(steps: readonly NextStep[]): string {
  return steps.map((step, index) => `${index + 1} ${step.label}`).join(' · ')
}

export function changesLine(changes: NonNullable<TurnFooterView['changes']>): string {
  return `${changes.files} file${changes.files === 1 ? '' : 's'} changed (+${changes.additions} −${changes.deletions}) · /changes`
}

export class TurnFooter {
  private current: TurnFooterView | null = null

  show(view: TurnFooterView): void {
    this.current = view.plan || view.changes || view.steps.length ? view : null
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
    if (key.name === 'escape') return { kind: 'dismiss' }
    const alt = key.meta || key.option
    if (!alt || key.ctrl) return null
    const raw = key.name ?? key.sequence?.replace(/^\x1b/u, '') ?? ''
    const shifted = SHIFTED[raw] ?? (key.shift && /^[1-4]$/u.test(raw) ? Number(raw) : undefined)
    const number = shifted ?? (/^[1-4]$/u.test(raw) ? Number(raw) : undefined)
    if (number === undefined) return null
    const step = view.steps[number - 1]
    if (!step) return null
    if (step.kind === 'open') return { kind: 'open', step }
    if (shifted !== undefined || step.send === false) return { kind: 'fill', step }
    return { kind: 'send', step }
  }
}
