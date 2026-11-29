// The end of a person's turn: a second snapshot of the working tree, and the change summary that
// the start and end snapshots give. Both runners call it before the run settles, so a host reading
// the settled record sees the summary.
import { updateRun, findRun } from '../sessions/runStore'
import { SNAPSHOT_TIMEOUT_MS, snapshotWorkingTree } from '../worktrees/snapshot'
import { changesStatus } from './service'

export async function recordTurnEnd(root: string, runId: string): Promise<void> {
  try {
    const record = findRun(root, runId)
    const start = record?.workspaceSnapshot
    if (!start) return
    const end = await snapshotWorkingTree(start.repo, { timeoutMs: SNAPSHOT_TIMEOUT_MS })
    if (!end) return
    updateRun(root, runId, (entry) => { entry.workspaceSnapshotEnd = end })
    const status = await changesStatus({ root }, start.repo, { turn: runId })
    if ('unavailable' in status || !status.files.length) return
    const summary = {
      files: status.files.length,
      additions: status.files.reduce((sum, file) => sum + file.additions, 0),
      deletions: status.files.reduce((sum, file) => sum + file.deletions, 0)
    }
    updateRun(root, runId, (entry) => { entry.changeSummary = summary })
  } catch {
    // A summary is a convenience: a turn never fails because its changes could not be read.
  }
}
