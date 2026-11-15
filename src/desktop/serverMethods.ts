import { invalid } from '../core/errors'
import type { Harness } from '../harness'
import type { Handler } from '../server/rpc'
import { pick, type Params } from '../server/params'
import { neverAllowed } from './apps'
import { approveApp, isBundleId, readDesktopConfig, revokeApp, setAlwaysAllow } from './config'
import { desktopStatus } from './part'

/** Device-local desktop settings. Like `browser.configure`, these are person acts, never model tools. */
export function desktopServerMethods(harness: Harness): Record<string, Handler> {
  return {
    'desktop.status': async () => desktopStatus({ stateDir: harness.stateDir }),
    'desktop.config': () => {
      const config = readDesktopConfig(harness.stateDir)
      return { approvedApps: config.approvedApps, alwaysAllow: config.alwaysAllow }
    },
    'desktop.setAlwaysAllow': (params: Params) => {
      const { enabled } = pick(params, ['enabled']) as { enabled?: unknown }
      if (typeof enabled !== 'boolean') throw invalid('enabled must be a boolean.')
      const config = setAlwaysAllow(harness.stateDir, enabled)
      return { approvedApps: config.approvedApps, alwaysAllow: config.alwaysAllow }
    },
    'desktop.approve': (params: Params) => {
      const { bundleId, name } = pick(params, ['bundleId', 'name']) as { bundleId?: unknown; name?: unknown }
      if (!isBundleId(bundleId)) throw invalid('An app is named by its bundle id.')
      const never = neverAllowed(bundleId)
      if (never) throw invalid(`That app cannot be approved: ${never}.`)
      return { approvedApps: approveApp(harness.stateDir, { bundleId, name: typeof name === 'string' && name.trim() ? name.trim() : bundleId }).approvedApps }
    },
    'desktop.revoke': (params: Params) => {
      const { bundleId } = pick(params, ['bundleId']) as { bundleId?: unknown }
      if (!isBundleId(bundleId)) throw invalid('An app is named by its bundle id.')
      return { approvedApps: revokeApp(harness.stateDir, bundleId).approvedApps }
    }
  }
}
