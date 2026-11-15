import { describe, expect, it } from 'vitest'

import { UNTRUSTED_NOTICE } from '../world/untrusted'
import { MAX_RUNNING_MONITORS, Monitors, type MonitorHost } from './monitors'

interface FakeProcess {
  command: string
  scope: string
  write(text: string): void
  exit(code: number): void
}

function fakeHost(options: { approve?: boolean } = {}) {
  const events: Array<{ type: string; payload: any }> = []
  const processes: FakeProcess[] = []
  const host: MonitorHost = {
    runId: 'run-1',
    emit: (type, payload) => events.push({ type, payload }),
    exec: (command, scope, execOptions) => new Promise((resolve, reject) => {
      execOptions.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      processes.push({ command, scope, write: (text) => execOptions.onData(Buffer.from(text)), exit: (code) => resolve({ exitCode: code }) })
    }),
    approveOutside: async () => options.approve ?? true
  }
  return { host, events, processes }
}

const types = (events: Array<{ type: string }>) => events.map((event) => event.type)

describe('Monitors', () => {
  it('starts a command, records the start, and answers with a running snapshot', async () => {
    const { host, events, processes } = fakeHost()
    const monitors = new Monitors()
    const started = await monitors.start(host, { title: ' Dev   server ', command: 'npm run dev' })
    expect(started).toMatchObject({ status: 'running', title: 'Dev server', timeoutSeconds: 900 })
    expect(processes[0]).toMatchObject({ command: 'npm run dev', scope: 'workspace' })
    expect(events[0]).toMatchObject({ type: 'monitor.started', payload: { monitorId: started.monitorId, title: 'Dev server' } })
    monitors.close()
  })

  it('reports a command that fails to start at once instead of "running"', async () => {
    const monitors = new Monitors()
    const { events } = fakeHost()
    const host: MonitorHost = { ...fakeHost().host, emit: (type, payload) => events.push({ type, payload }), exec: () => Promise.reject(new Error('Bash sandbox unavailable')) }
    const started = await monitors.start(host, { title: 'x', command: 'true' })
    expect(started).toMatchObject({ status: 'ended', reason: 'error', message: 'Bash sandbox unavailable' })
    expect(types(events)).toEqual(['monitor.started', 'monitor.ended'])
  })

  it('rejects bad input with a message the model can act on', async () => {
    const { host } = fakeHost()
    const monitors = new Monitors()
    await expect(monitors.start(host, { title: '', command: 'ls' })).rejects.toThrow(/title/)
    await expect(monitors.start(host, { title: 't', command: '  ' })).rejects.toThrow(/command/)
    await expect(monitors.start(host, { title: 't', command: 'ls', match: '(' })).rejects.toThrow(/regular expression/)
    await expect(monitors.start(host, { title: 't', command: 'ls', timeoutSeconds: 0 })).rejects.toThrow(/timeoutSeconds/)
  })

  it('caps how many monitors a run keeps', async () => {
    const { host } = fakeHost()
    const monitors = new Monitors()
    for (let index = 0; index < MAX_RUNNING_MONITORS; index += 1) await monitors.start(host, { title: `m${index}`, command: 'sleep 1' })
    await expect(monitors.start(host, { title: 'one more', command: 'sleep 1' })).rejects.toThrow(/already has/)
    monitors.close()
  })

  it('asks before a command outside the workspace and does not start it when refused', async () => {
    const { host, processes } = fakeHost({ approve: false })
    const monitors = new Monitors()
    await expect(monitors.start(host, { title: 't', command: 'rm -rf ~/x', scope: 'outside' })).rejects.toThrow(/not started/)
    expect(processes).toHaveLength(0)
  })

  it('delivers only matching lines, once, as untrusted data', async () => {
    const { host, processes } = fakeHost()
    const monitors = new Monitors()
    await monitors.start(host, { title: 'logs', command: 'tail -f log', match: 'ERROR|ready' })
    processes[0].write('compiling\nERROR: boom\n\u001b[32mready\u001b[0m\nnoise')
    const first = monitors.take('run-1', false)
    expect(first).toContain(UNTRUSTED_NOTICE)
    expect(first).toContain('ERROR: boom')
    expect(first).toContain('ready')
    expect(first).not.toContain('compiling')
    expect(first).not.toContain('\u001b')
    expect(monitors.take('run-1', false)).toBeNull()
    monitors.close()
  })

  it('says when a monitor ended before the model looked', async () => {
    const { host, processes } = fakeHost()
    const monitors = new Monitors()
    await monitors.start(host, { title: 'build', command: 'make' })
    processes[0].write('done\n')
    processes[0].exit(2)
    await new Promise((resolve) => setImmediate(resolve))
    const text = monitors.take('run-1', false)
    expect(text).toContain('exited with code 2')
    expect(text).toContain('done')
    expect(monitors.take('run-1', false)).toBeNull()
  })

  it('lets a reply continue only a few times at its end', async () => {
    const { host, processes } = fakeHost()
    const monitors = new Monitors()
    await monitors.start(host, { title: 'chatty', command: 'yes' })
    let delivered = 0
    for (let index = 0; index < 6; index += 1) {
      processes[0].write(`line ${index}\n`)
      if (monitors.take('run-1', true)) delivered += 1
    }
    expect(delivered).toBe(3)
    monitors.close()
  })

  it('stops a monitor that prints more than a model can read', async () => {
    const { host, events, processes } = fakeHost()
    const monitors = new Monitors()
    await monitors.start(host, { title: 'firehose', command: 'yes' })
    for (let round = 0; round < 6; round += 1) {
      processes[0].write(Array.from({ length: 400 }, (_, index) => `row ${round}-${index}`).join('\n') + '\n')
      monitors.take('run-1', false)
    }
    await new Promise((resolve) => setImmediate(resolve))
    expect(events.find((event) => event.type === 'monitor.ended')?.payload).toMatchObject({ reason: 'too_noisy' })
  })

  describe('wait', () => {
    it('parks until the command exits and returns its code and tail, without a second message', async () => {
      const { host, events, processes } = fakeHost()
      const monitors = new Monitors()
      const started = await monitors.start(host, { title: 'build', command: 'make' })
      const waiting = monitors.wait('run-1', { ids: [started.monitorId], resumeOn: 'exit', timeoutSeconds: 30, tailLines: 5 })
      await new Promise((resolve) => setImmediate(resolve))
      expect(monitors.parkedDeadlines('run-1')).toHaveLength(1)
      processes[0].write('step 1\nstep 2\n')
      processes[0].exit(0)
      const text = await waiting
      expect(text).toContain('a monitor ended')
      expect(text).toContain('exited with code 0')
      expect(text).toContain('step 2')
      expect(text).toContain(UNTRUSTED_NOTICE)
      expect(monitors.parkedDeadlines('run-1')).toEqual([])
      expect(types(events)).toEqual(['monitor.started', 'monitor.parked', 'monitor.output', 'monitor.ended', 'monitor.resumed'])
      expect(monitors.take('run-1', false)).toBeNull()
    })

    it('comes back on a matching line while the command keeps running', async () => {
      const { host, processes } = fakeHost()
      const monitors = new Monitors()
      const started = await monitors.start(host, { title: 'server', command: 'npm run dev', match: 'ready|error' })
      const waiting = monitors.wait('run-1', { ids: [started.monitorId], resumeOn: 'match', timeoutSeconds: 30, tailLines: 5 })
      processes[0].write('starting\nready on :3000\n')
      const text = await waiting
      expect(text).toContain('a line matched')
      expect(text).toContain('still running')
      expect(text).toContain('Matching lines')
      expect(text).toContain('ready on :3000')
      expect(monitors.list('run-1')[0].status).toBe('running')
      monitors.close()
    })

    it('does not wait on a match for a monitor with no pattern', async () => {
      const { host } = fakeHost()
      const monitors = new Monitors()
      const started = await monitors.start(host, { title: 'x', command: 'sleep 9' })
      await expect(monitors.wait('run-1', { ids: [started.monitorId], resumeOn: 'match', timeoutSeconds: 1, tailLines: 5 })).rejects.toThrow(/needs a match pattern/)
      monitors.close()
    })

    it('stops waiting at its own time limit and leaves the command running', async () => {
      const { host, events, processes } = fakeHost()
      const monitors = new Monitors()
      const started = await monitors.start(host, { title: 'slow', command: 'sleep 99' })
      processes[0].write('still going\n')
      const text = await monitors.wait('run-1', { ids: [started.monitorId], resumeOn: 'exit', timeoutSeconds: 0.05, tailLines: 5 })
      expect(text).toContain('the wait time passed')
      expect(text).toContain('still going')
      expect(events.find((event) => event.type === 'monitor.resumed')?.payload).toMatchObject({ reason: 'timed_out' })
      expect(monitors.list('run-1')[0].status).toBe('running')
      monitors.close()
    })

    it('returns at once for a monitor that already ended', async () => {
      const { host, processes } = fakeHost()
      const monitors = new Monitors()
      const started = await monitors.start(host, { title: 'quick', command: 'true' })
      processes[0].exit(0)
      await new Promise((resolve) => setImmediate(resolve))
      expect(await monitors.wait('run-1', { ids: [started.monitorId], resumeOn: 'exit', timeoutSeconds: 30, tailLines: 5 })).toContain('exited with code 0')
    })

    it('ends a parked wait when the run ends, and kills the command', async () => {
      const { host, processes } = fakeHost()
      const monitors = new Monitors()
      const started = await monitors.start(host, { title: 'server', command: 'npm run dev' })
      const waiting = monitors.wait('run-1', { ids: [started.monitorId], resumeOn: 'exit', timeoutSeconds: 600, tailLines: 5 })
      await new Promise((resolve) => setImmediate(resolve))
      monitors.stopRun('run-1')
      expect(await waiting).toContain('the run was stopped')
      expect(processes).toHaveLength(1)
      expect(monitors.list('run-1')).toEqual([])
      expect(monitors.parkedDeadlines('run-1')).toEqual([])
    })

    it('refuses to wait when there is nothing to wait for', async () => {
      const monitors = new Monitors()
      await expect(monitors.wait('run-1', { resumeOn: 'exit', timeoutSeconds: 1, tailLines: 5 })).rejects.toThrow(/no monitors/)
    })

    it('keeps one run from seeing another run\'s monitors', async () => {
      const { host } = fakeHost()
      const monitors = new Monitors()
      const started = await monitors.start(host, { title: 'mine', command: 'sleep 9' })
      await expect(monitors.wait('run-2', { ids: [started.monitorId], resumeOn: 'exit', timeoutSeconds: 1, tailLines: 5 })).rejects.toThrow(/no monitor/)
      await expect(monitors.stop('run-2', started.monitorId)).rejects.toThrow(/no monitor/)
      monitors.close()
    })
  })

  it('stops one monitor on request and reports how it ended', async () => {
    const { host } = fakeHost()
    const monitors = new Monitors()
    const started = await monitors.start(host, { title: 'server', command: 'npm run dev' })
    expect(await monitors.stop('run-1', started.monitorId)).toMatchObject({ status: 'ended', reason: 'stopped' })
  })
})
