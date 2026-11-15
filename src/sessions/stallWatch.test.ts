import { describe, expect, it } from 'vitest'

import { MONITOR_STALL_GRACE_MS, REPLY_STALL_MS, TOOL_STALL_MS, replyStalled, waitingOnMonitors } from './stallWatch'

const now = 1_000_000_000

describe('reply stall watch', () => {
  it('waits out the reply window before calling silence a stall', () => {
    expect(replyStalled({ now, progressAt: now - REPLY_STALL_MS + 1, runningTools: [] })).toBe(false)
    expect(replyStalled({ now, progressAt: now - REPLY_STALL_MS, runningTools: [] })).toBe(true)
  })

  it('gives a running tool the longer window, counted from the oldest one', () => {
    expect(replyStalled({ now, progressAt: now - REPLY_STALL_MS * 2, runningTools: [now - TOOL_STALL_MS + 1] })).toBe(false)
    expect(replyStalled({ now, progressAt: 0, runningTools: [now - TOOL_STALL_MS, now - 1_000] })).toBe(true)
  })

  it('says nothing when the clock is unusable', () => {
    expect(replyStalled({ now: Number.NaN, progressAt: 0, runningTools: [] })).toBe(false)
  })
})

describe('a reply parked on a monitor', () => {
  it('pauses the tool window only for monitor waits whose own deadline has not passed', () => {
    const deadline = now + 60_000
    expect(waitingOnMonitors(now, ['monitor'], [deadline])).toBe(true)
    expect(waitingOnMonitors(now, ['monitor_wait'], [deadline])).toBe(true)
    // Another running tool is real work and keeps its own window.
    expect(waitingOnMonitors(now, ['monitor_wait', 'bash'], [deadline])).toBe(false)
    expect(waitingOnMonitors(now, [], [deadline])).toBe(false)
    expect(waitingOnMonitors(now, ['monitor_wait'], [])).toBe(false)
  })

  it('never pauses it for ever: the deadline plus a grace ends the exemption', () => {
    const deadline = now - MONITOR_STALL_GRACE_MS + 1
    expect(waitingOnMonitors(now, ['monitor_wait'], [deadline])).toBe(true)
    expect(waitingOnMonitors(now, ['monitor_wait'], [deadline - 2])).toBe(false)
  })
})
