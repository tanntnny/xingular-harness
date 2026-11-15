// Counts as a person reads them in a row: whole numbers below a thousand, then K, M and B with
// one decimal that is dropped when it is zero.
export function compactCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  const whole = Math.floor(value)
  if (whole < 1000) return String(whole)
  const [divisor, suffix] = whole < 1_000_000 ? [1000, 'K'] : whole < 1_000_000_000 ? [1_000_000, 'M'] : [1_000_000_000, 'B']
  return `${(whole / divisor).toFixed(1).replace(/\.0$/, '')}${suffix}`
}
