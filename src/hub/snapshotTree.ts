// The digest of a snapshot folder. The extractor computes it from the bytes it writes, and the
// Hub recomputes it from disk to notice a snapshot that was edited after it was reviewed.
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs'
import { join } from 'node:path'

import { invalid } from '../core/errors'

export interface TreeRecord {
  path: string
  size: number
  executable: boolean
  sha256: string
}

export interface TreeSummary {
  digest: string
  files: number
  bytes: number
}

const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

/** Records sorted by path, so the digest does not depend on the order files were written. */
export function digestRecords(records: readonly TreeRecord[]): TreeSummary {
  const hash = createHash('sha256')
  let bytes = 0
  for (const record of [...records].sort((a, b) => compare(a.path, b.path))) {
    hash.update(`${record.path}\0${record.size}\0${record.executable ? 'x' : '-'}\0${record.sha256}\n`)
    bytes += record.size
  }
  return { digest: hash.digest('hex'), files: records.length, bytes }
}

function hashFile(path: string, expectedSize: number): string {
  // O_NOFOLLOW: a link that replaced the file after lstat is refused instead of followed.
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(descriptor)
    if (!stat.isFile() || stat.size !== expectedSize) throw invalid('A snapshot file changed while it was read.')
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(64 * 1024)
    for (;;) {
      const count = readSync(descriptor, buffer, 0, buffer.length, null)
      if (!count) break
      hash.update(buffer.subarray(0, count))
    }
    return hash.digest('hex')
  } finally {
    closeSync(descriptor)
  }
}

/** Reads a folder back from disk. Anything but a plain file or folder makes the snapshot invalid. */
export function treeDigest(root: string, limit = 20_000): TreeSummary {
  const records: TreeRecord[] = []
  const walk = (folder: string, prefix: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      const stat = lstatSync(path)
      if (stat.isDirectory()) walk(path, relative)
      else if (stat.isFile()) {
        if (records.length >= limit) throw invalid('The snapshot has too many files.')
        records.push({ path: relative, size: stat.size, executable: (stat.mode & 0o111) !== 0, sha256: hashFile(path, stat.size) })
      } else throw invalid(`The snapshot contains something other than a file or folder: ${relative}.`)
    }
  }
  const top = lstatSync(root)
  if (!top.isDirectory()) throw invalid('The snapshot folder is missing.')
  walk(root, '')
  return digestRecords(records)
}

/** A cheap stand-in for the digest: changes when any file is added, removed, resized, replaced or touched. `ctime` is included because a modification time can be set back by hand and a change time cannot. */
export function treeFingerprint(root: string, limit = 20_000): string {
  const hash = createHash('sha256')
  let count = 0
  const walk = (folder: string, prefix: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => compare(a.name, b.name))) {
      const path = join(folder, entry.name)
      const stat = lstatSync(path)
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      hash.update(`${relative}\0${stat.isDirectory() ? 'd' : stat.isFile() ? 'f' : 'o'}\0${stat.size}\0${stat.mtimeMs}\0${stat.ctimeMs}\0${stat.ino}\0${stat.mode}\n`)
      if (++count > limit) throw invalid('The snapshot has too many files.')
      if (stat.isDirectory()) walk(path, relative)
    }
  }
  walk(root, '')
  return hash.digest('hex')
}
