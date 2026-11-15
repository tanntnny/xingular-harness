import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RemoteSessionPort } from '../remote/service'
import type { RunEvent } from '../sessions/contracts'
import { MAX_FOLLOW_UP_CONTEXT_CHARS } from '../sessions/live'
import { SessionSharing } from './sessionSharing'

const services: SessionSharing[] = []
afterEach(async () => { await Promise.all(services.splice(0).map((service) => service.close())) })

function setup(requests: Record<string, unknown>[] = [{ requestId: 'q', type: 'approval', action: 'complete action', secret: 'hidden' }], history: RunEvent[] = []) {
  const live = new Set(['a', 'b'])
  let end: (id: string) => void = () => {}
  const listeners = new Map<string, (event: RunEvent) => void>()
  const send = vi.fn(async (text: string) => ({ runId: text }))
  const control = vi.fn(async (method: string, params: Record<string, unknown>) => method === 'terminal.pending.wait' ? { revision: 1, requests } : params)
  const close = vi.fn()
  const service = new SessionSharing({
    live: (id) => live.has(id),
    onEnd: (listener) => { end = listener; return () => {} },
    makePort: (sessionId): RemoteSessionPort => ({
      sessionId, title: () => sessionId, state: () => ({ ready: true, active: false }),
      history: () => history, send, control, close,
      listen: (listener) => { listeners.set(sessionId, listener); return () => { listeners.delete(sessionId) } }
    })
  })
  services.push(service)
  return { service, live, end: (id: string) => { live.delete(id); end(id) }, listeners, send, control, close }
}

async function call(grant: { id: string; token: string; url: string }, method: string, params: object = {}, extra: Record<string, string> = {}) {
  return fetch(grant.url, { method: 'POST', headers: { 'x-session-grant': grant.id, authorization: `Bearer ${grant.token}`, ...extra }, body: JSON.stringify({ method, params }) })
}

describe('local session sharing', () => {
  it('refuses to resolve decisions whose details were truncated or omitted', async () => {
    const { service, control } = setup([
      { requestId: 'long', type: 'approval', action: 'x'.repeat(64_001) },
      { requestId: 'question', type: 'question', options: Array.from({ length: 13 }, (_, i) => ({ label: `choice ${i}` })) }
    ])
    const grant = await service.grant('a')
    const pending = await (await call(grant, 'pending')).json() as { result: { requests: Array<{ reviewable: boolean }> } }
    expect(pending.result.requests.map((request) => request.reviewable)).toEqual([false, false])
    expect((await call(grant, 'approve', { requestId: 'long', decision: 'approved' })).status).toBe(400)
    expect((await call(grant, 'answer', { requestId: 'question', answer: { selected: ['choice 0'] } })).status).toBe(400)
    expect(control.mock.calls.some(([method]) => method === 'terminal.approve' || method === 'terminal.answer')).toBe(false)
  })

  it('preserves unfinished streamed text in a snapshot and bounds retained events', async () => {
    const history = [{ type: 'message.delta', runId: 'r', payload: { messageId: 'm', text: 'already streamed' } } as RunEvent]
    const { service, listeners } = setup(undefined, history)
    const grant = await service.grant('a')
    const snapshot = await (await call(grant, 'snapshot')).json() as any
    expect(snapshot.result.events).toMatchObject([{ kind: 'delta', text: 'already streamed' }])
    for (let i = 0; i < 6; i++) listeners.get('a')!({ type: 'message.delta', runId: 'r', payload: { messageId: 'm', text: 'x'.repeat(900_000) } } as RunEvent)
    const events = await (await call(grant, 'events', { cursor: 0 })).json() as any
    expect(events.result.truncated).toBe(true)
    expect(events.result.events.length).toBeLessThan(6)
  })

  it('forwards a follow-up context note to the live session and bounds it', async () => {
    const { service, send } = setup()
    const grant = await service.grant('a')
    expect((await call(grant, 'send', { text: 'hello' })).status).toBe(200)
    expect(send).toHaveBeenCalledWith('hello')
    expect((await call(grant, 'send', { text: 'and this', context: 'The header uses the shared button.' })).status).toBe(200)
    expect(send).toHaveBeenLastCalledWith('and this', 'The header uses the shared button.')
    // The same bounds hold here: a long note, a non-text note and a command are all refused.
    const tooLong = await call(grant, 'send', { text: 'and this', context: 'x'.repeat(MAX_FOLLOW_UP_CONTEXT_CHARS + 1) })
    expect(tooLong.status).toBe(400)
    expect(await tooLong.json()).toEqual({ error: 'invalid_request' })
    expect((await call(grant, 'send', { text: 'and this', context: { note: 'x' } })).status).toBe(400)
    expect((await call(grant, 'send', { text: '/command', context: 'a note' })).status).toBe(400)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('authenticates and confines calls to one live session; revocation and end close access', async () => {
    const { service, end, listeners, send, control, close } = setup()
    await expect(service.grant('missing')).rejects.toMatchObject({ code: 'not_found' })
    const a = await service.grant('a')
    const b = await service.grant('b')
    expect(new URL(a.url).hostname).toBe('127.0.0.1')
    expect((await call({ ...a, token: b.token }, 'snapshot')).status).toBe(401)
    expect((await call(a, 'snapshot', {}, { origin: 'http://evil.test' })).status).toBe(403)
    const snap = await (await call(a, 'snapshot')).json() as any
    expect(snap.result.title).toBe('a')
    expect(snap.result.pending[0]).toMatchObject({ action: 'complete action' })
    expect(snap.result.pending[0].secret).toBeUndefined()
    listeners.get('a')!({ type: 'message.delta', runId: 'r', payload: { messageId: 'm', text: 'hello' } } as RunEvent)
    const events = await (await call(a, 'events', { cursor: snap.result.cursor })).json() as any
    expect(events.result.events[0].event.text).toBe('hello')
    expect((await (await call(b, 'events', { cursor: 0 })).json() as any).result.events).toEqual([])
    expect((await call(a, 'send', { text: '/command' })).status).toBe(400)
    expect((await call(a, 'send', { text: 'hello' })).status).toBe(200)
    expect(send).toHaveBeenCalledWith('hello')
    await call(a, 'approve', { requestId: 'q', decision: 'approved', alwaysAllow: true })
    expect(control).toHaveBeenCalledWith('terminal.approve', { requestId: 'q', decision: 'approved', alwaysAllow: false })
    expect((await call(a, 'daemon.stop')).status).toBe(404)
    expect(service.stop(a.id)).toEqual({ stopped: true })
    expect((await call(a, 'snapshot')).status).toBe(401)
    expect((await call(b, 'snapshot')).status).toBe(200)
    end('b')
    expect((await call(b, 'snapshot')).status).toBe(401)
    expect(close).toHaveBeenCalledTimes(2)
  })
})
