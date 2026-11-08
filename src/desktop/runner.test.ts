import { chmodSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { DesktopBinary } from './binary'
import { runDesktop } from './runner'

function fake(script: string): { binary: DesktopBinary; home: string } {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-fake-'))
  const binary = join(dir, 'agent-desktop-fake')
  writeFileSync(binary, `#!/bin/sh\n${script}\n`)
  chmodSync(binary, 0o755)
  return { binary: { binary, helper: join(dir, 'helper'), version: '1.2.0' }, home: join(dir, 'home') }
}
const ok = (data: string) => `printf '{"version":"2.6","ok":true,"command":"x","data":${data}}'`

describe('running agent-desktop', () => {
  it('reads the envelope of a successful command', async () => {
    const { binary, home } = fake(ok('{"n":1}'))
    expect(await runDesktop(['version'], { binary, home })).toEqual({ ok: true, command: 'x', data: { n: 1 }, error: null })
  })

  it('reads a failure with the program\'s own advice on retrying', async () => {
    const { binary, home } = fake(`printf '{"version":"2.6","ok":false,"command":"click","error":{"code":"STALE_REF","message":"old","suggestion":"snapshot again","disposition":{"delivery":"not_delivered","retry":"safe"}}}'; exit 1`)
    expect(await runDesktop(['click', '@s1:e1'], { binary, home })).toEqual({ ok: false, command: 'click', data: null, error: { code: 'STALE_REF', message: 'old', suggestion: 'snapshot again', retry: 'safe', delivery: 'not_delivered' } })
  })

  it('treats anything but its envelope as a failure, never as success', async () => {
    const { binary, home } = fake('echo not json')
    const result = await runDesktop(['version'], { binary, home })
    expect(result.ok).toBe(false)
    expect(result.error?.code).toBe('BAD_OUTPUT')
    expect(result.error?.retry).toBe('unknown')
  })

  it('creates its state folder private to the person', async () => {
    const { binary, home } = fake(ok('null'))
    await runDesktop(['version'], { binary, home })
    expect(statSync(home).mode & 0o777).toBe(0o700)
  })

  it('passes a scrubbed environment and its own state folder, and no shell', async () => {
    process.env.SECRET_FOR_TEST = 'leak'
    const { binary, home } = fake(`printf '{"ok":true,"command":"env","data":{"home":"%s","helper":"%s","secret":"%s","path":"%s"}}' "$AGENT_DESKTOP_HOME" "$AGENT_DESKTOP_MACOS_HELPER_PATH" "$SECRET_FOR_TEST" "$PATH"`)
    const result = await runDesktop(['version'], { binary, home })
    delete process.env.SECRET_FOR_TEST
    expect(result.data).toEqual({ home, helper: binary.helper, secret: '', path: '/usr/bin:/bin' })
  })

  it('does not run shell syntax in an argument', async () => {
    const { binary, home } = fake(`printf '{"ok":true,"command":"args","data":{"first":"%s"}}' "$1"`)
    expect((await runDesktop(['$(touch /tmp/should-not-exist-desktop)'], { binary, home })).data).toEqual({ first: '$(touch /tmp/should-not-exist-desktop)' })
  })

  it('sends text on standard input, not in the arguments', async () => {
    const { binary, home } = fake(`text=$(cat); printf '{"ok":true,"command":"type","data":{"argc":%s,"text":"%s"}}' "$#" "$text"`)
    const result = await runDesktop(['type', '@s1:e1', '--stdin'], { binary, home, stdin: 'hello world' })
    expect(result.data).toEqual({ argc: 3, text: 'hello world' })
  })

  it('refuses flags that widen what a command may do', async () => {
    const { binary, home } = fake(ok('null'))
    for (const flag of ['--headed', '--force', '--debug', '--trace', '--session', '--screenshots', '--agent-id=x', '--cursor']) {
      const result = await runDesktop(['click', '@s1:e1', flag], { binary, home })
      expect(result.error?.code).toBe('FORBIDDEN_FLAG')
    }
  })

  it('kills a command that runs too long, and says its outcome is unknown', async () => {
    const { binary, home } = fake('sleep 30')
    const started = Date.now()
    const result = await runDesktop(['wait'], { binary, home, timeoutMs: 150 })
    expect(Date.now() - started).toBeLessThan(5000)
    expect(result.error).toMatchObject({ code: 'LOCAL_TIMEOUT', retry: 'unknown' })
  })

  it('stops when the run is interrupted', async () => {
    const { binary, home } = fake('sleep 30')
    const controller = new AbortController()
    const running = runDesktop(['wait'], { binary, home, signal: controller.signal })
    setTimeout(() => controller.abort(), 100)
    expect((await running).error?.code).toBe('INTERRUPTED')
    expect((await runDesktop(['wait'], { binary, home, signal: controller.signal })).error?.code).toBe('INTERRUPTED')
  })

  it('stops a command that prints too much', async () => {
    const { binary, home } = fake('yes xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx | head -c 200000')
    expect((await runDesktop(['snapshot'], { binary, home, maxOutput: 10_000 })).error?.code).toBe('OUTPUT_TOO_LARGE')
  })

  it('reports a program that cannot start', async () => {
    const { binary, home } = fake('true')
    binary.binary = join(tmpdir(), 'does-not-exist-desktop')
    expect((await runDesktop(['version'], { binary, home })).error?.code).toBe('SPAWN_FAILED')
  })
})
