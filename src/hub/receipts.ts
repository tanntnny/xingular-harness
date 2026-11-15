// Where a Hub receipt's package lives. A pi-package receipt names its source; a snapshot receipt
// owns a folder in the data root whose name is derived from the receipt, so the name cannot drift.
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'

import type { HubEntry, HubReceipt } from './schema'

export const receiptName = (entry: Pick<HubEntry, 'id' | 'version'>): string => createHash('sha256').update(`${entry.id}@${entry.version}`).digest('hex')

/** The data root with links resolved, which is how every Hub-owned path is anchored. */
export function canonicalRoot(root: string): string {
  try { return realpathSync(root) } catch { return resolve(root) }
}

export const snapshotFolder = (canonical: string, entry: Pick<HubEntry, 'id' | 'version'>): string => join(canonical, 'hub', 'snapshots', receiptName(entry))

/** The package source the receipt installed, as Pi's settings name it, or null for a receipt without a package. */
export function receiptPackageSource(root: string | null, receipt: Pick<HubReceipt, 'entry'>): string | null {
  const delivery = receipt.entry.delivery
  if (delivery.kind === 'pi-package') return delivery.source
  if (delivery.kind === 'snapshot' && root) return snapshotFolder(canonicalRoot(root), receipt.entry)
  return null
}
