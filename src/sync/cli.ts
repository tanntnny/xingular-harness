// CLI commands for `xagent devices`, `xagent sync`, and `xagent handoff` — enabling headless Linux
// VMs and terminal users to pair devices, sync encrypted vaults, and accept/list session handoffs.
import { resolveStandaloneOptions } from '../terminal/standalone'
import { createHarness } from '../harness'

export async function runDevicesCli(args: string[]): Promise<number> {
  const { paths } = resolveStandaloneOptions([])
  const harness = createHarness({ dataRoot: paths.dataRoot, stateDir: paths.stateDir, browser: false, desktop: false })
  try {
    const sub = args[0] ?? 'list'
    if (sub === 'list') {
      const status = await harness.sync.status({ probePeers: args.includes('--probe') })
      process.stdout.write(`This device: ${status.device.label} (${status.device.id}, ${status.device.platform}/${status.device.arch})\n`)
      process.stdout.write(`Vault fingerprint: ${status.vaultFingerprint}\n`)
      if (status.peers.length === 0) {
        process.stdout.write('Paired devices: none\n')
      } else {
        process.stdout.write('Paired devices:\n')
        for (const peer of status.peers) {
          process.stdout.write(`  - ${peer.label} (${peer.id}, ${peer.platform}) ${peer.online ? '[online]' : '[offline]'}\n`)
        }
      }
      return 0
    }
    if (sub === 'label' && args[1]) {
      const updated = await harness.devices.setLabel(args.slice(1).join(' '))
      process.stdout.write(`Device renamed to: ${updated.label}\n`)
      return 0
    }
    if (sub === 'pair') {
      const offer = await harness.devices.startPairing(harness.peerServer.url)
      process.stdout.write(`Pairing offer created (expires ${offer.expiresAt}):\n${offer.joinToken}\n`)
      return 0
    }
    if (sub === 'revoke' && args[1]) {
      const res = await harness.devices.revokePeer(args[1], { rotateVaultKey: args.includes('--rotate') })
      process.stdout.write(res.revoked ? `Revoked ${args[1]} (vault ${res.vaultFingerprint})\n` : 'Device not found.\n')
      return res.revoked ? 0 : 1
    }
    process.stdout.write('Usage: xagent devices [list [--probe] | label <name> | pair | revoke <id> [--rotate]]\n')
    return 0
  } finally {
    await harness.close()
  }
}

export async function runSyncCli(args: string[]): Promise<number> {
  const { paths } = resolveStandaloneOptions([])
  const harness = createHarness({ dataRoot: paths.dataRoot, stateDir: paths.stateDir, browser: false, desktop: false })
  try {
    const sub = args[0] ?? 'status'
    if (sub === 'status') {
      const status = await harness.sync.status()
      process.stdout.write(`${JSON.stringify(status, null, 2)}\n`)
      return 0
    }
    if (sub === 'configure' && args[1] === 'folder' && args[2]) {
      const status = await harness.sync.configure({ kind: 'folder', path: args[2] })
      process.stdout.write(`Configured folder sync at ${status.transport.detail}\n`)
      return 0
    }
    if (sub === 'configure' && args[1] === 'server' && args[2]) {
      const tokenIdx = args.indexOf('--token')
      const token = tokenIdx >= 0 ? args[tokenIdx + 1] : process.env.XAGENT_SYNC_TOKEN
      const status = await harness.sync.configure({ kind: 'sync-server', url: args[2] }, token ?? null)
      process.stdout.write(`Configured Sync Hub at ${status.transport.detail}\n`)
      return 0
    }
    if (sub === 'now') {
      const peerIdx = args.indexOf('--peer')
      const peerDeviceId = peerIdx >= 0 ? args[peerIdx + 1] : undefined
      const result = await harness.sync.syncNow({ peerDeviceId })
      process.stdout.write(`Synced: pushed ${result.pushed}, pulled ${result.pulled}, conflicts ${result.conflicts} (${result.syncedAt})\n`)
      return 0
    }
    if (sub === 'policy') {
      process.stdout.write(`${JSON.stringify(harness.sync.getPolicy(), null, 2)}\n`)
      return 0
    }
    process.stdout.write('Usage: xagent sync [status | configure folder <path> | now [--peer <id>] | policy]\n')
    return 0
  } finally {
    await harness.close()
  }
}

export async function runHandoffCli(args: string[]): Promise<number> {
  const { paths } = resolveStandaloneOptions([])
  const harness = createHarness({ dataRoot: paths.dataRoot, stateDir: paths.stateDir, browser: false, desktop: false })
  try {
    const sub = args[0] ?? 'list'
    if (sub === 'list') {
      const handoffs = args.includes('--poll') ? await harness.handoff.pollAsyncIncoming() : harness.handoff.listIncoming()
      if (handoffs.length === 0) {
        process.stdout.write('No incoming session handoffs.\n')
      } else {
        for (const h of handoffs) {
          process.stdout.write(`${h.handoffId}  [${h.status}]  ${h.title} (${h.space}) from ${h.sourceDevice.label}\n`)
        }
      }
      return 0
    }
    if (sub === 'accept' && args[1]) {
      const repoIdx = args.indexOf('--repo')
      const targetRepoRoot = repoIdx >= 0 ? args[repoIdx + 1] : null
      const result = await harness.handoff.accept({ handoffId: args[1], targetRepoRoot })
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
      return 0
    }
    process.stdout.write('Usage: xagent handoff [list [--poll] | accept <handoffId> [--repo <path>]]\n')
    return 0
  } finally {
    await harness.close()
  }
}
