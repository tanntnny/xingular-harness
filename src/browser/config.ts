// How the harness's browser runs, kept on this device: `<state dir>/browser.json`. Only a person
// (through a command or the application) writes it; no tool argument can point the browser at
// another endpoint or profile.
import { join } from 'node:path'

import { readJsonOr, writeJson } from '../core/fs'

/** `host` is a browser the embedding application supplies (the App's own); without one a run refuses its browser tools. */
export type BrowserBackendSelection = 'isolated' | 'brave' | 'host'

export interface BrowserConfig {
  /** The isolated harness profile, the connected Brave profile, or the host application's own browser. */
  backend: BrowserBackendSelection
  /**
   * Whether a person chose `backend`. While false, a host that supplies a browser is used, and `backend` is only the fallback
   * for a host without one. Saving any other setting never makes a choice.
   */
  backendChosen: boolean
  /** Show the browser window instead of running it headless. */
  headed: boolean
  /** Attach to a browser a person already runs (its DevTools address) instead of launching one. */
  cdpUrl: string | null
  /** A browser program to launch; otherwise Chrome, then Edge, then Playwright's Chromium. */
  executablePath: string | null
  /** Let pages reach this machine and private networks (local development servers). */
  allowPrivate: boolean
  /** When set, pages may only reach these sites (and their subdomains). */
  allowedDomains: string[]
}

export const DEFAULT_BROWSER_CONFIG: BrowserConfig = { backend: 'isolated', backendChosen: false, headed: false, cdpUrl: null, executablePath: null, allowPrivate: false, allowedDomains: [] }

export const configPath = (stateDir: string): string => join(stateDir, 'browser.json')

export function readBrowserConfig(stateDir: string): BrowserConfig {
  const saved = readJsonOr<Partial<BrowserConfig>>(configPath(stateDir), {})
  return {
    backend: saved.backend === 'brave' || saved.backend === 'host' ? saved.backend : 'isolated',
    backendChosen: chosenBackend(saved) !== null,
    headed: saved.headed === true,
    cdpUrl: typeof saved.cdpUrl === 'string' && /^(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/.test(saved.cdpUrl) ? saved.cdpUrl : null,
    executablePath: typeof saved.executablePath === 'string' && saved.executablePath.trim() ? saved.executablePath : null,
    allowPrivate: saved.allowPrivate === true,
    allowedDomains: Array.isArray(saved.allowedDomains) ? saved.allowedDomains.filter((domain): domain is string => typeof domain === 'string' && /^[a-z0-9.-]+$/i.test(domain)).map((domain) => domain.toLowerCase()) : []
  }
}

/**
 * The backend a person chose, or null while none was saved. A host that supplies a browser is the default only until
 * then, so choosing Isolated or Brave is always honoured.
 */
export function savedBrowserBackend(stateDir: string): BrowserBackendSelection | null {
  return chosenBackend(readJsonOr<Partial<BrowserConfig>>(configPath(stateDir), {}))
}

/**
 * Brave and the host's browser are only ever saved by a choice. Before choices were marked, saving any other setting wrote
 * the default `isolated` beside it, so an unmarked `isolated` is not a choice.
 */
function chosenBackend(saved: Partial<BrowserConfig>): BrowserBackendSelection | null {
  if (saved.backend === 'brave' || saved.backend === 'host') return saved.backend
  return saved.backend === 'isolated' && saved.backendChosen === true ? 'isolated' : null
}

/** Saves a change. The backend is saved, and marked chosen, only when the change sets it. */
export function writeBrowserConfig(stateDir: string, change: Partial<BrowserConfig>): BrowserConfig {
  const { backend: _backend, backendChosen: _chosen, ...current } = readBrowserConfig(stateDir)
  const { backend, backendChosen: _ignored, ...rest } = change
  const picked = backend === 'isolated' || backend === 'brave' || backend === 'host' ? backend : undefined
  const chosen = picked ?? savedBrowserBackend(stateDir)
  writeJson(configPath(stateDir), { ...current, ...rest, ...(chosen ? { backend: chosen, backendChosen: true } : {}) })
  return readBrowserConfig(stateDir)
}
