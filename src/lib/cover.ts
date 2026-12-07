// Liquidation cover: pairing a perp with a prediction market contract that pays if the price
// touches a level on the way to the perp's liquidation price.
//
// Jupiter Predict lists "What price will Bitcoin hit ...?" markets by day, week and month. Each
// outcome ("↓ 44,000", "↑ 52,000") pays $1 per contract the moment any Binance one minute candle
// touches that price. A perp is liquidated the same way, on one touch, so the two can be matched.

import type { Book } from '../api'
import type { PerpSide } from './perps'
import { quoteBuy } from './quote'

export interface CoverEvent {
  eventId: string
  title: string
  /** When the market's window ends, in milliseconds. */
  closeMs: number
}

export interface CoverMarket {
  marketId: string
  /** "down" pays if the price falls to the strike, "up" if it rises to it. */
  dir: 'down' | 'up'
  strike: number
  /** Price of a Yes contract in dollars, 0 to 1. Also the market's own odds of a touch. */
  yesPrice: number
}

const TITLE_RE = /^What price will (Bitcoin|Ethereum|Solana) hit\b/i

export function isTouchEvent(title: string, assetName: string): boolean {
  const m = TITLE_RE.exec(title)
  return !!m && m[1].toLowerCase() === assetName.toLowerCase()
}

/** Reads an outcome label such as "↓ 46,000" or "↑ 1,700". */
export function parseStrike(label: string): { dir: 'down' | 'up'; strike: number } | null {
  const m = /^\s*([↓↑])\s*\$?([\d,]+(?:\.\d+)?)\s*$/.exec(label)
  if (!m) return null
  const strike = Number(m[2].replace(/,/g, ''))
  if (!(strike > 0)) return null
  return { dir: m[1] === '↓' ? 'down' : 'up', strike }
}

/**
 * The market to use for a given holding time: the one that ends soonest while still covering
 * the whole hold. A yearly market is only used when nothing shorter covers it.
 */
export function pickEvent(events: CoverEvent[], nowMs: number, holdHours: number): CoverEvent | null {
  const needed = nowMs + holdHours * 3_600_000
  const yearly = (e: CoverEvent) => (/\bin \d{4}\?/.test(e.title) ? 1 : 0)
  const covering = events.filter((e) => e.closeMs >= needed).sort((a, b) => a.closeMs - b.closeMs || yearly(a) - yearly(b))
  return covering[0] ?? null
}

export interface CoverPick {
  market: CoverMarket
  /**
   * "full": the strike sits between the current price and the liquidation price, so the contract
   * pays before the perp is liquidated. "gap": the only strikes are beyond the liquidation price,
   * so the perp can be liquidated without the contract paying.
   */
  kind: 'full' | 'gap'
  /** For a gap: how much further the price must move past liquidation before the contract pays. */
  gap: number
}

/** Strikes on the losing side of the perp that the price has not reached yet, nearest first. */
export function strikesAgainst(markets: CoverMarket[], side: PerpSide, price: number): CoverMarket[] {
  const dir = side === 'long' ? 'down' : 'up'
  return markets
    .filter((m) => m.dir === dir && (side === 'long' ? m.strike < price : m.strike > price) && m.yesPrice > 0 && m.yesPrice < 1)
    .sort((a, b) => (side === 'long' ? b.strike - a.strike : a.strike - b.strike))
}

export function pickCover(markets: CoverMarket[], side: PerpSide, price: number, liqPrice: number): CoverPick | null {
  const list = strikesAgainst(markets, side, price)
  if (!list.length) return null
  const before = list.filter((m) => (side === 'long' ? m.strike >= liqPrice : m.strike <= liqPrice))
  // Of the strikes reached before liquidation, the one closest to it is the cheapest that still pays in time.
  if (before.length) return { market: before[before.length - 1], kind: 'full', gap: 0 }
  const beyond = list[0]
  return { market: beyond, kind: 'gap', gap: Math.abs(beyond.strike - liqPrice) / liqPrice }
}

/**
 * Roughly the highest leverage at which the price reaches `strike` before the perp is liquidated.
 * The distance to liquidation is close to 1 / leverage, less about 0.27% for the close fee and the
 * maintenance margin.
 */
export function leverageForFullCover(price: number, strike: number): number {
  const distance = Math.abs(price - strike) / price
  const lev = 1 / (distance + 0.0027)
  return lev >= 10 ? Math.floor(lev) : Math.floor(lev * 10) / 10
}

export interface ImpliedOdds {
  /** Strike reached before liquidation and the market's odds of touching it. The real odds of liquidation are lower. */
  before: CoverMarket | null
  /** Strike reached only after liquidation. The real odds of liquidation are higher. */
  after: CoverMarket | null
}

/** What the prediction market says about the price reaching the liquidation level, as a bracket. */
export function impliedOdds(markets: CoverMarket[], side: PerpSide, price: number, liqPrice: number): ImpliedOdds {
  const list = strikesAgainst(markets, side, price)
  const before = list.filter((m) => (side === 'long' ? m.strike >= liqPrice : m.strike <= liqPrice))
  const after = list.filter((m) => (side === 'long' ? m.strike < liqPrice : m.strike > liqPrice))
  return { before: before[before.length - 1] ?? null, after: after[0] ?? null }
}

export interface CoverQuote {
  /** Contracts bought. Each pays $1 if the strike is touched. */
  contracts: number
  /** false when the order book cannot sell that many. */
  filled: boolean
  /** Paid for the contracts, before fees. This is the amount to enter on the trade screen. */
  spent: number
  fee: number
  /** Everything paid for the cover. */
  premium: number
  avgPrice: number
}

/** Cost of buying `target` Yes contracts from the live order book, fees included. */
export function quoteCover(book: Book, target: number): CoverQuote | null {
  if (!(target > 0)) return null
  // Find the spend that buys `target` contracts by walking the offers, then price it like any other order.
  const first = quoteBuy(book, 'yes', 1e9)
  if (!first) return null
  let left = target
  let spend = 0
  for (const f of first.fills) {
    if (left <= 1e-9) break
    const take = Math.min(f.available, left)
    spend += take * f.price
    left -= take
  }
  const q = quoteBuy(book, 'yes', spend)
  if (!q) return null
  return { contracts: q.contracts, filled: left <= 1e-6, spent: q.spent, fee: q.fee, premium: q.totalCost, avgPrice: q.avgPrice }
}

export interface CoverOutcomes {
  /** The contract never pays and the perp is not liquidated: the premium is the only cost of the cover. */
  quiet: number
  /** The perp is liquidated and the contract has paid. Net of stake lost, payout and premium. */
  liquidatedCovered: number
  /** The perp is liquidated before the contract pays (possible only with a gap). */
  liquidatedUncovered: number
  /** The same liquidation with no cover at all. */
  liquidatedBare: number
}

export function coverOutcomes(deposit: number, cover: CoverQuote): CoverOutcomes {
  return {
    quiet: -cover.premium,
    liquidatedCovered: cover.contracts - deposit - cover.premium,
    liquidatedUncovered: -deposit - cover.premium,
    liquidatedBare: -deposit,
  }
}
