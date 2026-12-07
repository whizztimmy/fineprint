export function usd(n: number, digits = 2): string {
  const sign = n < 0 ? '-' : ''
  return (
    sign +
    '$' +
    Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  )
}

export function signedUsd(n: number): string {
  return (n >= 0 ? '+' : '-') + usd(Math.abs(n))
}

export function compactUsd(n: number): string {
  if (!isFinite(n) || n <= 0) return '$0'
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(1) + 'B'
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M'
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K'
  return '$' + n.toFixed(0)
}

/** API amounts are in micro USD: 1,000,000 = $1. */
export const microToUsd = (v: string | number | null | undefined) => Number(v ?? 0) / 1e6

export function pct(n: number, digits = 1): string {
  return (n * 100).toFixed(digits) + '%'
}

export function signedPct(n: number, digits = 1): string {
  return (n >= 0 ? '+' : '-') + (Math.abs(n) * 100).toFixed(digits) + '%'
}

export function cents(p: number): string {
  const c = p * 100
  return (c < 10 || c > 90 ? c.toFixed(1) : c.toFixed(1)).replace(/\.0$/, '') + '¢'
}

export function num(n: number, digits = 1): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits })
}

export function dateLabel(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function durationLabel(days: number): string {
  if (days <= 0) return 'closing now'
  if (days < 1 / 24) return Math.max(1, Math.round(days * 1440)) + ' min'
  if (days < 1) return Math.round(days * 24) + ' hr'
  if (days < 60) return Math.round(days) + (Math.round(days) === 1 ? ' day' : ' days')
  if (days < 730) return Math.round(days / 30.4) + ' months'
  return (days / 365).toFixed(1) + ' years'
}

export function annualizedLabel(a: number): string {
  if (a >= 10) return 'over 1,000%'
  return pct(a, a >= 1 ? 0 : 1)
}
