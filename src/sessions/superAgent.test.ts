import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { freezeRun } from '../capabilities/runSnapshot'
import { RunRegistry } from './registry'
import { saveRun } from './runStore'
import { Subagents } from './subagentService'
import { SPAWN_SUBAGENT, SUBAGENT_RELATION } from './subagents'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('Super Agent non-blocking background subagents (FW-0001)', () => {
  it('settles parent delivery and verification without blocking on running background subagents', async () => {
    const root = mkdtempSync(join(tmpdir(), 'harness-super-agent-'))
    tempDirs.push(root)
    const runs = new RunRegistry({ root: () => root })
    const parentRunId = 'parent-super-1'

    saveRun(root, {
      id: parentRunId,
      resumedFromRunId: null,
      parentRunId: null,
      relation: null,
      terminalReason: null,
      projectId: 'proj-1',
      mode: 'code',
      preset: 'code',
      effectiveMode: 'super',
      harness: 'pi',
      sessionType: 'structured',
      sessionId: 'sess-super-1',
      nativeSessionId: 'native-1',
      workingDirectory: root,
      workspaceRoot: root,
      worktreeId: null,
      goal: 'Coordinate background research',
      attachmentCount: 0,
      startedAt: new Date().toISOString(),
      endedAt: null,
      status: 'running',
      loadedSkills: [],
      exitCode: null,
      handoffId: null,
      accountId: 'acc-1',
      agentId: 'solo-assistant',
      trigger: 'user'
    })

    const capabilities = {
      version: 1 as const,
      tools: [SPAWN_SUBAGENT, 'read'],
      connectors: [],
      contributions: []
    }
    freezeRun(root, parentRunId, { agentId: 'solo-assistant', projectId: 'proj-1' }, capabilities)
    runs.start('sess-super-1', parentRunId)

    const subagents = new Subagents(
      { root, directory: {} as never, productName: 'Xingular Agent' },
      runs,
      async (childInput) => {
        saveRun(root, {
          id: childInput.run.id,
          resumedFromRunId: null,
          parentRunId,
          relation: SUBAGENT_RELATION,
          terminalReason: null,
          projectId: 'proj-1',
          mode: 'code',
          preset: 'code',
          effectiveMode: 'normal',
          harness: 'pi',
          sessionType: 'structured',
          sessionId: childInput.run.sessionId,
          nativeSessionId: 'native-child-1',
          workingDirectory: root,
          workspaceRoot: root,
          worktreeId: null,
          goal: childInput.text,
          attachmentCount: 0,
          startedAt: new Date().toISOString(),
          endedAt: null,
          status: 'running',
          loadedSkills: [],
          exitCode: null,
          handoffId: null,
          accountId: 'acc-1',
          agentId: 'solo-assistant',
          trigger: 'user'
        })
        runs.start(childInput.run.sessionId, childInput.run.id)
        return { runId: childInput.run.id, nativeSessionId: 'native-child-1' }
      }
    )

    subagents.register(
      {
        run: {
          id: parentRunId,
          sessionId: 'sess-super-1',
          projectId: 'proj-1',
          preset: 'code'
        },
        superMode: true,
        cwd: root,
        sessionDir: join(root, 'session'),
        text: 'Coordinate background research',
        caller: { sessionId: 'sess-super-1' },
        tools: { allow: [SPAWN_SUBAGENT, 'read'] }
      },
      'acc-1',
      capabilities
    )

    const spawned = await subagents.spawn({
      parentRunId,
      brief: 'Investigate module dependencies in the background',
      title: 'Background dependency audit',
      wait: false,
      background: true
    })
    expect(spawned.runId).toBeTruthy()

    // While the background child is still 'running', parent settle delivery and verify must return immediately!
    const settledDelivery = await subagents.delivery(parentRunId, { owners: [parentRunId], receipts: [] }, true)
    expect(settledDelivery).toBeNull()
    await expect(subagents.verify(parentRunId, { owners: [parentRunId], receipts: [] })).resolves.toBeUndefined()
  })
})
