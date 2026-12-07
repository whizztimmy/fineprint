// The maths behind the perps check, for Jupiter Perps on Solana.
//
// Fees and the liquidation rule follow Jupiter's published docs
// (https://docs.jup.ag/user-docs/trade/perps/fees and .../liquidation).
// The result is tested against quotes returned by Jupiter's own API, see perps.test.ts.

import { durationLabel, pct, usd } from './format'
import type { Check } from './quote'

export type PerpSide = 'long' | 'short'

export interface PerpMarket {
  symbol: 'SOL' | 'ETH' | 'BTC'
  name: string
  mint: string
  /** Position size, in USD, that adds one basis point of price impact fee. */
  impactScalarUsd: number
  binance: string
  coinbase: string
}

export const PERP_MARKETS: PerpMarket[] = [
  {
    symbol: 'SOL',
    name: 'Solana',
    mint: 'So11111111111111111111111111111111111111112',
    impactScalarUsd: 375_000,
    binance: 'SOLUSDT',
    coinbase: 'SOL-USD',
  },
  {
    symbol: 'ETH',
    name: 'Ethereum',
    mint: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs',
    impactScalarUsd: 750_000,
    binance: 'ETHUSDT',
    coinbase: 'ETH-USD',
  },
  {
    symbol: 'BTC',
    name: 'Bitcoin',
    mint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh',
    impactScalarUsd: 1_500_000,
    binance: 'BTCUSDT',
    coinbase: 'BTC-USD',
  },
]

/** 0.06% of position size, charged to open and again to close. */
export const BASE_FEE = 0.0006
/** A position is liquidated when what is left of the collateral falls below size / 500. */
export const MAINTENANCE_LEVERAGE = 500
export const MIN_LEVERAGE = 1.1
export const MAX_LEVERAGE = 250
export const MIN_COLLATERAL_USD = 10

export const HOLDS = [
  { id: '4h', hours: 4, label: '4 hours' },
  { id: '1d', hours: 24, label: '1 day' },
  { id: '1w', hours: 168, label: '1 week' },
] as const
export type HoldId = (typeof HOLDS)[number]['id']

export interface PerpInput {
  side: PerpSide
  /** USD the trader puts in. */
  deposit: number
  leverage: number
  /** Current mark price. */
  price: number
  /** Borrow fee per hour, as a fraction of position size. */
  hourlyBorrowRate: number
  holdHours: number
  impactScalarUsd: number
}

export interface PerpQuote extends PerpInput {
  /** Position size in USD. */
  size: number
  /** What is left of the deposit as collateral once the opening fees are taken. */
  collateral: number
  impactBps: number
  openFee: number
  closeFee: number
  borrowPerDay: number
  borrowFee: number
  /** Everything paid to open, hold for the chosen time and close. */
  totalCost: number
  costPct: number
  /** Liquidation price the moment the position opens. */
  liqPrice: number
  /** Liquidation price after the chosen holding time, once borrow fees have eaten into the collateral. */
  liqPriceAfterHold: number
  /** How far the price can move against the position before liquidation, as a fraction. */
  liqDistance: number
  liqDistanceAfterHold: number
  /** How far the price must move in the trader's favour to cover all costs, as a fraction. */
  breakEvenMove: number
  breakEvenPrice: number
}

/** Small distances need the second decimal: 0.74% and 0.66% are very different at 100x. */
export const distancePct = (d: number) => pct(Math.max(0, d), d < 0.02 ? 2 : 1)

export function impactBpsFor(sizeUsd: number, scalarUsd: number): number {
  return Math.max(1, Math.ceil(sizeUsd / scalarUsd))
}

/**
 * Distance to liquidation after `hours` of borrow fees, as a fraction of the entry price.
 * Zero or below means the position is already liquidated.
 */
export function liqDistanceAt(q: Pick<PerpQuote, 'collateral' | 'closeFee' | 'size' | 'hourlyBorrowRate'>, hours: number): number {
  const marginLeft = q.collateral - q.closeFee - q.size * q.hourlyBorrowRate * hours - q.size / MAINTENANCE_LEVERAGE
  return marginLeft / q.size
}

export function quotePerp(input: PerpInput): PerpQuote | null {
  const { side, deposit, leverage, price, hourlyBorrowRate, holdHours, impactScalarUsd } = input
  if (!(deposit > 0) || !(leverage > 0) || !(price > 0)) return null

  // Jupiter does not open deposit x leverage. It shrinks the position by the opening fees first:
  // size = deposit x leverage x (1 - leverage x fee rate), which its quotes confirm from 2x to 250x.
  // The fee rate depends on size through the price impact fee, which moves in whole basis points,
  // so a few passes settle it.
  const sizeAt = (bps: number) => deposit * leverage * Math.max(0, 1 - leverage * (BASE_FEE + bps / 10_000))
  let impactBps = 1
  for (let i = 0; i < 3; i++) impactBps = impactBpsFor(sizeAt(impactBps), impactScalarUsd)
  const feeRate = BASE_FEE + impactBps / 10_000
  const size = sizeAt(impactBps)
  if (!(size > 0)) return null

  const openFee = size * feeRate
  const closeFee = size * feeRate
  const collateral = deposit - openFee
  const borrowPerDay = size * hourlyBorrowRate * 24
  const borrowFee = size * hourlyBorrowRate * holdHours
  const totalCost = openFee + closeFee + borrowFee

  const base = { collateral, closeFee, size, hourlyBorrowRate }
  const liqDistance = liqDistanceAt(base, 0)
  const liqDistanceAfterHold = liqDistanceAt(base, holdHours)
  const dir = side === 'long' ? -1 : 1
  const breakEvenMove = totalCost / size

  return {
    ...input,
    size,
    collateral,
    impactBps,
    openFee,
    closeFee,
    borrowPerDay,
    borrowFee,
    totalCost,
    costPct: totalCost / deposit,
    liqPrice: price * (1 + dir * liqDistance),
    liqPriceAfterHold: price * (1 + dir * liqDistanceAfterHold),
    liqDistance,
    liqDistanceAfterHold,
    breakEvenMove,
    breakEvenPrice: price * (1 - dir * breakEvenMove),
  }
}

export interface Candle {
  /** Open time in milliseconds. */
  t: number
  o: number
  h: number
  l: number
  c: number
}

export interface HistoryResult {
  /** Number of past holding periods replayed. */
  windows: number
  liquidated: number
  ahead: number
  behind: number
  /** Days of price history used. */
  days: number
  /** Middle absolute price move over one holding period, as a fraction. */
  typicalMove: number
}

/**
 * Replays the position over every past holding period in the candles: opened at the start of each
 * hour, held for `holdHours`. Counts how many would have been liquidated on the way, and of the rest
 * how many ended ahead after all costs.
 */
export function replayHistory(q: PerpQuote, candles: Candle[]): HistoryResult | null {
  const hold = Math.round(q.holdHours)
  if (hold < 1 || candles.length < hold + 1) return null
  const long = q.side === 'long'
  let windows = 0
  let liquidated = 0
  let ahead = 0
  const moves: number[] = []

  for (let i = 0; i + hold <= candles.length; i++) {
    const entry = candles[i].o
    if (!(entry > 0)) continue
    windows++
    let dead = false
    for (let k = 0; k < hold; k++) {
      const d = liqDistanceAt(q, k)
      const c = candles[i + k]
      const worst = long ? (entry - c.l) / entry : (c.h - entry) / entry
      if (worst >= d) {
        dead = true
        break
      }
    }
    const exit = candles[i + hold - 1].c
    const move = (exit - entry) / entry
    moves.push(Math.abs(move))
    if (dead) {
      liquidated++
      continue
    }
    const pnl = q.size * (long ? move : -move) - q.totalCost
    if (pnl > 0) ahead++
  }
  if (!windows) return null
  moves.sort((a, b) => a - b)
  return {
    windows,
    liquidated,
    ahead,
    behind: windows - liquidated - ahead,
    days: (candles[candles.length - 1].t - candles[0].t) / 86_400_000 + 1 / 24,
    typicalMove: moves[Math.floor(moves.length / 2)],
  }
}

export interface PoolState {
  /** USD the pool can still lend to this side. */
  available: number
}

export function buildPerpChecks(q: PerpQuote, history: HistoryResult | null, pool: PoolState, symbol: string): Check[] {
  const checks: Check[] = []
  const holdText = HOLDS.find((h) => h.hours === q.holdHours)?.label ?? durationLabel(q.holdHours / 24)
  const dirWord = q.side === 'long' ? 'drop' : 'rise'

  // 1. How likely is it to be wiped out?
  if (q.liqDistanceAfterHold <= 0) {
    checks.push({
      id: 'liq',
      label: 'Liquidation',
      status: 'fail',
      summary: `Fees alone would liquidate this position within ${holdText}, even if the price never moved.`,
    })
  } else if (history) {
    const rate = history.liquidated / history.windows
    const seen = `In the last ${Math.round(history.days)} days that happened in ${pct(rate, rate > 0 && rate < 0.1 ? 1 : 0)} of the ${holdText} periods.`
    checks.push({
      id: 'liq',
      label: 'Liquidation',
      status: rate >= 0.2 ? 'fail' : rate >= 0.05 ? 'warn' : 'pass',
      summary: `A ${distancePct(q.liqDistance)} ${dirWord} in ${symbol} takes your whole ${usd(q.deposit, 0)}. ${seen}`,
    })
  } else {
    checks.push({
      id: 'liq',
      label: 'Liquidation',
      status: q.liqDistance < 0.05 ? 'fail' : q.liqDistance < 0.15 ? 'warn' : 'pass',
      summary: `A ${distancePct(q.liqDistance)} ${dirWord} in ${symbol} takes your whole ${usd(q.deposit, 0)}. Price history could not be loaded to say how often that happens.`,
    })
  }

  // 2. What does getting in and out cost?
  const tradeCost = q.openFee + q.closeFee
  const tradePct = tradeCost / q.deposit
  checks.push({
    id: 'fees',
    label: 'Cost to get in and out',
    status: tradePct > 0.05 ? 'fail' : tradePct > 0.02 ? 'warn' : 'pass',
    summary: `Opening and closing costs ${usd(tradeCost)}, which is ${pct(tradePct)} of the ${usd(q.deposit, 0)} you put in. Leverage multiplies the fee along with the position.`,
  })

  // 3. What does waiting cost?
  const borrowPct = q.borrowFee / q.deposit
  checks.push({
    id: 'borrow',
    label: 'Cost of holding',
    status: borrowPct > 0.05 ? 'fail' : borrowPct > 0.01 ? 'warn' : 'pass',
    summary: `Borrow fees run ${usd(q.borrowPerDay)} a day at the current rate, so ${holdText} costs ${usd(q.borrowFee)} (${pct(borrowPct)} of what you put in). The rate changes every hour.`,
  })

  // 4. How far must the price move before there is any profit?
  const need = `${symbol} has to ${q.side === 'long' ? 'rise' : 'fall'} ${pct(q.breakEvenMove, 2)} before you make anything.`
  if (history) {
    const ratio = q.breakEvenMove / history.typicalMove
    checks.push({
      id: 'breakeven',
      label: 'Move you need',
      status: ratio > 1 ? 'fail' : ratio > 0.5 ? 'warn' : 'pass',
      summary: `${need} Its typical move over ${holdText} has been ${pct(history.typicalMove, 2)}.`,
    })
  } else {
    checks.push({
      id: 'breakeven',
      label: 'Move you need',
      status: q.breakEvenMove > 0.02 ? 'fail' : q.breakEvenMove > 0.005 ? 'warn' : 'pass',
      summary: need,
    })
  }

  // 5. Can the pool take it?
  if (q.deposit < MIN_COLLATERAL_USD) {
    checks.push({
      id: 'size',
      label: 'Position size',
      status: 'fail',
      summary: `Jupiter's minimum collateral is ${usd(MIN_COLLATERAL_USD, 0)}.`,
    })
  } else if (pool.available > 0 && q.size > pool.available) {
    checks.push({
      id: 'size',
      label: 'Position size',
      status: 'fail',
      summary: `The pool can only lend ${usd(pool.available, 0)} to ${q.side}s right now, less than this ${usd(q.size, 0)} position.`,
    })
  } else if (q.impactBps > 10) {
    checks.push({
      id: 'size',
      label: 'Position size',
      status: 'warn',
      summary: `A position this large pays an extra ${pct(q.impactBps / 10_000, 2)} price impact fee each way.`,
    })
  } else {
    checks.push({
      id: 'size',
      label: 'Position size',
      status: 'pass',
      summary: `The pool can take a ${usd(q.size, 0)} position with the minimum price impact fee.`,
    })
  }

  return checks
}
