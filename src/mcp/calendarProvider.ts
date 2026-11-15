// Direct calendar API transport. This module is not registered as a tool: a host must supply
// an interactive, non-rememberable approval callback before exposing mutations to a run.
import type { SecretStore } from '../accounts/secrets'

export type CalendarProvider = 'google' | 'outlook'
export type CalendarMutation = {
  provider: CalendarProvider
  operation: 'create' | 'update' | 'delete'
  calendarId: string
  eventId?: string
  body?: Record<string, unknown>
}

export interface CalendarProviderOptions {
  provider: CalendarProvider
  secrets: SecretStore
  accessTokenKey: string
  /** Must ask the person for this exact action, with no standing or global approval. */
  approveMutation: (action: Readonly<CalendarMutation>) => Promise<boolean>
  fetch?: typeof fetch
}

const bases: Record<CalendarProvider, string> = {
  google: 'https://www.googleapis.com/calendar/v3',
  outlook: 'https://graph.microsoft.com/v1.0'
}

function segment(value: string): string {
  if (!value || value === '.' || value === '..') throw new Error('A valid calendar or event ID is required.')
  return encodeURIComponent(value)
}

export class CalendarAdapter {
  private readonly fetcher: typeof fetch
  constructor(private readonly options: CalendarProviderOptions) {
    this.fetcher = options.fetch ?? fetch
  }

  private calendarPath(calendarId: string): string {
    const id = segment(calendarId)
    return this.options.provider === 'google' ? `/calendars/${id}` : `/me/calendars/${id}`
  }

  private async request(path: string, method = 'GET', body?: string): Promise<unknown> {
    const token = await this.options.secrets.get(this.options.accessTokenKey)
    if (!token) throw new Error('Calendar sign-in is required.')
    let response: Response
    try {
      response = await this.fetcher(`${bases[this.options.provider]}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body })
      })
    } catch {
      throw new Error('Calendar request failed; the outcome of a mutation may be unknown.')
    }
    if (!response.ok) throw new Error(`Calendar provider returned HTTP ${response.status}.`)
    if (response.status === 204) return null
    const length = Number(response.headers.get('content-length'))
    if (length > 2_000_000) throw new Error('Calendar response is too large.')
    const reader = response.body?.getReader()
    if (!reader) throw new Error('Calendar provider returned an empty response.')
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        size += part.value.byteLength
        if (size > 2_000_000) { await reader.cancel(); throw new Error('Calendar response is too large.') }
        chunks.push(part.value)
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    } catch {
      throw new Error('Calendar provider returned an invalid or oversized response.')
    }
  }

  listCalendars(): Promise<unknown> {
    return this.request(this.options.provider === 'google' ? '/users/me/calendarList' : '/me/calendars')
  }

  listEvents(calendarId: string): Promise<unknown> {
    return this.request(`${this.calendarPath(calendarId)}/events`)
  }

  getEvent(calendarId: string, eventId: string): Promise<unknown> {
    return this.request(`${this.calendarPath(calendarId)}/events/${segment(eventId)}`)
  }

  async mutate(action: Omit<CalendarMutation, 'provider'>): Promise<unknown> {
    if (!['create', 'update', 'delete'].includes(action.operation)) throw new Error('Invalid calendar operation.')
    const path = `${this.calendarPath(action.calendarId)}/events${action.operation === 'create' ? '' : `/${segment(action.eventId ?? '')}`}`
    if (action.operation !== 'delete' && (!action.body || Array.isArray(action.body) || typeof action.body !== 'object')) throw new Error('An event body is required.')
    // Snapshot before showing the approval; caller mutations during the wait cannot alter the request.
    const body = action.operation === 'delete' ? undefined : JSON.stringify(action.body)
    const details: CalendarMutation = {
      provider: this.options.provider, operation: action.operation, calendarId: action.calendarId,
      ...(action.operation === 'create' ? {} : { eventId: action.eventId }),
      ...(body === undefined ? {} : { body: JSON.parse(body) as Record<string, unknown> })
    }
    if (await this.options.approveMutation(details) !== true) throw new Error('Calendar mutation was not approved.')
    return this.request(path, action.operation === 'create' ? 'POST' : action.operation === 'update' ? 'PATCH' : 'DELETE', body)
  }
}
