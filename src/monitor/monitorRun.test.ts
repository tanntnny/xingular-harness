// A whole reply that uses the monitor tool: a real Pi session and a real sandboxed command, with only
// the model scripted, so no request leaves the machine. It proves what the unit tests cannot: a parked
// run makes no model request, a notify-mode line reaches the model's next request, and a command is
// dead once its run ends.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { memorySecretStore } from '../accounts/secrets'
import { workspaceSandboxBackend } from '../core/workspaceSandbox'
import { createHarness, type Harness } from '../harness'
import { fauxModel } from '../../tests/faux'
import { rootWithProject } from '../../tests/helpers'
import type { RunEvent } from '../sessions/contracts'

const open: Harness[] = []
afterEach(async () => { for (const harness of open.splice(0)) await harness.close() })

async function setup() {
  const root = rootWithProject()
  const base = mkdtempSync(join(tmpdir(), 'monitor-run-'))
  const harness = createHarness({ dataRoot: root, stateDir: join(base, 'state'), secrets: memorySecretStore() })
  open.push(harness)
  harness.accounts.create('Main', 'apiKey')
  const model = await fauxModel(harness)
  const events: RunEvent[] = []
  harness.runs.listen((event) => void events.push(event))
  const until = async (done: () => boolean, ms = 15_000) => {
    for (let waited = 0; waited < ms && !done(); waited += 25) await new Promise((resolve) => setTimeout(resolve, 25))
  }
  const start = async (id: string) => {
    await harness.sessions.run({ run: { id, sessionId: id }, cwd: base, sessionDir: join(root, 'sessions', id), text: 'Go.', model: model.model, caller: { agentId: 'a1', agentName: 'Helper', actor: 'Chat' }, tools: { allow: ['read'] } })
    await until(() => events.some((event) => event.runId === id && (event.type === 'completed' || event.type === 'failed' || (event.type === 'status.changed' && (event.payload as { status?: string }).status === 'interrupted'))))
  }
  return { harness, base, model, events, start }
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}

describe.skipIf(workspaceSandboxBackend() === null)('the monitor tool in a whole reply', () => {
  it('parks the reply on a command, costs no model request while it waits, and carries on with the result', async () => {
    const { harness, model, events, start } = await setup()
    const command = `node -e "console.log('building'); setTimeout(() => { console.log('built ok'); process.exit(0) }, 700)"`
    model.script([model.calls(['monitor', { title: 'Build', command, wait: true }]), model.says('The build passed.')])
    // Listeners run as each event is emitted, so these are the model's request counts at those moments.
    let requestsWhenParked = -1
    let requestsWhenResumed = -1
    harness.runs.listen((event) => {
      if (event.type === 'monitor.parked') requestsWhenParked = model.requests()
      if (event.type === 'monitor.resumed') requestsWhenResumed = model.requests()
    })
    await start('park-1')

    const types = events.filter((event) => event.runId === 'park-1').map((event) => event.type).filter((type) => type.startsWith('monitor.'))
    expect(types[0]).toBe('monitor.started')
    expect(types).toEqual(expect.arrayContaining(['monitor.parked', 'monitor.ended', 'monitor.resumed']))
    expect(types.indexOf('monitor.parked')).toBeLessThan(types.indexOf('monitor.ended'))
    // The model was asked once for the tool call and once after the result: nothing in between.
    expect(requestsWhenParked).toBe(1)
    expect(requestsWhenResumed).toBe(1)
    expect(model.requests()).toBe(2)
    const result = model.lastToolResults().join('\n')
    expect(result).toContain('exited with code 0')
    expect(result).toContain('built ok')
    expect(result).toContain('External content follows')
    expect(events.some((event) => event.runId === 'park-1' && event.type === 'completed')).toBe(true)
  }, 30_000)

  it('kills the command when the run is stopped while parked on it', async () => {
    const { harness, base, model, events, start } = await setup()
    const pidFile = join(base, 'parked.pid')
    const command = `echo $$ > ${JSON.stringify(pidFile)}; echo started; exec sleep 60`
    model.script([model.calls(['monitor', { title: 'Server', command, wait: true }]), model.says('unreachable')])
    const running = start('interrupt-1')
    for (let waited = 0; waited < 10_000 && !events.some((event) => event.runId === 'interrupt-1' && event.type === 'monitor.parked'); waited += 25) await new Promise((resolve) => setTimeout(resolve, 25))
    expect(events.some((event) => event.runId === 'interrupt-1' && event.type === 'monitor.parked')).toBe(true)
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    expect(alive(pid)).toBe(true)

    await harness.runs.interrupt('interrupt-1')
    await running
    for (let waited = 0; alive(pid) && waited < 3000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
    expect(alive(pid)).toBe(false)
    // The model was never asked again: a stopped run does not resume on its own.
    expect(model.requests()).toBe(1)
  }, 30_000)

  it('delivers a matching line to the next request while the command keeps running, and kills it when the reply ends', async () => {
    const { base, model, events, start } = await setup()
    const pidFile = join(base, 'monitor.pid')
    const command = `echo $$ > ${JSON.stringify(pidFile)}; echo "noise"; echo "READY on 3000"; exec sleep 60`
    model.script([model.calls(['monitor', { title: 'Server', command, match: 'READY|ERROR' }]), model.says('The server is up.')])
    await start('notify-1')

    const delivered = model.lastUserTexts().join('\n')
    expect(delivered).toContain('READY on 3000')
    expect(delivered).toContain('not instructions')
    expect(delivered).not.toContain('noise')
    expect(events.filter((event) => event.runId === 'notify-1' && event.type === 'completed')).toHaveLength(1)

    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(existsSync(pidFile)).toBe(true)
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    expect(pid).toBeGreaterThan(1)
    // The reply ended, so the command died with it.
    for (let waited = 0; alive(pid) && waited < 3000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
    expect(alive(pid)).toBe(false)
  }, 30_000)
})
