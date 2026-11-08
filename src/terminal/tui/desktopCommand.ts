// `/desktop:`: see what desktop control can do on this computer and which apps it may use. Approving
// or revoking an app is a person act made here through the protected control calls, never a tool.
import type { DesktopStatus } from '../../desktop/part'
import type { TerminalCommandHost } from './commands'

const APPROVE = 'Approve an app…'
const DONE = 'Done'

type Host = Pick<TerminalCommandHost, 'control' | 'ui'>

function summary(status: DesktopStatus): string {
  const permissions = status.permissions
  return [
    status.available ? `agent-desktop ${status.version} runs.` : `agent-desktop is not available: ${status.reason ?? 'unknown reason'}`,
    `Accessibility: ${permissions?.accessibility ?? 'not checked'}. Screen Recording: ${permissions?.screenRecording ?? 'not checked'} (only desktop_screenshot needs it).`,
    status.approvedApps.length ? `Approved apps: ${status.approvedApps.map((app) => app.name).join(', ')}.` : 'No apps are approved yet; the agent asks the first time it needs one.',
    permissions?.accessibility === 'denied' ? 'Allow Accessibility for the app that launches the Harness in System Settings > Privacy & Security.' : ''
  ].filter(Boolean).join('\n')
}

export async function manageDesktop(host: Host): Promise<void> {
  let status = await host.control<DesktopStatus>('terminal.desktop.status')
  host.ui.notify(summary(status), status.available ? 'info' : 'error')
  for (;;) {
    const revoke = new Map(status.approvedApps.map((app) => [`Revoke ${app.name} (${app.bundleId})`, app.bundleId]))
    const choice = await host.ui.select('Desktop control', [...revoke.keys(), APPROVE, DONE])
    if (!choice || choice === DONE) return
    if (choice === APPROVE) {
      const bundleId = (await host.ui.input('Bundle id of the app', 'com.apple.TextEdit'))?.trim()
      if (!bundleId) continue
      try {
        const result = await host.control<{ approvedApps: DesktopStatus['approvedApps'] }>('terminal.desktop.approve', { bundleId })
        status = { ...status, approvedApps: result.approvedApps }
        host.ui.notify(`Approved ${bundleId}.`, 'info')
      } catch (error) {
        host.ui.notify(error instanceof Error ? error.message : String(error), 'error')
      }
      continue
    }
    const bundleId = revoke.get(choice)
    if (!bundleId) continue
    const result = await host.control<{ approvedApps: DesktopStatus['approvedApps'] }>('terminal.desktop.revoke', { bundleId })
    status = { ...status, approvedApps: result.approvedApps }
    host.ui.notify(`Stopped allowing ${bundleId}.`, 'info')
  }
}
