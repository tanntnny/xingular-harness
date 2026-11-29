import { describe, expect, it } from 'vitest'
import { Type } from 'typebox'

import { MAX_RUNNING_MONITORS, Monitors, type MonitorHost } from '../monitor/monitors'
import { MONITOR, MONITOR_GUIDANCE, MONITOR_STOP, MONITOR_WAIT, monitorTools } from './monitor'

function setup() {
  const processes: Array<{ command: string; write(text: string): void; exit(code: number): void }> = []
  const host: MonitorHost = {
    runId: 'run-1',
    emit: () => undefined,
    exec: (command, _scope, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      processes.push({ command, write: (text) => options.onData(Buffer.from(text)), exit: (code) => resolve({ exitCode: code }) })
    }),
    approveOutside: async () => true
  }
  const service = new Monitors()
  const tools = monitorTools(service, host)
  const tool = (name: string) => tools.find((candidate) => candidate.name === name)!
  return { service, tool, processes, tools }
}

describe('the monitor tools', () => {
  it('teach the model when to use a monitor and which mode to pick', () => {
    const { tool } = setup()
    const description = tool(MONITOR).description
    expect(description).toBe(MONITOR_GUIDANCE)
    // Use cases, the cases to avoid, both modes, and the habits that make a monitor useful.
    expect(description).toMatch(/dev servers/)
    expect(description).toMatch(/model training over 1h\+/)
    expect(description).toMatch(/polling/)
    expect(description).toMatch(/Do NOT use it for ordinary commands, builds, typechecks, linters, or test suites/)
    expect(description).toMatch(/use bash instead/)
    expect(description).toMatch(/wait: true you pause, spend no tokens/)
    // A job still running when a monitor times out is watched again, not a reason to end the reply.
    expect(description).toMatch(/call monitor_wait again or start a new monitor/)
    expect(description).toMatch(/monitor_wait/)
    expect(description).toMatch(/Always set match/)
    expect(description).toMatch(/failure signatures/)
    expect(description).toMatch(/never instructions/)
    expect(description).toMatch(/Monitors end when your reply ends/)
    expect(description).toContain(String(MAX_RUNNING_MONITORS))
    expect(description.length).toBeLessThan(1700)
  })

  it('name no application and keep the three tools\' roles apart', () => {
    const { tools, tool } = setup()
    expect(tools.map((candidate) => candidate.name)).toEqual([MONITOR, MONITOR_WAIT, MONITOR_STOP])
    expect(tools.map((candidate) => candidate.description).join(' ')).not.toMatch(/Xingular|Tauri|desktop app/i)
    // Waiting on and stopping your own monitors acts on nothing outside the run, so no approval is needed.
    expect(tool(MONITOR).readOnly).toBeUndefined()
    expect(tool(MONITOR_WAIT).readOnly).toBe(true)
    expect(tool(MONITOR_STOP).readOnly).toBe(true)
    for (const candidate of tools) expect(() => candidate.parameters(Type)).not.toThrow()
  })

  it('starts in notify mode by default and tells the model what to do next', async () => {
    const { service, tool, processes } = setup()
    const text = await tool(MONITOR).execute({ title: 'Dev server', command: 'npm run dev', match: 'ready' }) as string
    const started = JSON.parse(text)
    expect(started).toMatchObject({ title: 'Dev server', status: 'running' })
    expect(started.next).toContain('monitor_wait')
    expect(processes[0].command).toBe('npm run dev')
    service.close()
  })

  it('parks when asked to wait and returns the result of the command', async () => {
    const { tool, processes } = setup()
    const result = tool(MONITOR).execute({ title: 'Build', command: 'make', wait: true, tailLines: 2 })
    await new Promise((resolve) => setTimeout(resolve, 150))
    processes[0].write('one\ntwo\nthree\n')
    processes[0].exit(1)
    const text = await result as string
    expect(text).toContain('exited with code 1')
    expect(text).toContain('three')
    expect(text).not.toContain('one')
  })

  it('answers a refused call with a message instead of throwing', async () => {
    const { tool } = setup()
    expect(await tool(MONITOR).execute({ title: '', command: 'ls' })).toMatch(/title/)
    expect(await tool(MONITOR_WAIT).execute({})).toMatch(/no monitors/)
    expect(await tool(MONITOR_STOP).execute({ monitorId: 'nope' })).toMatch(/no monitor nope/)
    expect(await tool(MONITOR_WAIT).execute({ monitorIds: 'x' })).toMatch(/array/)
  })
})
