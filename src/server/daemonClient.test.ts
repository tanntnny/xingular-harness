import { describe, expect, it } from 'vitest'
import { daemonFiles, isNamedPipe, socketPathProblem } from './daemonClient'

describe('daemonFiles cross-platform IPC endpoints', () => {
  it('uses a Unix socket on macOS and Linux', () => {
    const mac = daemonFiles('/tmp/xagent-state', 'darwin')
    expect(mac.socket).toBe('/tmp/xagent-state/harness.sock')
    expect(isNamedPipe(mac.socket)).toBe(false)

    const linux = daemonFiles('/tmp/xagent-state', 'linux')
    expect(linux.socket).toBe('/tmp/xagent-state/harness.sock')
    expect(isNamedPipe(linux.socket)).toBe(false)
  })

  it('uses a deterministic Windows named pipe on win32 without POSIX path-length errors', () => {
    const deep = 'C:\\Users\\tanny\\AppData\\Local\\Very\\Deep\\Nested\\Folder\\Path\\Exceeding\\107\\Bytes\\For\\Testing\\State'
    const win = daemonFiles(deep, 'win32')
    expect(isNamedPipe(win.socket)).toBe(true)
    expect(win.socket).toMatch(/^\\\\\.\\pipe\\xagent-[a-f0-9]{16}$/)
    expect(socketPathProblem(deep, 'win32')).toBeNull()
  })
})
