// The one blue every agent-presence effect draws with: the in-page overlay, the desktop overlay and
// the terminal's glow. Hosts with their own tokens (the App's `--accent`) use the same 600 step.
export const PRESENCE_BLUE = {
  900: '#1e3a8a',
  700: '#1d4ed8',
  600: '#2563eb',
  500: '#3b82f6',
  400: '#60a5fa',
  300: '#93c5fd',
  100: '#dbeafe'
} as const

/** `#rrggbb` with an alpha, as `rgba()`, for glows. */
export function presenceRgba(hex: string, alpha: number): string {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/iu.exec(hex)
  if (!match) return hex
  const [r, g, b] = match.slice(1).map((part) => Number.parseInt(part, 16))
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`
}
