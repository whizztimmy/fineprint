import { useEffect, useMemo, useState } from 'react'
import { getEvent, searchEvents } from '../api'
import { useOrderbook } from '../hooks'
import {
  coverOutcomes,
  impliedOdds,
  isTouchEvent,
  leverageForFullCover,
  parseStrike,
  pickCover,
  pickEvent,
  quoteCover,
  type CoverEvent,
  type CoverMarket,
} from '../lib/cover'
import { cents, microToUsd, num, pct, signedUsd, usd } from '../lib/format'
import { distancePct, type HistoryResult, type PerpQuote } from '../lib/perps'
import { Row } from './MarketView'

interface Props {
  /** "Bitcoin", "Ethereum" or "Solana", as Jupiter Predict names it. */
  assetName: string
  symbol: string
  quote: PerpQuote
  replay: HistoryResult | null
  holdLabel: string
  onOpenMarket: (eventId: string, marketId: string, amount: number) => void
}

const strikeUsd = (n: number) => usd(n, n >= 1000 ? 0 : 2)
/** These markets end at 11:59 PM US Eastern time on their last day. */
const endLabel = (closeMs: number) =>
  new Date(closeMs - 60_000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })

type Loaded<T> = { key: string; data: T | null; failed: boolean }

/** The "what price will it hit" markets for one asset. */
function useTouchEvents(assetName: string) {
  const [state, setState] = useState<Loaded<CoverEvent[]> | null>(null)
  useEffect(() => {
    const ctl = new AbortController()
    searchEvents(`What price will ${assetName} hit`, ctl.signal)
      .then((events) => {
        const data = events
          .filter((e) => e.isActive !== false && isTouchEvent(e.metadata?.title ?? '', assetName) && e.metadata?.closeTime)
          .map((e) => ({ eventId: e.eventId, title: e.metadata.title, closeMs: Date.parse(e.metadata.closeTime!) }))
          .filter((e) => Number.isFinite(e.closeMs))
        setState({ key: assetName, data, failed: false })
      })
      .catch(() => {
        if (!ctl.signal.aborted) setState({ key: assetName, data: null, failed: true })
      })
    return () => ctl.abort()
  }, [assetName])
  return state?.key === assetName ? state : null
}

/** Open strikes of one touch market, with the price of each. */
function useStrikes(eventId: string | null) {
  const [state, setState] = useState<Loaded<CoverMarket[]> | null>(null)
  useEffect(() => {
    if (!eventId) return
    const ctl = new AbortController()
    getEvent(eventId, ctl.signal)
      .then((event) => {
        const data: CoverMarket[] = []
        for (const m of event.markets ?? []) {
          const parsed = m.status === 'open' ? parseStrike(m.title) : null
          const yesPrice = microToUsd(m.pricing?.buyYesPriceUsd)
          if (parsed && yesPrice > 0) data.push({ marketId: m.marketId, ...parsed, yesPrice })
        }
        setState({ key: eventId, data, failed: false })
      })
      .catch(() => {
        if (!ctl.signal.aborted) setState({ key: eventId, data: null, failed: true })
      })
    return () => ctl.abort()
  }, [eventId])
  return eventId && state?.key === eventId ? state : null
}

export function CoverPanel({ assetName, symbol, quote: q, replay, holdLabel, onOpenMarket }: Props) {
  const [share, setShare] = useState<0.5 | 1>(1)
  const [openedAt] = useState(() => Date.now())
  const events = useTouchEvents(assetName)
  const event = useMemo(() => (events?.data ? pickEvent(events.data, openedAt, q.holdHours) : null), [events, openedAt, q.holdHours])
  const strikes = useStrikes(event?.eventId ?? null)

  const pick = useMemo(() => (strikes?.data ? pickCover(strikes.data, q.side, q.price, q.liqPrice) : null), [strikes, q.side, q.price, q.liqPrice])
  const odds = useMemo(() => (strikes?.data ? impliedOdds(strikes.data, q.side, q.price, q.liqPrice) : null), [strikes, q.side, q.price, q.liqPrice])
  const book = useOrderbook(pick?.kind === 'full' ? pick.market.marketId : null)
  const target = q.deposit * share
  const cover = useMemo(() => (book.data ? quoteCover(book.data, target) : null), [book.data, target])

  const moveWord = q.side === 'long' ? 'falls to' : 'rises to'
  const head = (title: string, pill?: { tone: string; text: string }) => (
    <header className="card-head">
      <div>
        <p className="eyebrow">Cover the liquidation</p>
        <h2 id="cover-h">{title}</h2>
      </div>
      {pill && <span className={`pill pill-${pill.tone}`}>{pill.text}</span>}
    </header>
  )

  if (!events || (event && !strikes) || (pick?.kind === 'full' && !book.data && book.loading)) {
    return (
      <section className="card cover is-skeleton" aria-hidden="true">
        <span className="sk sk-eyebrow" />
        <span className="sk sk-h1" />
        <span className="sk sk-block" />
      </section>
    )
  }

  if (events.failed || strikes?.failed || !events.data) {
    return (
      <section className="card cover" aria-labelledby="cover-h">
        {head('Could not look for cover')}
        <p className="cover-lede">Jupiter Predict did not answer, so this page could not look for a contract that pays if you are liquidated.</p>
      </section>
    )
  }

  if (!event || !pick) {
    return (
      <section className="card cover" aria-labelledby="cover-h">
        {head('No cover on offer', { tone: 'neutral', text: 'none found' })}
        <p className="cover-lede">
          {event
            ? `Jupiter Predict has no open ${symbol} price level against this position right now.`
            : `Jupiter Predict has no ${symbol} price market that runs for the whole ${holdLabel} you plan to hold.`}
        </p>
      </section>
    )
  }

  const m = pick.market
  const ends = endLabel(event.closeMs)
  const oddsLine = odds && <OddsLine odds={odds} q={q} symbol={symbol} ends={ends} replay={replay} holdLabel={holdLabel} />

  if (pick.kind === 'gap') {
    const safe = leverageForFullCover(q.price, m.strike)
    return (
      <section className="card cover" aria-labelledby="cover-h">
        {head('No cover at this leverage', { tone: 'fail', text: 'liquidated first' })}
        <p className="cover-lede">
          The nearest contract on Jupiter Predict pays if {symbol} {moveWord} {strikeUsd(m.strike)} by {ends}. Your liquidation price is{' '}
          {strikeUsd(q.liqPrice)}, which comes {distancePct(pick.gap)} sooner, so you would lose your stake before the contract paid.
          {safe >= 1.1 && ` At about ${safe}x or lower, ${strikeUsd(m.strike)} comes first and the contract works as cover.`}
        </p>
        {oddsLine}
      </section>
    )
  }

  if (!cover) {
    return (
      <section className="card cover" aria-labelledby="cover-h">
        {head('No cover on offer', { tone: 'neutral', text: 'no sellers' })}
        <p className="cover-lede">
          A contract that pays if {symbol} {moveWord} {strikeUsd(m.strike)} exists, but nobody is selling it right now.
        </p>
        {oddsLine}
      </section>
    )
  }

  const out = coverOutcomes(q.deposit, cover)
  const costShare = cover.premium / q.deposit
  return (
    <section className="card cover" aria-labelledby="cover-h">
      {head(`${usd(cover.premium)} covers ${usd(cover.contracts)}`, { tone: costShare > 0.3 ? 'warn' : 'pass', text: `${pct(costShare)} of your stake` })}
      <p className="cover-lede">
        Jupiter Predict has a contract that pays $1 each if {symbol} {moveWord} {strikeUsd(m.strike)} by {ends}. That level comes before your
        liquidation at {strikeUsd(q.liqPrice)}, so it pays before you lose your stake.
      </p>

      <div className="cover-pick">
        <span className="label">Cover</span>
        <div className="segmented seg-tight" role="radiogroup" aria-label="How much to cover">
          {([0.5, 1] as const).map((s) => (
            <button key={s} role="radio" aria-checked={share === s} className={'seg' + (share === s ? ' is-on' : '')} onClick={() => setShare(s)}>
              {s === 1 ? 'All of my stake' : 'Half'}
            </button>
          ))}
        </div>
      </div>

      {!cover.filled && (
        <p className="banner banner-warn in-card">
          The order book can only sell {num(cover.contracts, 0)} contracts right now, so this covers {usd(cover.contracts)} of your {usd(target)}.
        </p>
      )}

      <div className="cover-grid">
        <div>
          <p className="label section-label">The contract</p>
          <dl className="rows rows-quiet">
            <Row label={`${m.dir === 'down' ? '↓' : '↑'} ${strikeUsd(m.strike).replace('$', '')}, Yes`} sub={event.title} value={cents(cover.avgPrice)} />
            <Row label={`${num(cover.contracts, 1)} contracts`} sub="each pays $1 if the level is touched" value={usd(cover.spent)} />
            <Row label="Trading fees" sub="estimated from real filled orders" value={usd(cover.fee)} />
            <Row label="Cover costs" value={usd(cover.premium)} strong />
          </dl>
        </div>
        <div>
          <p className="label section-label">How it plays out</p>
          <dl className="rows rows-quiet">
            <Row label="Liquidated, no cover" sub="you lose your stake" value={signedUsd(out.liquidatedBare)} tone="fail" />
            <Row label="Liquidated, with cover" sub={`stake lost, contract pays ${usd(cover.contracts)}`} value={signedUsd(out.liquidatedCovered)} strong />
            <Row label={`Never reaches ${strikeUsd(m.strike)}`} sub="cover expires unused, plus whatever the perp made" value={signedUsd(out.quiet)} />
            <Row
              label={`Touches ${strikeUsd(m.strike)}, not ${strikeUsd(q.liqPrice)}`}
              sub="contract pays and the perp is still open"
              value={signedUsd(cover.contracts - cover.premium)}
              tone="pass"
            />
          </dl>
        </div>
      </div>

      {oddsLine}

      <footer className="cover-foot">
        <button className="btn" onClick={() => onOpenMarket(event.eventId, m.marketId, Math.round(cover.spent * 100) / 100)}>
          Check this contract
        </button>
        <p>
          Opens the full check for this contract with {usd(cover.spent)} filled in. You can read its rules, review it and place it from
          there. The contract settles on Binance one minute prices and is paid once the market is settled, while Jupiter Perps liquidates on
          its own price feed, so the two levels can differ slightly.
        </p>
      </footer>
    </section>
  )
}

function OddsLine({
  odds,
  q,
  symbol,
  ends,
  replay,
  holdLabel,
}: {
  odds: NonNullable<ReturnType<typeof impliedOdds>>
  q: PerpQuote
  symbol: string
  ends: string
  replay: HistoryResult | null
  holdLabel: string
}) {
  const { before, after } = odds
  if (!before && !after) return null
  const liq = strikeUsd(q.liqPrice)
  let line: string
  if (before && after) {
    line = `Traders price a ${pct(before.yesPrice, 0)} chance of ${symbol} touching ${strikeUsd(before.strike)} by ${ends}, and ${pct(after.yesPrice, 0)} for ${strikeUsd(after.strike)}. Your liquidation at ${liq} sits between the two.`
  } else if (before) {
    line = `Traders price a ${pct(before.yesPrice, 0)} chance of ${symbol} touching ${strikeUsd(before.strike)} by ${ends}. Your liquidation at ${liq} is further away, so its odds are lower than that.`
  } else {
    line = `Traders price a ${pct(after!.yesPrice, 0)} chance of ${symbol} touching ${strikeUsd(after!.strike)} by ${ends}. Your liquidation at ${liq} is closer than that, so its odds are higher.`
  }
  const rate = replay ? replay.liquidated / replay.windows : null
  return (
    <div className="cover-odds">
      <p className="label">What the market thinks</p>
      <p>
        {line}
        {rate !== null && ` In the last ${Math.round(replay!.days)} days of prices, this position was liquidated in ${pct(rate, 0)} of ${holdLabel} periods.`}
      </p>
    </div>
  )
}
