import { describe, expect, it } from 'vitest'
import {
  buildPerpChecks,
  impactBpsFor,
  liqDistanceAt,
  quotePerp,
  replayHistory,
  type Candle,
  type PerpInput,
} from './perps'

const SOL_SCALAR = 375_000

// Quotes returned by Jupiter's own perps API on 7 December 2026 for $100 of USDC at 10x on SOL,
// mark price $60.12. Nothing was signed; the API returns a quote before any wallet is involved.
const JUPITER = {
  price: 60.12,
  long: { liquidationPriceUsd: 54.27, positionSizeUsd: 991.88, openFeeUsd: 0.5951, priceImpactFeeUsd: 0.0992 },
  short: { liquidationPriceUsd: 65.97, positionSizeUsd: 992.87, openFeeUsd: 0.5957, priceImpactFeeUsd: 0.0993 },
}

const base: PerpInput = {
  side: 'long',
  deposit: 100,
  leverage: 10,
  price: JUPITER.price,
  hourlyBorrowRate: 0.000014,
  holdHours: 24,
  impactScalarUsd: SOL_SCALAR,
}

describe('quotePerp against Jupiter', () => {
  it('matches the liquidation price of a long to the cent', () => {
    const q = quotePerp(base)!
    expect(q.liqPrice).toBeCloseTo(JUPITER.long.liquidationPriceUsd, 2)
  })

  it('matches the liquidation price of a short to the cent', () => {
    const q = quotePerp({ ...base, side: 'short' })!
    expect(q.liqPrice).toBeCloseTo(JUPITER.short.liquidationPriceUsd, 2)
  })

  it('matches the position size and opening fees within a fifth of a percent', () => {
    const q = quotePerp({ ...base, side: 'short' })!
    const j = JUPITER.short
    expect(Math.abs(q.size - j.positionSizeUsd) / j.positionSizeUsd).toBeLessThan(0.002)
    expect(Math.abs(q.openFee - (j.openFeeUsd + j.priceImpactFeeUsd))).toBeLessThan(0.002)
    expect(q.impactBps).toBe(1)
  })
})

// More quotes from the same API, same day, across the leverage range. Each row is what Jupiter
// returned: entry price, position size and liquidation price. Longs were funded with USDC, which
// Jupiter swaps into the asset first, so their size comes out about 0.2% lower than this model's.
const ACROSS: { name: string; scalar: number; side: 'long' | 'short'; deposit: number; leverage: number; entry: number; size: number; liq: number }[] = [
  { name: 'SOL 2x short', scalar: 375_000, side: 'short', deposit: 100, leverage: 2, entry: 60.31, size: 199.7, liq: 90.3 },
  { name: 'SOL 50x long, $2,500', scalar: 375_000, side: 'long', deposit: 2500, leverage: 50, entry: 60.31, size: 120491.99, liq: 59.26 },
  { name: 'BTC 100x short', scalar: 1_500_000, side: 'short', deposit: 100, leverage: 100, entry: 47493.3, size: 9299.06, liq: 47842.5 },
  { name: 'BTC 100x long', scalar: 1_500_000, side: 'long', deposit: 100, leverage: 100, entry: 47493.3, size: 9277.47, liq: 47144.09 },
  { name: 'SOL 250x long', scalar: 375_000, side: 'long', deposit: 100, leverage: 250, entry: 60.31, size: 20602.34, liq: 60.22 },
]

describe('quotePerp against Jupiter across leverage', () => {
  for (const row of ACROSS) {
    it(`matches ${row.name}`, () => {
      const q = quotePerp({ ...base, side: row.side, deposit: row.deposit, leverage: row.leverage, price: row.entry, impactScalarUsd: row.scalar })!
      expect(Math.abs(q.size - row.size) / row.size).toBeLessThan(0.003)
      // Liquidation price within two hundredths of a percent of the entry price.
      expect(Math.abs(q.liqPrice - row.liq) / row.entry).toBeLessThan(0.0002)
    })
  }
})

describe('quotePerp', () => {
  it('shrinks the position by the opening fees before applying leverage', () => {
    const q = quotePerp(base)!
    expect(q.size).toBeLessThan(base.deposit * base.leverage)
    expect(q.size).toBeCloseTo(1000 * (1 - 10 * 0.0007), 9)
    expect(q.collateral).toBeCloseTo(base.deposit - q.openFee, 9)
  })

  it('charges more price impact on larger positions, in whole basis points', () => {
    expect(impactBpsFor(1_000, SOL_SCALAR)).toBe(1)
    expect(impactBpsFor(375_001, SOL_SCALAR)).toBe(2)
    const q = quotePerp({ ...base, deposit: 100_000, leverage: 20 })!
    expect(q.impactBps).toBe(impactBpsFor(q.size, SOL_SCALAR))
    expect(q.impactBps).toBeGreaterThan(1)
  })

  it('puts liquidation closer at higher leverage', () => {
    const low = quotePerp({ ...base, leverage: 2 })!
    const high = quotePerp({ ...base, leverage: 50 })!
    expect(low.liqDistance).toBeGreaterThan(0.45)
    expect(high.liqDistance).toBeLessThan(0.02)
    expect(high.liqPrice).toBeGreaterThan(low.liqPrice)
  })

  it('moves the liquidation price towards the entry as borrow fees add up', () => {
    const q = quotePerp({ ...base, holdHours: 168 })!
    expect(q.liqPriceAfterHold).toBeGreaterThan(q.liqPrice)
    expect(q.borrowFee).toBeCloseTo(q.size * 0.000014 * 168, 9)
    expect(q.liqDistance - q.liqDistanceAfterHold).toBeCloseTo(0.000014 * 168, 9)
  })

  it('needs the price to move by total cost over size to break even', () => {
    const long = quotePerp(base)!
    const short = quotePerp({ ...base, side: 'short' })!
    expect(long.breakEvenPrice).toBeGreaterThan(base.price)
    expect(short.breakEvenPrice).toBeLessThan(base.price)
    expect(long.breakEvenMove).toBeCloseTo(long.totalCost / long.size, 12)
  })

  it('returns nothing for an empty ticket', () => {
    expect(quotePerp({ ...base, deposit: 0 })).toBeNull()
    expect(quotePerp({ ...base, price: 0 })).toBeNull()
  })
})

const flat = (n: number, price = 100): Candle[] =>
  Array.from({ length: n }, (_, i) => ({ t: i * 3_600_000, o: price, h: price, l: price, c: price }))

describe('replayHistory', () => {
  const q = quotePerp({ ...base, price: 100, holdHours: 4 })!

  it('never liquidates on a flat price, and ends behind because of fees', () => {
    const r = replayHistory(q, flat(48))!
    expect(r.windows).toBe(45)
    expect(r.liquidated).toBe(0)
    expect(r.ahead).toBe(0)
    expect(r.behind).toBe(45)
  })

  it('liquidates a long on a wick below the liquidation price, even if the price recovers', () => {
    const candles = flat(8)
    candles[2] = { ...candles[2], l: 100 * (1 - q.liqDistance) - 0.5 }
    const r = replayHistory(q, candles)!
    // Periods starting at hours 0, 1 and 2 include the wick; those starting at 3 and 4 do not.
    expect(r.windows).toBe(5)
    expect(r.liquidated).toBe(3)
  })

  it('does not liquidate a short on the same downward wick', () => {
    const short = quotePerp({ ...base, side: 'short', price: 100, holdHours: 4 })!
    const candles = flat(8)
    candles[2] = { ...candles[2], l: 80 }
    expect(replayHistory(short, candles)!.liquidated).toBe(0)
  })

  it('counts a period as ahead only when the move beats the costs', () => {
    const rising: Candle[] = Array.from({ length: 12 }, (_, i) => {
      const o = 100 * 1.01 ** i
      return { t: i * 3_600_000, o, h: o * 1.01, l: o, c: o * 1.01 }
    })
    const r = replayHistory(q, rising)!
    expect(r.ahead).toBe(r.windows)
    expect(r.typicalMove).toBeGreaterThan(0.04)
  })

  it('needs more history than one holding period', () => {
    expect(replayHistory(q, flat(3))).toBeNull()
  })
})

describe('buildPerpChecks', () => {
  const pool = { available: 10_000_000 }

  it('fails liquidation when history wiped the position out often', () => {
    const q = quotePerp({ ...base, leverage: 50 })!
    const checks = buildPerpChecks(q, { windows: 100, liquidated: 40, ahead: 30, behind: 30, days: 41, typicalMove: 0.02 }, pool, 'SOL')
    expect(checks.find((c) => c.id === 'liq')!.status).toBe('fail')
  })

  it('passes liquidation when history never came close', () => {
    const q = quotePerp({ ...base, leverage: 2 })!
    const checks = buildPerpChecks(q, { windows: 100, liquidated: 0, ahead: 50, behind: 50, days: 41, typicalMove: 0.02 }, pool, 'SOL')
    expect(checks.find((c) => c.id === 'liq')!.status).toBe('pass')
  })

  it('fails when borrow fees alone would liquidate the position', () => {
    const q = quotePerp({ ...base, leverage: 200, holdHours: 168, hourlyBorrowRate: 0.0001 })!
    expect(liqDistanceAt(q, 168)).toBeLessThan(0)
    const checks = buildPerpChecks(q, null, pool, 'SOL')
    expect(checks.find((c) => c.id === 'liq')!.status).toBe('fail')
  })

  it('warns that fees scale with leverage', () => {
    const q = quotePerp({ ...base, leverage: 100 })!
    expect(buildPerpChecks(q, null, pool, 'SOL').find((c) => c.id === 'fees')!.status).toBe('fail')
  })

  it('fails below the minimum collateral and above what the pool can lend', () => {
    const small = quotePerp({ ...base, deposit: 5 })!
    expect(buildPerpChecks(small, null, pool, 'SOL').find((c) => c.id === 'size')!.status).toBe('fail')
    const huge = quotePerp({ ...base, deposit: 1_000_000, leverage: 50 })!
    expect(buildPerpChecks(huge, null, pool, 'SOL').find((c) => c.id === 'size')!.status).toBe('fail')
  })
})
