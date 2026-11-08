// Which applications desktop control will touch. A person approves each by bundle id, except those
// below, which no approval can open: an app that runs commands or changes what the machine allows
// would turn a click into a way around the file and shell boundaries or the permission prompts.

export interface DesktopApp {
  bundleId: string
  name: string
  pid: number | null
}

const NEVER: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /^(com\.apple\.Terminal|com\.googlecode\.iterm2|dev\.warp\.[\w.-]+|com\.mitchellh\.ghostty|net\.kovidgoyal\.kitty|org\.alacritty|com\.github\.wez\.wezterm|co\.zeit\.hyper|io\.alacritty)$/i, reason: 'a terminal runs commands outside the workspace and shell boundaries' },
  { pattern: /^com\.apple\.(systempreferences|SecurityAgent|keychainaccess|loginwindow|Passwords|ScreenSharing|ScriptEditor2|Automator)$/i, reason: 'it changes what this computer allows, holds secrets, or runs scripts' }
]

/** Why an app can never be approved, or null. */
export function neverAllowed(bundleId: string): string | null {
  return NEVER.find((rule) => rule.pattern.test(bundleId))?.reason ?? null
}

/** Reads the apps out of a `list-apps` result, dropping any without a bundle id (they cannot be approved). */
export function parseApps(data: unknown): DesktopApp[] {
  const apps = (data as { apps?: unknown } | null)?.apps
  if (!Array.isArray(apps)) return []
  return apps.flatMap((item) => {
    const app = item as { bundle_id?: unknown; name?: unknown; pid?: unknown } | null
    if (!app || typeof app.bundle_id !== 'string' || typeof app.name !== 'string') return []
    return [{ bundleId: app.bundle_id, name: app.name, pid: typeof app.pid === 'number' ? app.pid : null }]
  })
}

export type Resolved = { ok: true; app: DesktopApp } | { ok: false; reason: string }

/** One running app from what the model typed: an exact bundle id, else an exact name (any case), never a guess. */
export function resolveApp(apps: readonly DesktopApp[], query: string): Resolved {
  const wanted = query.trim()
  if (!wanted) return { ok: false, reason: 'Name the app by its bundle id or its exact name; desktop_apps lists them.' }
  const byId = apps.filter((app) => app.bundleId === wanted)
  const found = byId.length ? byId : apps.filter((app) => app.name.toLowerCase() === wanted.toLowerCase())
  const ids = [...new Set(found.map((app) => app.bundleId))]
  if (ids.length === 1) return { ok: true, app: found[0] }
  if (ids.length === 0) return { ok: false, reason: `No running app is called "${wanted}" or has that bundle id. desktop_apps lists the running apps.` }
  return { ok: false, reason: `"${wanted}" matches several apps (${ids.join(', ')}). Use one bundle id.` }
}
