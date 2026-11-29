// How a plan turn ends, from the files it wrote: ready on the last `plan.md` it wrote or edited, or
// no plan. There is no plan block to parse and no repair turn (specs/planning, plan-03).
import { readFileSync } from 'node:fs'

import type { PlanningFile } from './contracts'
import { readEvents, updateRun } from './runStore'

export function lastPlanFile(root: string, runId: string): PlanningFile | null {
  const saved = readEvents(root, runId).filter(event => event.type === 'planning.file.saved')
  for (let i = saved.length - 1; i >= 0; i--) {
    const file = saved[i].payload as PlanningFile & { created?: boolean }
    if (file.kind === 'plan') return { path: file.path, relativePath: file.relativePath, kind: 'plan' }
  }
  return null
}

export function recordPlanOutcome(root: string, runId: string): void {
  const file = lastPlanFile(root, runId)
  updateRun(root, runId, (record) => {
    record.planOutcome = file ? 'plan_ready' : 'no_plan'
    if (file) record.planFile = file
    else delete record.planFile
  })
}

/** A Plan draft's title: its first `# ` heading, or null. */
export function planTitle(path: string): string | null {
  try {
    const text = readFileSync(path, 'utf8').slice(0, 4_000)
    return /^#\s+(.+)$/m.exec(text)?.[1]?.trim() || null
  } catch {
    return null
  }
}
