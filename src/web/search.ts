// Web search behind one interface. Providers are tried in a fixed order, skipping those with no
// key; a provider that answers "too many requests" rests for as long as it asks and the next one
// answers instead. The keyless one reads a public results page and is used only when a person
// switched it on.
import { parseHTML } from 'linkedom'

import { secretKey, type SecretStore } from '../accounts/secrets'
import { logDiagnostic } from '../core/bus'
import { decodeBody, webAddress, type WebRequest } from './safeRequest'

export interface SearchHit {
  title: string
  url: string
  snippet: string
}

export interface SearchProvider {
  id: string
  title: string
  /** The secret holding its key, or null for one that needs none. */
  key: string | null
  search(query: string, count: number, key: string | null, request: WebRequest): Promise<SearchHit[]>
}

/** Raised when a provider asks to be left alone; `retryAfterMs` comes from its answer. */
export class RateLimited extends Error {
  constructor(readonly retryAfterMs: number | null = null) {
    super('The search service reached its request limit.')
  }
}

const TIMEOUT_MS = 15_000
const SEARCH_BYTES = 512 * 1024
const BACKOFF_MS = [5_000, 15_000, 60_000] as const
const MAX_COOLDOWN_MS = 120_000
const AUTO_WAIT_MS = 5_000
/** Minimum interval between consecutive hits to rate-sensitive providers so multi-query calls do not self-throttle. */
const MIN_SPACING_MS: Record<string, number> = {
  brave: 1_100,
  duckduckgo: 800
}

/** Text of a snippet that may carry markup and entities. */
const clean = (text: unknown): string => (typeof text === 'string' && text ? (parseHTML(`<!doctype html><html><body><p>${text}</p></body></html>`).document.body.textContent ?? '').replace(/\s+/g, ' ').trim() : '')

function hit(title: unknown, address: unknown, snippet: unknown): SearchHit[] {
  if (typeof address !== 'string') return []
  try {
    return [{ title: clean(title), url: webAddress(address).href, snippet: clean(snippet) }]
  } catch {
    return []
  }
}

function retryAfter(body: string): number | null {
  const seconds = Number(/"retry[_-]?after"\s*:\s*(\d+)/i.exec(body)?.[1])
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, MAX_COOLDOWN_MS) : null
}

async function json(request: WebRequest, url: URL, init: { headers?: Record<string, string>; json?: unknown }): Promise<unknown> {
  const page = await request(url, { ...init, timeoutMs: TIMEOUT_MS, maxBytes: SEARCH_BYTES })
  const body = page.body.toString('utf8')
  if (page.status === 429) throw new RateLimited(retryAfter(body))
  if (page.status === 401 || page.status === 403) throw new Error('The search service refused the saved key.')
  if (page.status !== 200) throw new Error(`The search service answered with status ${page.status}.`)
  return JSON.parse(body)
}

export const BRAVE: SearchProvider = {
  id: 'brave',
  title: 'Brave Search',
  key: secretKey('_shared', 'web-search-key'),
  async search(query, count, key, request) {
    const url = new URL('https://api.search.brave.com/res/v1/web/search')
    url.searchParams.set('q', query)
    url.searchParams.set('count', String(count))
    const parsed = await json(request, url, { headers: { 'x-subscription-token': key ?? '', accept: 'application/json' } }) as { web?: { results?: { title?: unknown; url?: unknown; description?: unknown }[] } }
    return (parsed.web?.results ?? []).flatMap((entry) => hit(entry.title, entry.url, entry.description))
  }
}

export const TAVILY: SearchProvider = {
  id: 'tavily',
  title: 'Tavily',
  key: secretKey('_shared', 'tavily-key'),
  async search(query, count, key, request) {
    const parsed = await json(request, new URL('https://api.tavily.com/search'), { headers: { authorization: `Bearer ${key ?? ''}` }, json: { query, max_results: count } }) as { results?: { title?: unknown; url?: unknown; content?: unknown }[] }
    return (parsed.results ?? []).flatMap((entry) => hit(entry.title, entry.url, entry.content))
  }
}

export const EXA: SearchProvider = {
  id: 'exa',
  title: 'Exa',
  key: secretKey('_shared', 'exa-key'),
  async search(query, count, key, request) {
    const parsed = await json(request, new URL('https://api.exa.ai/search'), { headers: { 'x-api-key': key ?? '' }, json: { query, numResults: count, contents: { highlights: { numSentences: 2 } } } }) as { results?: { title?: unknown; url?: unknown; highlights?: unknown[]; text?: unknown }[] }
    return (parsed.results ?? []).flatMap((entry) => hit(entry.title, entry.url, Array.isArray(entry.highlights) ? entry.highlights.join(' ') : entry.text))
  }
}

/** DuckDuckGo's plain results page. No key; off unless a person switched it on. */
export const DUCKDUCKGO: SearchProvider = {
  id: 'duckduckgo',
  title: 'DuckDuckGo (no key)',
  key: null,
  async search(query, count, _key, request) {
    const url = new URL('https://html.duckduckgo.com/html/')
    url.searchParams.set('q', query)
    const page = await request(url, { timeoutMs: TIMEOUT_MS, maxBytes: 2 * SEARCH_BYTES })
    if (page.status === 429 || page.status === 202) throw new RateLimited(null)
    if (page.status !== 200) throw new Error(`DuckDuckGo answered with status ${page.status}.`)
    const { document } = parseHTML(decodeBody(page.body, page.contentType))
    return [...document.querySelectorAll('.result')].flatMap((result) => {
      const link = result.querySelector('a.result__a')
      let address = link?.getAttribute('href') ?? ''
      // Results link through DuckDuckGo; the real address is the `uddg` parameter.
      try {
        const wrapped = new URL(address, 'https://duckduckgo.com')
        address = wrapped.searchParams.get('uddg') ?? wrapped.href
      } catch {
        return []
      }
      return hit(link?.textContent, address, result.querySelector('.result__snippet')?.textContent)
    }).slice(0, count)
  }
}

export const SEARCH_PROVIDERS: readonly SearchProvider[] = [BRAVE, TAVILY, EXA, DUCKDUCKGO]

export interface SearchOptions {
  secrets: SecretStore
  request: WebRequest
  /** Whether the keyless provider may be used. */
  keyless: () => boolean
  providers?: readonly SearchProvider[]
  now?: () => number
  /** Replaces timers in tests. */
  sleep?: (ms: number) => Promise<void>
}

export interface SearchAnswer {
  provider: string | null
  results: SearchHit[]
  /** Why each provider tried did not answer, for the model and the log. */
  failures: string[]
}

interface RestState {
  until: number
  streak: number
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Tries each usable provider in turn, pacing bursts and remembering which ones are resting. */
export class Searcher {
  private readonly resting = new Map<string, RestState>()
  private readonly lastCallAt = new Map<string, number>()
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(private readonly options: SearchOptions) {}

  private clock(): number {
    return (this.options.now ?? Date.now)()
  }

  private wait(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve()
    return (this.options.sleep ?? defaultSleep)(ms)
  }

  /** Serializes calls to one provider and enforces its minimum spacing so multi-query bursts do not self-429. */
  private paced<T>(providerId: string, work: () => Promise<T>): Promise<T> {
    const spacing = MIN_SPACING_MS[providerId] ?? 0
    if (spacing <= 0) return work()
    const previous = this.queues.get(providerId) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(async () => {
      const last = this.lastCallAt.get(providerId)
      if (last !== undefined) {
        const remaining = last + spacing - this.clock()
        if (remaining > 0) await this.wait(remaining)
      }
      this.lastCallAt.set(providerId, this.clock())
      return work()
    })
    const tail = run.catch(() => undefined)
    this.queues.set(providerId, tail)
    void tail.then(() => { if (this.queues.get(providerId) === tail) this.queues.delete(providerId) })
    return run
  }

  private async inspectProviders(): Promise<{
    ready: { provider: SearchProvider; key: string | null }[]
    resting: { provider: SearchProvider; remainingMs: number }[]
    configuredCount: number
  }> {
    const now = this.clock()
    const ready: { provider: SearchProvider; key: string | null }[] = []
    const resting: { provider: SearchProvider; remainingMs: number }[] = []
    let configuredCount = 0
    for (const provider of this.options.providers ?? SEARCH_PROVIDERS) {
      let key: string | null = null
      if (provider.key === null) {
        if (!this.options.keyless()) continue
      } else {
        key = await this.options.secrets.get(provider.key)
        if (!key) continue
      }
      configuredCount += 1
      const rest = this.resting.get(provider.id)
      if (rest && rest.until > now) {
        resting.push({ provider, remainingMs: rest.until - now })
        continue
      }
      ready.push({ provider, key })
    }
    return { ready, resting, configuredCount }
  }

  /** Providers that could answer now: a key saved (or none needed and allowed), not resting. */
  async usable(): Promise<{ provider: SearchProvider; key: string | null }[]> {
    return (await this.inspectProviders()).ready
  }

  async search(query: string, count: number): Promise<SearchAnswer> {
    const failures: string[] = []
    let state = await this.inspectProviders()
    if (!state.ready.length && state.resting.length) {
      const soonest = Math.min(...state.resting.map((entry) => entry.remainingMs))
      if (soonest <= AUTO_WAIT_MS) {
        await this.wait(soonest)
        state = await this.inspectProviders()
      }
    }
    for (const { provider, key } of state.ready) {
      try {
        const hits = await this.paced(provider.id, () => {
          const rest = this.resting.get(provider.id)
          if (rest && rest.until > this.clock()) throw new RateLimited(rest.until - this.clock())
          return provider.search(query, count, key, this.options.request)
        })
        this.resting.delete(provider.id)
        return { provider: provider.id, results: hits.slice(0, count), failures }
      } catch (error) {
        if (error instanceof RateLimited) {
          const existing = this.resting.get(provider.id)
          if (!existing || existing.until <= this.clock()) {
            const prev = existing?.streak ?? 0
            const cooldown = error.retryAfterMs ?? BACKOFF_MS[Math.min(prev, BACKOFF_MS.length - 1)]
            this.resting.set(provider.id, { until: this.clock() + cooldown, streak: prev + 1 })
          }
        }
        const message = error instanceof Error ? error.message : String(error)
        failures.push(`${provider.title}: ${message}`)
        logDiagnostic('web_search provider failed', error, { provider: provider.id })
      }
    }
    if (!state.ready.length) {
      if (state.configuredCount === 0) {
        failures.push('No search service is set up: save a Brave, Tavily or Exa key, or switch on keyless search.')
      } else if (state.resting.length) {
        const names = state.resting.map((entry) => entry.provider.title).join(', ')
        const seconds = Math.max(1, Math.ceil(Math.min(...state.resting.map((entry) => entry.remainingMs)) / 1000))
        failures.push(`Search is temporarily rate-limited (${names}); try again in ${seconds}s.`)
      }
    }
    return { provider: null, results: [], failures }
  }
}

/** Several queries' results interleaved, each address once, at most `limit`. */
export function mergeResults(lists: readonly SearchHit[][], limit: number): SearchHit[] {
  const seen = new Set<string>()
  const merged: SearchHit[] = []
  for (let round = 0; merged.length < limit && lists.some((list) => round < list.length); round += 1) {
    for (const list of lists) {
      const entry = list[round]
      if (!entry || seen.has(entry.url)) continue
      seen.add(entry.url)
      merged.push(entry)
      if (merged.length >= limit) break
    }
  }
  return merged
}
