export interface LineChanges { additions: number; deletions: number }

/** Private metadata carried to the completion event, outside Pi's model content and history. */
export const writeLineChanges = Symbol('writeLineChanges')

/** Also runs in the atomic write child; keep this function self-contained. */
export function measureLineChanges(before: string, after: string): LineChanges | undefined {
  if (before === after || before.includes('\0') || after.includes('\0')) return
  const oldLines = before.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const newLines = after.match(/[^\n]*\n|[^\n]+$/g) ?? []
  let start = 0
  let endOld = oldLines.length
  let endNew = newLines.length
  while (start < endOld && start < endNew && oldLines[start] === newLines[start]) start++
  while (endOld > start && endNew > start && oldLines[endOld - 1] === newLines[endNew - 1]) { endOld--; endNew-- }
  const oldCount = endOld - start
  const newCount = endNew - start
  if (!oldCount || !newCount) return { additions: newCount, deletions: oldCount }
  if (oldCount * newCount > 4_000_000) return

  // The longest shared subsequence gives the exact insertion/deletion count with one row of memory.
  const lengths = new Uint32Array(newCount + 1)
  for (let i = start; i < endOld; i++) {
    let diagonal = 0
    for (let j = 1; j <= newCount; j++) {
      const above = lengths[j]!
      lengths[j] = oldLines[i] === newLines[start + j - 1] ? diagonal + 1 : Math.max(above, lengths[j - 1]!)
      diagonal = above
    }
  }
  const common = lengths[newCount]!
  return { additions: newCount - common, deletions: oldCount - common }
}

function patchLineChanges(patch: string): LineChanges | undefined {
  let additions = 0, deletions = 0, oldLeft = 0, newLeft = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) {
      const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
      if (!header || oldLeft || newLeft) return
      oldLeft = Number(header[1] ?? 1)
      newLeft = Number(header[2] ?? 1)
    } else if (oldLeft || newLeft) {
      if (line.startsWith('+')) { additions++; newLeft-- }
      else if (line.startsWith('-')) { deletions++; oldLeft-- }
      else if (line.startsWith(' ')) { oldLeft--; newLeft-- }
      else if (line !== '\\ No newline at end of file') return
      if (oldLeft < 0 || newLeft < 0) return
    }
  }
  if (!oldLeft && !newLeft && (additions || deletions)) return { additions, deletions }
}

export function toolLineChanges(name: string, isError: boolean, result: unknown): LineChanges | undefined {
  if (isError || !result || typeof result !== 'object') return
  const tool = result as { [writeLineChanges]?: LineChanges; details?: { patch?: unknown } }
  if (name === 'write') return tool[writeLineChanges]
  if (name !== 'edit') return
  const patch = tool.details?.patch
  return typeof patch === 'string' && patch.length <= 1024 * 1024 ? patchLineChanges(patch) : undefined
}
