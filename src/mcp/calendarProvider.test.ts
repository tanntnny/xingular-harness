import { describe, expect, it, vi } from 'vitest'
import { memorySecretStore } from '../accounts/secrets'
import { CalendarAdapter, type CalendarProvider } from './calendarProvider'

describe.each(['google', 'outlook'] as CalendarProvider[])('%s calendar adapter', (provider) => {
  const base = provider === 'google' ? 'https://www.googleapis.com/calendar/v3' : 'https://graph.microsoft.com/v1.0'
  const calendar = provider === 'google' ? '/calendars/a%2Fb' : '/me/calendars/a%2Fb'
  function fixture(approval = true) {
    const secrets = memorySecretStore({ 'calendar/token': 'private-token' })
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ id: 'event-1' }), { status: 200 }))
    const approveMutation = vi.fn().mockResolvedValue(approval)
    return { secrets, fetcher, approveMutation, adapter: new CalendarAdapter({ provider, secrets, accessTokenKey: 'calendar/token', fetch: fetcher, approveMutation }) }
  }

  it('uses the secret store for calendar and event reads without asking for mutation approval', async () => {
    const { adapter, fetcher, approveMutation } = fixture()
    await adapter.listCalendars()
    await adapter.listEvents('a/b')
    await adapter.getEvent('a/b', 'e/?')
    expect(fetcher.mock.calls.map(call => call[0])).toEqual([
      `${base}${provider === 'google' ? '/users/me/calendarList' : '/me/calendars'}`,
      `${base}${calendar}/events`, `${base}${calendar}/events/e%2F%3F`
    ])
    expect(fetcher.mock.calls[0][1]).toMatchObject({ headers: { Authorization: 'Bearer private-token' }, redirect: 'error' })
    expect(approveMutation).not.toHaveBeenCalled()
  })

  it.each(['create', 'update', 'delete'] as const)('asks for each %s and sends the approved request once', async (operation) => {
    const { adapter, fetcher, approveMutation } = fixture()
    const action = { operation, calendarId: 'a/b', ...(operation === 'create' ? {} : { eventId: 'event-1' }), ...(operation === 'delete' ? {} : { body: { subject: 'Meeting' } }) }
    await adapter.mutate(action)
    expect(approveMutation).toHaveBeenCalledWith({ provider, ...action })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][0]).toBe(`${base}${calendar}/events${operation === 'create' ? '' : '/event-1'}`)
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: operation === 'create' ? 'POST' : operation === 'update' ? 'PATCH' : 'DELETE' })
  })

  it('fails closed on denial and on approval errors', async () => {
    const { adapter, fetcher, approveMutation } = fixture(false)
    const action = { operation: 'delete' as const, calendarId: 'a/b', eventId: 'event-1' }
    await expect(adapter.mutate(action)).rejects.toThrow('not approved')
    approveMutation.mockRejectedValueOnce(new Error('controller unavailable'))
    await expect(adapter.mutate(action)).rejects.toThrow('controller unavailable')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('sends the snapshot shown for approval even if the input changes while waiting', async () => {
    const secrets = memorySecretStore({ token: 'token' })
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'))
    const body = { subject: 'Before' }
    const adapter = new CalendarAdapter({ provider, secrets, accessTokenKey: 'token', fetch: fetcher, approveMutation: async () => { body.subject = 'After'; return true } })
    await adapter.mutate({ operation: 'create', calendarId: 'a', body })
    expect(fetcher.mock.calls[0][1]?.body).toBe('{"subject":"Before"}')
  })

  it('does not leak credentials or provider error bodies, and does not retry mutations', async () => {
    const { adapter, fetcher } = fixture()
    fetcher.mockResolvedValueOnce(new Response('private-token', { status: 403 }))
    await expect(adapter.mutate({ operation: 'delete', calendarId: 'a', eventId: 'e' })).rejects.toThrow('HTTP 403')
    expect(fetcher).toHaveBeenCalledTimes(1)
    fetcher.mockRejectedValueOnce(new Error('private-token'))
    await expect(adapter.listCalendars()).rejects.toThrow('Calendar request failed')
  })
})
