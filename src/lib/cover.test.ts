import { describe, expect, it } from 'vitest'
import type { Book } from '../api'
import { coverOutcomes, impliedOdds, isTouchEvent, parseStrike, pickCover, pickEvent, quoteCover, strikesAgainst, type CoverMarket } from './cover'

// Strikes and prices from "What price will Bitcoin hit December 7-13?" on Jupiter Predict, 7 December 2026.
const m = (label: string, yesPrice: number): CoverMarket => ({ marketId: label, ...parseStrike(label)!, yesPrice })
const WEEK: CoverMarket[] = [
  m('↓ 46,000', 0.726),
  m('↑ 50,000', 0.66),
  m('↓ 44,000', 0.48),
  m('↑ 52,000', 0.41),
  m('↓ 42,000', 0.27),
  m('↑ 54,000', 0.23),
  m('↓ 40,000', 0.17),
]
const PRICE = 47_400

describe('reading the markets', () => {
  it('reads outcome labels', () => {
    expect(parseStrike('↓ 46,000')).toEqual({ dir: 'down', strike: 46000 })
    expect(parseStrike('↑ 1,700')).toEqual({ dir: 'up', strike: 1700 })
    expect(parseStrike('↓ 50')).toEqual({ dir: 'down', strike: 50 })
    expect(parseStrike('Yes')).toBeNull()
  })

  it('recognises the touch markets for one asset only', () => {
    expect(isTouchEvent('What price will Bitcoin hit December 7-13?', 'Bitcoin')).toBe(true)
    expect(isTouchEvent('What price will Bitcoin hit in December?', 'Ethereum')).toBe(false)
    expect(isTouchEvent('Bitcoin price on December 8?', 'Bitcoin')).toBe(false)
    expect(isTouchEvent('Bitcoin Up or Down - December 7, 3:00PM-3:15PM ET', 'Bitcoin')).toBe(false)
  })
})

describe('pickEvent', () => {
  const now = Date.parse('2026-12-07T20:00:00Z')
  const events = [
    { eventId: 'year', title: 'What price will Bitcoin hit in 2026?', closeMs: Date.parse('2027-01-01T05:00:00Z') },
    { eventId: 'month', title: 'What price will Bitcoin hit in December?', closeMs: Date.parse('2027-01-01T05:00:00Z') },
    { eventId: 'day', title: 'What price will Bitcoin hit on December 7?', closeMs: Date.parse('2026-12-08T05:00:00Z') },
    { eventId: 'week', title: 'What price will Bitcoin hit December 7-13?', closeMs: Date.parse('2026-12-14T05:00:00Z') },
  ]

  it('uses the shortest market that still covers the whole hold', () => {
    expect(pickEvent(events, now, 4)!.eventId).toBe('day')
    expect(pickEvent(events, now, 24)!.eventId).toBe('week')
  })

  it('moves to the month when the week ends before the hold does, and prefers it to the year', () => {
    expect(pickEvent(events, now, 168)!.eventId).toBe('month')
  })

  it('returns nothing when no market runs long enough', () => {
    expect(pickEvent(events, now, 24 * 60)).toBeNull()
  })
})

describe('pickCover', () => {
  it('for a long, takes the strike just above the liquidation price', () => {
    // 10x long from $47,400 is liquidated near $42,800: $44,000 is touched first.
    const pick = pickCover(WEEK, 'long', PRICE, 42_800)!
    expect(pick.kind).toBe('full')
    expect(pick.market.strike).toBe(44_000)
  })

  it('for a short, takes the strike just below the liquidation price', () => {
    const pick = pickCover(WEEK, 'short', PRICE, 53_000)!
    expect(pick.kind).toBe('full')
    expect(pick.market.strike).toBe(52_000)
  })

  it('reports a gap when liquidation comes before any strike', () => {
    // 50x long is liquidated near $46,600, above the nearest strike at $46,000.
    const pick = pickCover(WEEK, 'long', PRICE, 46_600)!
    expect(pick.kind).toBe('gap')
    expect(pick.market.strike).toBe(46_000)
    expect(pick.gap).toBeCloseTo(600 / 46_600, 9)
  })

  it('ignores strikes the price has already passed and strikes on the winning side', () => {
    const list = strikesAgainst([...WEEK, m('↓ 48,000', 0.99)], 'long', PRICE)
    expect(list.map((x) => x.strike)).toEqual([46_000, 44_000, 42_000, 40_000])
  })

  it('returns nothing when there are no strikes against the position', () => {
    expect(pickCover([m('↑ 50,000', 0.66)], 'long', PRICE, 42_800)).toBeNull()
  })
})

describe('impliedOdds', () => {
  it('brackets the liquidation level between the strike before it and the strike after it', () => {
    const odds = impliedOdds(WEEK, 'long', PRICE, 42_800)
    expect(odds.before!.strike).toBe(44_000)
    expect(odds.after!.strike).toBe(42_000)
    expect(odds.before!.yesPrice).toBeGreaterThan(odds.after!.yesPrice)
  })

  it('has only a lower bound when liquidation comes before every strike', () => {
    const odds = impliedOdds(WEEK, 'long', PRICE, 46_600)
    expect(odds.before).toBeNull()
    expect(odds.after!.strike).toBe(46_000)
  })
})

// Yes offers come from No bids: a No bid at 52 cents is a Yes offer at 48 cents.
const book: Book = {
  yesBids: [{ price: 0.46, qty: 500 }],
  noBids: [
    { price: 0.52, qty: 60 },
    { price: 0.5, qty: 200 },
  ],
  fetchedAt: 0,
}

describe('quoteCover', () => {
  it('buys the number of contracts asked for, walking up the offers', () => {
    const c = quoteCover(book, 100)!
    expect(c.contracts).toBeCloseTo(100, 6)
    expect(c.filled).toBe(true)
    // 60 contracts at 48 cents and 40 at 50 cents.
    expect(c.spent).toBeCloseTo(60 * 0.48 + 40 * 0.5, 6)
    expect(c.premium).toBeCloseTo(c.spent + c.fee, 9)
    expect(c.fee).toBeGreaterThan(0)
  })

  it('says when the book cannot sell that many', () => {
    const c = quoteCover(book, 1000)!
    expect(c.filled).toBe(false)
    expect(c.contracts).toBeCloseTo(260, 6)
  })

  it('returns nothing for an empty book or no target', () => {
    expect(quoteCover({ yesBids: [], noBids: [], fetchedAt: 0 }, 100)).toBeNull()
    expect(quoteCover(book, 0)).toBeNull()
  })
})

describe('coverOutcomes', () => {
  it('turns a total loss into the cost of the premium when fully covered', () => {
    const c = quoteCover(book, 100)!
    const o = coverOutcomes(100, c)
    expect(o.liquidatedBare).toBe(-100)
    expect(o.liquidatedCovered).toBeCloseTo(-c.premium, 6)
    expect(o.quiet).toBeCloseTo(-c.premium, 9)
    expect(o.liquidatedUncovered).toBeCloseTo(-100 - c.premium, 9)
  })
})
