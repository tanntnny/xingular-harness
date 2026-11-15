import { describe, expect, it } from 'vitest'

import { SessionShareGrants } from './sessionShareGrants'

describe('session sharing grants', () => {
  it('authenticates only the issued credential and revokes it independently', () => {
    const grants = new SessionShareGrants()
    const first = grants.issue('session-a')
    const second = grants.issue('session-b')
    expect(grants.authorize(first.id, first.token)).toBe('session-a')
    expect(grants.authorize(first.id, second.token)).toBeNull()
    expect(grants.authorize(first.id, `${first.token}00`)).toBeNull()
    expect(grants.authorize(first.id, 'not-hex')).toBeNull()
    expect(grants.revoke(first.id)).toBe(true)
    expect(grants.authorize(first.id, first.token)).toBeNull()
    expect(grants.authorize(second.id, second.token)).toBe('session-b')
  })
})
