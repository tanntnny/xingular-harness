/**
 * What a child process needs in its environment to run this process's own executable as Node.
 * Inside Electron, `process.execPath` is the application binary: without ELECTRON_RUN_AS_NODE it
 * starts a whole second application (windows, GPU, Mach ports) instead of running the script, and
 * under a sandbox it crashes. Merge this into any narrowed environment of a `process.execPath` child.
 */
export function ownNodeEnv(versions: NodeJS.ProcessVersions = process.versions, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return versions.electron || env.ELECTRON_RUN_AS_NODE ? { ELECTRON_RUN_AS_NODE: '1' } : {}
}
