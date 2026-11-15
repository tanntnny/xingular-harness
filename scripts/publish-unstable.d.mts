export function isUnstableVersion(version: unknown): version is string
export function suggestNextUnstableVersion(version: string): string
export function promoteUnreleased(markdown: string, version: string): { changelog: string; notes: string }
export function createReleaseNotes(version: string, previousVersion: string, notes: string): string
export function prepareReleaseMetadata(options: {
  manifest: { name: string; version: string; [key: string]: unknown }
  lockfile: { name: string; version: string; packages: Record<string, { version?: string; [key: string]: unknown }>; [key: string]: unknown }
  changelog: string
  version: string
  existingReleaseNotes?: boolean
}): {
  manifest: typeof options.manifest
  lockfile: typeof options.lockfile
  changelog: string
  releaseNotes: string | null
  alreadyPrepared: boolean
}
export function selectPackedPackage(packResult: unknown, packageName: string, version: string): {
  name: string
  version: string
  filename: string
  integrity: string
  files: Array<{ path: string; mode?: number; [key: string]: unknown }>
  [key: string]: unknown
}
export function checkVersionUnused(version: string, fetcher?: typeof fetch): Promise<void>
export function publishOnce(publish: (tarball: string) => void | Promise<void>, tarball: string): Promise<{ published: true } | { published: false; error: unknown }>
export function confirmAndPublish(answer: string, publish: (tarball: string) => void | Promise<void>, tarball: string): Promise<{ status: 'canceled' } | { status: 'published' } | { status: 'unknown'; error: unknown }>
