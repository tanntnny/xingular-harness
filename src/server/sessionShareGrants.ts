import { randomBytes, timingSafeEqual } from 'node:crypto'

import { HarnessError } from '../core/errors'

interface Grant {
  sessionId: string
  token: Buffer
}

/** In-memory credentials for explicitly shared sessions; restarting the harness revokes them. */
export class SessionShareGrants {
  private readonly grants = new Map<string, Grant>()

  issue(sessionId: string): { id: string; token: string } {
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 256) throw new HarnessError('invalid_request', 'A valid session is required.')
    if (this.grants.size >= 1000) throw new HarnessError('invalid_request', 'Too many session sharing grants.')
    const id = randomBytes(16).toString('hex')
    const token = randomBytes(32)
    this.grants.set(id, { sessionId, token })
    return { id, token: token.toString('hex') }
  }

  authorize(id: string, token: string): string | null {
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return null
    const grant = this.grants.get(id)
    if (!grant || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null
    const supplied = Buffer.from(token, 'hex')
    return timingSafeEqual(grant.token, supplied) ? grant.sessionId : null
  }

  revoke(id: string): boolean {
    return this.grants.delete(id)
  }
}
