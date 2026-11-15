import { spawn } from 'node:child_process'

import { PACKAGE_NAME, type UpdateStatus } from './check'

export interface UpdateInstallResult {
  ok: boolean
  /** The version that was asked for. */
  version?: string
  /** npm's output, or its last lines when it failed. */
  output: string
}

export interface UpdateInstallOptions {
  /** Show npm's output in this terminal instead of capturing it. */
  inherit?: boolean
  spawn?: typeof spawn
  env?: NodeJS.ProcessEnv
  /** Stops npm and resolves as cancelled. */
  signal?: AbortSignal
  /** How long npm may run before it is stopped. */
  timeoutMs?: number
}

export const UPDATE_INSTALL_TIMEOUT_MS = 10 * 60_000

/** The npm arguments that install the newest version on the status's channel. */
export function installArguments(status: UpdateStatus): string[] {
  return ['install', '-g', `${PACKAGE_NAME}@${status.latest ?? status.channel}`]
}

/**
 * Installs the newer version a check found, with the person's own npm. Only a person runs this (from
 * `/update` or `xagent update`); no server method or model tool reaches it.
 */
export function installUpdate(status: UpdateStatus, options: UpdateInstallOptions = {}): Promise<UpdateInstallResult> {
  if (status.state !== 'available' || !status.latest) {
    return Promise.resolve({ ok: false, output: 'No newer version is available to install.' })
  }
  const run = options.spawn ?? spawn
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  return new Promise(resolve => {
    let output = ''
    let settled = false
    const child = run(npm, installArguments(status), {
      env: options.env ?? process.env,
      stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32'
    })
    const finish = (result: UpdateInstallResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', cancel)
      resolve(result)
    }
    const stop = (reason: string) => {
      finish({ ok: false, version: status.latest, output: reason })
      try { child.kill('SIGTERM') } catch { /* It may have ended already. */ }
    }
    const cancel = () => stop('Cancelled before npm finished.')
    const timer = setTimeout(() => stop(`npm did not finish within ${Math.round((options.timeoutMs ?? UPDATE_INSTALL_TIMEOUT_MS) / 60_000)} minutes.`), options.timeoutMs ?? UPDATE_INSTALL_TIMEOUT_MS)
    timer.unref?.()
    if (options.signal?.aborted) cancel()
    else options.signal?.addEventListener('abort', cancel, { once: true })
    const collect = (chunk: Buffer) => { output = (output + chunk.toString('utf8')).slice(-8_000) }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.on('error', error => finish({ ok: false, version: status.latest, output: error.message }))
    child.on('close', code => finish({ ok: code === 0, version: status.latest, output: output.trim() }))
  })
}
