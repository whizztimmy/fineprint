import { describe, expect, it } from 'vitest'
import type { Book } from '../api'
import { asksFor, bidsFor, feeFor, lockup, quoteBuy, quoteExit } from './quote'

// A YES market quoted around 41 cents. Bids for NO at p are offers for YES at 1 - p.
const book: Book = {
  yesBids: [
    { price: 0.4, qty: 200 },
    { price: 0.39, qty: 500 },
    { price: 0.405, qty: 50 },
  ],
  noBids: [
    { price: 0.59, qty: 116 }, // YES offer at 0.41
    { price: 0.591, qty: 100 }, // YES offer at 0.409
    { price: 0.583, qty: 40 }, // YES offer at 0.417
  ],
  fetchedAt: 0,
}

describe('order book sides', () => {
  it('turns bids for the other side into offers, cheapest first', () => {
    const asks = asksFor(book, 'yes')
    expect(asks.map((a) => a.price)).toEqual([0.409, 0.41, 0.417])
    expect(asks.map((a) => a.qty)).toEqual([100, 116, 40])
  })

  it('lists bids best first', () => {
    expect(bidsFor(book, 'yes').map((b) => b.price)).toEqual([0.405, 0.4, 0.39])
  })

  it('merges levels at the same price and drops empty or impossible ones', () => {
    const messy: Book = {
      yesBids: [],
      noBids: [
        { price: 0.6, qty: 10 },
        { price: 0.6, qty: 15 },
        { price: 0.5, qty: 0 },
        { price: 1, qty: 99 },
      ],
      fetchedAt: 0,
    }
    expect(asksFor(messy, 'yes')).toEqual([{ price: 0.4, qty: 25 }])
  })
})

describe('fees', () => {
  it('charges 2% of the trade plus 5% of contracts x price x (1 - price)', () => {
    expect(feeFor(100, 25)).toEqual({ protocol: 2, venue: 1.25, total: 3.25 })
  })

  it('matches a real fill: 8.92 contracts at 76 cents paid about $0.217', () => {
    const contracts = 8.92
    const price = 0.76
    const fee = feeFor(contracts * price, contracts * price * (1 - price)).total
    expect(fee).toBeCloseTo(0.21694, 3)
  })

  it('costs roughly 2.2% on a 97 cent contract, not the documented 0.2%', () => {
    const fee = feeFor(97, 100 * 0.97 * 0.03).total
    expect(fee / 97).toBeGreaterThan(0.021)
    expect(fee / 97).toBeLessThan(0.023)
  })
})

describe('quoteBuy', () => {
  it('walks the book until the budget is spent', () => {
    const q = quoteBuy(book, 'yes', 100)!
    // 100 at 0.409 = 40.90, 116 at 0.41 = 47.56, the remaining 11.54 at 0.417.
    const last = (100 - 40.9 - 47.56) / 0.417
    expect(q.filled).toBe(true)
    expect(q.spent).toBeCloseTo(100, 6)
    expect(q.contracts).toBeCloseTo(216 + last, 6)
    expect(q.levelsUsed).toBe(3)
    expect(q.worstPrice).toBe(0.417)
    expect(q.bestAsk).toBe(0.409)
    expect(q.bestBid).toBe(0.405)
    expect(q.mid).toBeCloseTo(0.407, 9)
  })

  it('adds fees on top and derives break-even from the total', () => {
    const q = quoteBuy(book, 'yes', 100)!
    const last = (100 - 40.9 - 47.56) / 0.417
    const uncertainty = 100 * 0.409 * 0.591 + 116 * 0.41 * 0.59 + last * 0.417 * 0.583
    expect(q.feeProtocol).toBeCloseTo(2, 9)
    expect(q.feeVenue).toBeCloseTo(0.05 * uncertainty, 9)
    expect(q.totalCost).toBeCloseTo(100 + q.fee, 9)
    expect(q.breakeven).toBeCloseTo(q.totalCost / q.contracts, 9)
    expect(q.profit).toBeCloseTo(q.contracts - q.totalCost, 9)
    expect(q.roi).toBeCloseTo(q.profit / q.totalCost, 9)
    // Paying fees and spread always pushes break-even above the market's midpoint.
    expect(q.breakeven).toBeGreaterThan(q.mid)
  })

  it('splits the cost of getting in into spread, slippage and fee', () => {
    const q = quoteBuy(book, 'yes', 100)!
    expect(q.spreadCost).toBeCloseTo(q.contracts * (q.bestAsk - q.mid), 9)
    expect(q.slippageCost).toBeCloseTo(q.spent - q.contracts * q.bestAsk, 9)
    expect(q.friction).toBeCloseTo(q.spreadCost + q.slippageCost + q.fee, 9)
    expect(q.frictionPct).toBeCloseTo(q.friction / q.totalCost, 9)
  })

  it('has no slippage when the first level covers the order', () => {
    const q = quoteBuy(book, 'yes', 20)!
    expect(q.levelsUsed).toBe(1)
    expect(q.slippageCost).toBeCloseTo(0, 9)
    expect(q.avgPrice).toBeCloseTo(0.409, 9)
  })

  it('reports an unfilled order when the book is too thin', () => {
    const q = quoteBuy(book, 'yes', 5000)!
    const depth = 100 * 0.409 + 116 * 0.41 + 40 * 0.417
    expect(q.filled).toBe(false)
    expect(q.spent).toBeCloseTo(depth, 6)
    expect(q.depthUsd).toBeCloseTo(depth, 6)
    expect(q.contracts).toBeCloseTo(256, 6)
  })

  it('prices the other side from the opposite bids', () => {
    const q = quoteBuy(book, 'no', 10)!
    // Best YES bid is 0.405, so the cheapest NO offer is 0.595.
    expect(q.bestAsk).toBeCloseTo(0.595, 9)
  })

  it('values an immediate exit below what was paid', () => {
    const q = quoteBuy(book, 'yes', 100)!
    expect(q.exitFilled).toBe(true)
    expect(q.exitValue).toBeLessThan(q.totalCost)
    expect(q.exitLoss).toBeCloseTo(q.totalCost - q.exitValue, 9)
    expect(q.exitLossPct).toBeCloseTo(q.exitLoss / q.totalCost, 9)
  })

  it('returns nothing without offers or without an amount', () => {
    expect(quoteBuy({ yesBids: [], noBids: [], fetchedAt: 0 }, 'yes', 100)).toBeNull()
    expect(quoteBuy(book, 'yes', 0)).toBeNull()
  })
})

describe('quoteExit', () => {
  it('sells into the best bids first and takes fees off the proceeds', () => {
    const x = quoteExit(book, 'yes', 100)
    const proceeds = 50 * 0.405 + 50 * 0.4
    const fee = 0.02 * proceeds + 0.05 * (50 * 0.405 * 0.595 + 50 * 0.4 * 0.6)
    expect(x.filled).toBe(true)
    expect(x.proceeds).toBeCloseTo(proceeds, 9)
    expect(x.fee).toBeCloseTo(fee, 9)
    expect(x.net).toBeCloseTo(proceeds - fee, 9)
    expect(x.bestBid).toBe(0.405)
  })

  it('flags a position too large for the bids', () => {
    const x = quoteExit(book, 'yes', 10_000)
    expect(x.filled).toBe(false)
    expect(x.sold).toBe(750)
  })

  it('returns zero when nobody is bidding', () => {
    const x = quoteExit({ yesBids: [], noBids: [], fetchedAt: 0 }, 'yes', 10)
    expect(x).toMatchObject({ filled: false, sold: 0, net: 0, bestBid: null })
  })
})

describe('lockup', () => {
  const inDays = (d: number) => Math.round(Date.now() / 1000 + d * 86_400)

  it('annualizes a small return over a long wait', () => {
    const l = lockup(inDays(365), 0.03, 1000, 0.04)
    expect(l.days).toBeCloseTo(365, 1)
    expect(l.annualized).toBeCloseTo(0.03, 3)
    // The same money in savings at 4% would have earned more.
    expect(l.benchmarkProfit).toBeCloseTo(40, 0)
  })

  it('does not annualize a bet that closes within a day', () => {
    const l = lockup(inDays(0.25), 0.5, 100, 0.04)
    expect(l.annualized).toBeNull()
  })

  it('handles a market with no close date', () => {
    expect(lockup(null, 0.1, 100, 0.04)).toEqual({ days: null, annualized: null, benchmarkProfit: null })
  })
})
