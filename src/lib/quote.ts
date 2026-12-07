import type { Book, Level } from '../api'

export type Side = 'yes' | 'no'

// Fees are measured, not assumed. Jupiter's docs publish a fee table, but real
// filled orders (GET /history, each one a Solana transaction) do not follow it.
// Across the fills we sampled, the fee was:
//   2% of the trade value  +  venue rate x contracts x price x (1 - price)
// The venue rate was 5% on most markets and lower on a few, so this is an upper
// estimate. The exact fee comes from Jupiter when an order is built.
export const PROTOCOL_FEE_RATE = 0.02
export const VENUE_FEE_RATE = 0.05

export function feeFor(tradeValue: number, uncertainty: number) {
  const protocol = PROTOCOL_FEE_RATE * tradeValue
  const venue = VENUE_FEE_RATE * uncertainty
  return { protocol, venue, total: protocol + venue }
}

function mergeLevels(levels: Level[]): Level[] {
  const out: Level[] = []
  for (const l of levels) {
    const last = out[out.length - 1]
    if (last && Math.abs(last.price - l.price) < 1e-9) last.qty += l.qty
    else out.push({ ...l })
  }
  return out
}

/** Offers you can buy from. A bid for the other side at p is an offer for this side at 1 - p. */
export function asksFor(book: Book, side: Side): Level[] {
  const opposite = side === 'yes' ? book.noBids : book.yesBids
  const asks = opposite
    .map((l) => ({ price: Math.round((1 - l.price) * 1e6) / 1e6, qty: l.qty }))
    .filter((l) => l.price > 0 && l.price < 1 && l.qty > 0)
    .sort((a, b) => a.price - b.price)
  return mergeLevels(asks)
}

/** Bids you can sell into, best first. */
export function bidsFor(book: Book, side: Side): Level[] {
  const own = side === 'yes' ? book.yesBids : book.noBids
  const bids = own.filter((l) => l.price > 0 && l.price < 1 && l.qty > 0).sort((a, b) => b.price - a.price)
  return mergeLevels(bids)
}

export interface Fill {
  price: number
  available: number
  take: number
}

export interface Quote {
  side: Side
  budget: number
  /** false when the book cannot absorb the whole budget */
  filled: boolean
  spent: number
  contracts: number
  avgPrice: number
  bestAsk: number
  bestBid: number | null
  mid: number
  spread: number
  spreadCost: number
  slippageCost: number
  fee: number
  feeProtocol: number
  feeVenue: number
  totalCost: number
  friction: number
  frictionPct: number
  payout: number
  profit: number
  roi: number
  breakeven: number
  fills: Fill[]
  levelsUsed: number
  worstPrice: number
  depthUsd: number
  exitValue: number
  exitLoss: number
  exitLossPct: number
  exitFilled: boolean
}

export function quoteBuy(book: Book, side: Side, budget: number): Quote | null {
  const asks = asksFor(book, side)
  const bids = bidsFor(book, side)
  if (!asks.length || !(budget > 0)) return null

  let remaining = budget
  let contracts = 0
  let spent = 0
  let feeBase = 0
  const fills: Fill[] = []
  for (const level of asks) {
    if (remaining <= 1e-9) {
      if (fills.length < 6) fills.push({ price: level.price, available: level.qty, take: 0 })
      else break
      continue
    }
    const take = Math.min(level.qty, remaining / level.price)
    contracts += take
    spent += take * level.price
    feeBase += take * level.price * (1 - level.price)
    remaining -= take * level.price
    fills.push({ price: level.price, available: level.qty, take })
  }
  if (contracts <= 0) return null

  const used = fills.filter((f) => f.take > 0)
  const bestAsk = asks[0].price
  const bestBid = bids.length ? bids[0].price : null
  const mid = bestBid === null ? bestAsk : (bestAsk + bestBid) / 2
  const fees = feeFor(spent, feeBase)
  const fee = fees.total
  const totalCost = spent + fee
  const spreadCost = contracts * (bestAsk - mid)
  const slippageCost = Math.max(0, spent - contracts * bestAsk)
  const friction = spreadCost + slippageCost + fee

  // What you would get back by selling the same contracts straight away.
  let toSell = contracts
  let proceeds = 0
  let exitFeeBase = 0
  for (const level of bids) {
    if (toSell <= 1e-9) break
    const take = Math.min(level.qty, toSell)
    proceeds += take * level.price
    exitFeeBase += take * level.price * (1 - level.price)
    toSell -= take
  }
  const exitFilled = toSell <= 1e-6
  const exitValue = Math.max(0, proceeds - feeFor(proceeds, exitFeeBase).total)
  const exitLoss = totalCost - exitValue

  return {
    side,
    budget,
    filled: remaining <= 0.005,
    spent,
    contracts,
    avgPrice: spent / contracts,
    bestAsk,
    bestBid,
    mid,
    spread: bestBid === null ? 0 : bestAsk - bestBid,
    spreadCost,
    slippageCost,
    fee,
    feeProtocol: fees.protocol,
    feeVenue: fees.venue,
    totalCost,
    friction,
    frictionPct: friction / totalCost,
    payout: contracts,
    profit: contracts - totalCost,
    roi: (contracts - totalCost) / totalCost,
    breakeven: totalCost / contracts,
    fills,
    levelsUsed: used.length,
    worstPrice: used[used.length - 1].price,
    depthUsd: asks.reduce((sum, l) => sum + l.price * l.qty, 0),
    exitValue,
    exitLoss,
    exitLossPct: exitLoss / totalCost,
    exitFilled,
  }
}

export interface Lockup {
  days: number | null
  annualized: number | null
  benchmarkProfit: number | null
}

export function lockup(closeTime: number | null, roi: number, totalCost: number, benchmarkRate: number): Lockup {
  if (!closeTime) return { days: null, annualized: null, benchmarkProfit: null }
  const days = Math.max(0, (closeTime * 1000 - Date.now()) / 86_400_000)
  const benchmarkProfit = totalCost * (Math.pow(1 + benchmarkRate, days / 365) - 1)
  if (days < 1) return { days, annualized: null, benchmarkProfit }
  const annualized = Math.pow(1 + roi, 365 / days) - 1
  return { days, annualized, benchmarkProfit }
}

export type CheckStatus = 'pass' | 'warn' | 'fail'

export interface Check {
  id: string
  label: string
  status: CheckStatus
  summary: string
}

/** What selling a held position into the current bids would return, after fees. */
export function quoteExit(book: Book, side: Side, contracts: number) {
  const bids = bidsFor(book, side)
  let toSell = contracts
  let proceeds = 0
  let uncertainty = 0
  for (const level of bids) {
    if (toSell <= 1e-9) break
    const take = Math.min(level.qty, toSell)
    proceeds += take * level.price
    uncertainty += take * level.price * (1 - level.price)
    toSell -= take
  }
  const fee = feeFor(proceeds, uncertainty).total
  return {
    filled: toSell <= 1e-6,
    sold: contracts - toSell,
    proceeds,
    fee,
    net: Math.max(0, proceeds - fee),
    bestBid: bids.length ? bids[0].price : null,
  }
}
