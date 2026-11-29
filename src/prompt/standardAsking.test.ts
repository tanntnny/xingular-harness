import { describe, expect, it } from 'vitest'

import { ASK_IN_REPLY, ASK_WITH_TOOL, AUTONOMY, autonomyFor } from './standard'

// A normal turn has no ask_user. Told to "ask with ask_user", a model implementing a plan that said
// "build the one you pick" decided for the person, "because this run has no question tool".
describe('autonomyFor asking', () => {
  it('names ask_user only when the run has it', () => {
    expect(AUTONOMY).toContain(ASK_WITH_TOOL)
    expect(autonomyFor(['ask_user'])).toContain(ASK_WITH_TOOL)
    const normal = autonomyFor(['read', 'bash'])
    expect(normal).not.toContain('ask_user')
    expect(normal).toContain(ASK_IN_REPLY)
  })
})
