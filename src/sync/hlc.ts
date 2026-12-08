// Hybrid Logical Clock (HLC) for causal ordering across devices without requiring tight wall-clock sync.
export interface HlcStamp {
  ms: number
  counter: number
  deviceId: string
}

const MAX_COUNTER = 0xffff

export function formatHlc(stamp: HlcStamp): string {
  const ms = String(Math.max(0, Math.floor(stamp.ms))).padStart(15, '0')
  const counter = stamp.counter.toString(16).padStart(4, '0')
  return `${ms}-${counter}-${stamp.deviceId}`
}

export function parseHlc(value: string): HlcStamp | null {
  const first = value.indexOf('-')
  const second = first >= 0 ? value.indexOf('-', first + 1) : -1
  if (first <= 0 || second <= first + 1 || second >= value.length - 1) return null
  const ms = Number(value.slice(0, first))
  const counter = Number.parseInt(value.slice(first + 1, second), 16)
  const deviceId = value.slice(second + 1)
  if (!Number.isSafeInteger(ms) || ms < 0 || !Number.isSafeInteger(counter) || counter < 0 || !deviceId) return null
  return { ms, counter, deviceId }
}

export function compareHlc(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

export class HlcClock {
  private lastMs = 0
  private counter = 0

  constructor(private readonly deviceId: string, private readonly now: () => number = Date.now) {}

  tick(): string {
    const physical = Math.max(0, Math.floor(this.now()))
    if (physical > this.lastMs) {
      this.lastMs = physical
      this.counter = 0
    } else {
      this.counter = Math.min(MAX_COUNTER, this.counter + 1)
    }
    return formatHlc({ ms: this.lastMs, counter: this.counter, deviceId: this.deviceId })
  }

  receive(remote: string): string {
    const parsed = parseHlc(remote)
    if (!parsed) return this.tick()
    const physical = Math.max(0, Math.floor(this.now()))
    const nextMs = Math.max(physical, this.lastMs, parsed.ms)
    if (nextMs === this.lastMs && nextMs === parsed.ms) {
      this.counter = Math.min(MAX_COUNTER, Math.max(this.counter, parsed.counter) + 1)
    } else if (nextMs === this.lastMs) {
      this.counter = Math.min(MAX_COUNTER, this.counter + 1)
    } else if (nextMs === parsed.ms) {
      this.counter = Math.min(MAX_COUNTER, parsed.counter + 1)
    } else {
      this.counter = 0
    }
    this.lastMs = nextMs
    return formatHlc({ ms: this.lastMs, counter: this.counter, deviceId: this.deviceId })
  }
}
