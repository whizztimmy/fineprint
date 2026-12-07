import { useEffect, useMemo, useState } from 'react'
import { useDebounced, useNow, type Async } from '../hooks'
import { pct, signedPct, usd } from '../lib/format'
import {
  buildPerpChecks,
  distancePct,
  HOLDS,
  MAX_LEVERAGE,
  MIN_COLLATERAL_USD,
  MIN_LEVERAGE,
  PERP_MARKETS,
  quotePerp,
  replayHistory,
  type HistoryResult,
  type HoldId,
  type PerpMarket,
  type PerpQuote,
  type PerpSide,
} from '../lib/perps'
import type { Check } from '../lib/quote'
import { getHistory, getJupiterPerpQuote, getPerpState, type History, type JupiterPerpQuote, type PerpState } from '../perpsApi'
import { CoverPanel } from './CoverPanel'
import { Row, StatusIcon } from './MarketView'

const DEPOSITS = [50, 100, 500, 2500]
const LEVERAGES = [2, 5, 10, 25, 50, 100]

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')
const price = (n: number) => usd(n, n >= 1000 ? 0 : 2)

/** Price and borrow rates for one market, refreshed while the tab is visible. */
function usePerpState(market: PerpMarket, intervalMs = 20_000): Async<PerpState> & { refresh: () => void } {
  const [state, setState] = useState<Async<PerpState> & { mint: string }>({ data: null, loading: true, error: null, mint: market.mint })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const ctl = new AbortController()
    getPerpState(market, ctl.signal)
      .then((data) => setState({ data, loading: false, error: null, mint: market.mint }))
      .catch((e) => {
        if (ctl.signal.aborted) return
        // Keep the last good price for this market on screen if a refresh fails.
        setState((s) => ({ data: s.mint === market.mint ? s.data : null, loading: false, error: messageOf(e), mint: market.mint }))
      })
    return () => ctl.abort()
  }, [market, tick])

  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1)
    }, intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])

  const fresh = state.mint === market.mint
  return {
    data: fresh ? state.data : null,
    loading: fresh ? state.loading : true,
    error: fresh ? state.error : null,
    refresh: () => setTick((n) => n + 1),
  }
}

function useHistory(market: PerpMarket): { data: History | null; failed: boolean } {
  const [state, setState] = useState<{ mint: string; data: History | null; failed: boolean }>({ mint: market.mint, data: null, failed: false })
  useEffect(() => {
    const ctl = new AbortController()
    getHistory(market, ctl.signal)
      .then((data) => setState({ mint: market.mint, data, failed: false }))
      .catch(() => {
        if (!ctl.signal.aborted) setState({ mint: market.mint, data: null, failed: true })
      })
    return () => ctl.abort()
  }, [market])
  return state.mint === market.mint ? state : { data: null, failed: false }
}

type JupCheck = { key: string; quote: JupiterPerpQuote | null }

/** Jupiter's own quote for the same position, asked once the inputs settle. */
function useJupiterQuote(market: PerpMarket, side: PerpSide, deposit: number, leverage: number, enabled: boolean): JupCheck | null {
  const key = `${market.symbol}|${side}|${deposit}|${leverage}`
  const settledKey = useDebounced(key, 600)
  const [state, setState] = useState<JupCheck | null>(null)

  useEffect(() => {
    if (!enabled || settledKey !== key) return
    const ctl = new AbortController()
    getJupiterPerpQuote(market, side, deposit, leverage, ctl.signal)
      .then((quote) => setState({ key, quote }))
      .catch(() => {
        if (!ctl.signal.aborted) setState({ key, quote: null })
      })
    return () => ctl.abort()
  }, [enabled, settledKey, key, market, side, deposit, leverage])

  return state
}

function jupiterCheck(q: PerpQuote, jup: JupCheck | null, current: boolean): Check {
  const label = "Jupiter's own quote"
  if (!jup || !current) {
    // Keep the last result's mark for the moment it takes to ask again, so the count does not flicker while typing.
    return { id: 'jupiter', label, status: jup?.quote ? 'pass' : 'warn', summary: 'Checking these numbers against Jupiter.' }
  }
  if (!jup.quote) {
    return {
      id: 'jupiter',
      label,
      status: 'warn',
      summary: "Jupiter's quote could not be loaded, so these numbers rest on its published fee rules alone.",
    }
  }
  const theirs = Math.abs(jup.quote.liquidationPrice - jup.quote.entryPrice) / jup.quote.entryPrice
  // Jupiter prices its quote a moment later and at its own entry price, so compare distances, not prices.
  const agree = Math.abs(theirs - q.liqDistance) <= Math.max(0.0005, q.liqDistance * 0.03)
  return {
    id: 'jupiter',
    label,
    status: agree ? 'pass' : 'warn',
    summary: agree
      ? `Jupiter quotes liquidation at ${price(jup.quote.liquidationPrice)}, ${distancePct(theirs)} from its entry price. This page worked out ${distancePct(q.liqDistance)}.`
      : `Jupiter quotes liquidation ${distancePct(theirs)} from its entry price, this page worked out ${distancePct(q.liqDistance)}. Go by Jupiter's number.`,
  }
}

export function PerpsView({ onOpenMarket }: { onOpenMarket: (eventId: string, marketId: string, amount: number) => void }) {
  const [symbol, setSymbol] = useState<PerpMarket['symbol']>('SOL')
  const [side, setSide] = useState<PerpSide>('long')
  const [depositText, setDepositText] = useState('100')
  const [leverageText, setLeverageText] = useState('10')
  const [holdId, setHoldId] = useState<HoldId>('1d')

  const market = PERP_MARKETS.find((m) => m.symbol === symbol)!
  const hold = HOLDS.find((h) => h.id === holdId)!
  const deposit = Math.max(0, Number(depositText) || 0)
  const leverageRaw = Number(leverageText) || 0
  const leverage = Math.min(MAX_LEVERAGE, Math.max(MIN_LEVERAGE, leverageRaw))
  const leverageOff = leverageRaw > 0 && leverageRaw !== leverage

  const state = usePerpState(market)
  const history = useHistory(market)

  const quote = useMemo(() => {
    if (!state.data) return null
    return quotePerp({
      side,
      deposit,
      leverage,
      price: state.data.price,
      hourlyBorrowRate: side === 'long' ? state.data.longBorrowRate : state.data.shortBorrowRate,
      holdHours: hold.hours,
      impactScalarUsd: market.impactScalarUsd,
    })
  }, [state.data, side, deposit, leverage, hold.hours, market.impactScalarUsd])

  const replay = useMemo(() => (quote && history.data ? replayHistory(quote, history.data.candles) : null), [quote, history.data])

  const jupKey = `${market.symbol}|${side}|${deposit}|${leverage}`
  const canAsk = !!quote && deposit >= MIN_COLLATERAL_USD
  const jup = useJupiterQuote(market, side, deposit, leverage, canAsk)

  const checks = useMemo(() => {
    if (!quote || !state.data) return null
    const pool = { available: side === 'long' ? state.data.longAvailable : state.data.shortAvailable }
    const list = buildPerpChecks(quote, replay, pool, market.symbol)
    list.push(
      canAsk
        ? jupiterCheck(quote, jup, jup?.key === jupKey)
        : { id: 'jupiter', label: "Jupiter's own quote", status: 'warn', summary: `Jupiter only quotes positions of ${usd(MIN_COLLATERAL_USD, 0)} or more.` },
    )
    return list
  }, [quote, state.data, side, replay, market.symbol, canAsk, jup, jupKey])

  const sideWord = side === 'long' ? 'Long' : 'Short'
  // History and Jupiter's quote arrive a moment after the price. Wait for both so the count does not jump.
  const settling = (!history.data && !history.failed) || (canAsk && !jup)

  return (
    <article className="market">
      <header className="market-head">
        <p className="eyebrow">
          Perps
          <span className="dot-sep" />
          Jupiter Perps on Solana
          <span className="dot-sep" />
          up to {MAX_LEVERAGE}x
        </p>
        <h1>Check a leveraged trade before you open it</h1>
        <p className="lede">
          Leverage multiplies the fees along with the position, and the price only has to touch your liquidation level
          once. See both for your exact trade, tested against what the price really did.
        </p>
      </header>

      <section className="ticket" aria-label="Your position">
        <div className="ticket-field">
          <span className="label">Market</span>
          <div className="segmented seg-tight" role="radiogroup" aria-label="Market">
            {PERP_MARKETS.map((m) => (
              <button key={m.symbol} role="radio" aria-checked={symbol === m.symbol} className={'seg' + (symbol === m.symbol ? ' is-on' : '')} onClick={() => setSymbol(m.symbol)}>
                {m.symbol}
              </button>
            ))}
          </div>
        </div>
        <div className="ticket-field">
          <span className="label">I think it will</span>
          <div className="segmented seg-tight" role="radiogroup" aria-label="Direction">
            {(['long', 'short'] as const).map((s) => (
              <button key={s} role="radio" aria-checked={side === s} className={`seg seg-${s === 'long' ? 'yes' : 'no'}` + (side === s ? ' is-on' : '')} onClick={() => setSide(s)}>
                <span>{s === 'long' ? 'Rise' : 'Fall'}</span>
                <span className="seg-price">{s}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="ticket-field">
          <span className="label">I plan to hold for</span>
          <div className="segmented seg-tight" role="radiogroup" aria-label="Holding time">
            {HOLDS.map((h) => (
              <button key={h.id} role="radio" aria-checked={holdId === h.id} className={'seg' + (holdId === h.id ? ' is-on' : '')} onClick={() => setHoldId(h.id)}>
                {h.label}
              </button>
            ))}
          </div>
        </div>
        <div className="ticket-break" />
        <div className="ticket-field">
          <label className="label" htmlFor="perp-deposit">
            I put in
          </label>
          <div className="amount">
            <span>$</span>
            <input id="perp-deposit" inputMode="decimal" value={depositText} onChange={(e) => setDepositText(e.target.value.replace(/[^0-9.]/g, ''))} />
          </div>
        </div>
        <div className="presets" aria-label="Quick amounts">
          {DEPOSITS.map((p) => (
            <button key={p} className={'preset' + (deposit === p ? ' is-on' : '')} onClick={() => setDepositText(String(p))}>
              ${p.toLocaleString('en-US')}
            </button>
          ))}
        </div>
        <div className="ticket-field">
          <label className="label" htmlFor="perp-leverage">
            Leverage
          </label>
          <div className="amount amount-short">
            <input id="perp-leverage" inputMode="decimal" value={leverageText} onChange={(e) => setLeverageText(e.target.value.replace(/[^0-9.]/g, ''))} />
            <span className="suffix">x</span>
          </div>
        </div>
        <div className="presets" aria-label="Quick leverage">
          {LEVERAGES.map((p) => (
            <button key={p} className={'preset' + (leverageRaw === p ? ' is-on' : '')} onClick={() => setLeverageText(String(p))}>
              {p}x
            </button>
          ))}
        </div>
        <p className="ticket-q">
          {quote && state.data
            ? `${sideWord} ${market.symbol} at ${price(state.data.price)} with ${usd(deposit, 0)} at ${leverage}x: a ${usd(quote.size, 0)} position, held for ${hold.label}.`
            : `${sideWord} ${market.symbol}, held for ${hold.label}.`}
        </p>
      </section>

      {leverageOff && (
        <p className="banner banner-warn">
          Jupiter Perps allows {MIN_LEVERAGE}x to {MAX_LEVERAGE}x. The numbers below use {leverage}x.
        </p>
      )}

      {!state.data && state.loading && <Skeleton />}
      {!state.data && !state.loading && state.error && (
        <div className="banner banner-fail">
          {state.error}{' '}
          <button className="link" onClick={state.refresh}>
            Try again
          </button>
        </div>
      )}
      {state.data && !quote && <div className="banner banner-warn">Enter an amount to see what the position would really cost.</div>}

      {quote && checks && state.data && settling && <Skeleton />}
      {quote && checks && state.data && !settling && (
        <>
          <PerpVerdict checks={checks} fetchedAt={state.data.fetchedAt} onRefresh={state.refresh} stale={!!state.error} />
          <div className="cards">
            <CostCard quote={quote} holdLabel={hold.label} />
            <LiquidationCard quote={quote} replay={replay} holdLabel={hold.label} symbol={market.symbol} change24h={state.data.change24h} source={history.data?.source} />
          </div>
          <CoverPanel assetName={market.name} symbol={market.symbol} quote={quote} replay={replay} holdLabel={hold.label} onOpenMarket={onOpenMarket} />
        </>
      )}

      <footer className="market-foot">
        <a className="btn" href="https://jup.ag/perps" target="_blank" rel="noreferrer noopener">
          Open on Jupiter Perps
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6 3h7v7M13 3 4 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </a>
        <p>
          This page only checks a perp. It needs no wallet and places nothing. Fees and the liquidation rule are
          Jupiter's published ones, and each result is compared with Jupiter's own quote. Past prices are hourly
          {history.data ? ` ${history.data.source}` : ''} spot candles, which can differ slightly from the price Jupiter
          liquidates on, and the past does not predict the future. Fineprint is not financial advice.
        </p>
      </footer>
    </article>
  )
}

function PerpVerdict({ checks, fetchedAt, onRefresh, stale }: { checks: Check[]; fetchedAt: number; onRefresh: () => void; stale: boolean }) {
  const now = useNow(1000)
  const passed = checks.filter((c) => c.status === 'pass').length
  const fails = checks.filter((c) => c.status === 'fail').length
  const tone = fails > 0 ? 'fail' : passed === checks.length ? 'pass' : 'warn'
  const age = Math.max(0, Math.round((now - fetchedAt) / 1000))
  return (
    <section className={`verdict verdict-${tone}`} aria-label="Checks">
      <header>
        <div>
          <p className="eyebrow">Before you open it</p>
          <h2>
            {passed} of {checks.length} checks passed
          </h2>
        </div>
        <p className="updated">
          {stale ? 'Refresh failed, showing last price' : `Live price, updated ${age < 2 ? 'just now' : `${age}s ago`}`}
          <button className="link" onClick={onRefresh}>
            Refresh
          </button>
        </p>
      </header>
      <ul className="checks">
        {checks.map((c) => (
          <li key={c.id} className={`check check-${c.status}`}>
            <StatusIcon status={c.status} />
            <div>
              <p className="check-label">{c.label}</p>
              <p className="check-summary">{c.summary}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

function CostCard({ quote: q, holdLabel }: { quote: PerpQuote; holdLabel: string }) {
  const feeRate = q.openFee / q.size
  return (
    <section className="card" aria-labelledby="perp-cost-h">
      <header className="card-head">
        <div>
          <p className="eyebrow">What it costs</p>
          <h2 id="perp-cost-h">{usd(q.totalCost)}</h2>
        </div>
        <span className={`pill pill-${q.costPct > 0.05 ? 'fail' : q.costPct > 0.02 ? 'warn' : 'pass'}`}>{pct(q.costPct)} of your money</span>
      </header>

      <dl className="rows">
        <Row label="Fee to open" sub={`${pct(feeRate, 2)} of the position, price impact included`} value={usd(q.openFee)} />
        <Row label={`Borrow fee for ${holdLabel}`} sub={`${usd(q.borrowPerDay)} a day at the current hourly rate`} value={usd(q.borrowFee)} />
        <Row label="Fee to close" sub={`${pct(feeRate, 2)} of the position again`} value={usd(q.closeFee)} />
        <Row label="Total before the price moves" value={usd(q.totalCost)} strong />
      </dl>

      <p className="label section-label">What leverage does to the fee</p>
      <dl className="rows rows-quiet">
        <Row label="You put in" value={usd(q.deposit)} />
        <Row label="Position you control" sub={`${q.leverage}x your money, less the opening fee`} value={usd(q.size)} />
        <Row label="Fees as a share of the position" value={pct(q.totalCost / q.size, 2)} />
        <Row label="Fees as a share of your money" value={pct(q.costPct, 2)} strong />
      </dl>
    </section>
  )
}

function LiquidationCard({
  quote: q,
  replay,
  holdLabel,
  symbol,
  change24h,
  source,
}: {
  quote: PerpQuote
  replay: HistoryResult | null
  holdLabel: string
  symbol: string
  change24h: number
  source?: string
}) {
  const against = q.side === 'long' ? 'below' : 'above'
  const dead = q.liqDistanceAfterHold <= 0
  return (
    <section className="card" aria-labelledby="perp-liq-h">
      <header className="card-head">
        <div>
          <p className="eyebrow">Where you lose it all</p>
          <h2 id="perp-liq-h">{price(q.liqPrice)}</h2>
        </div>
        <span className={`pill pill-${q.liqDistance < 0.05 ? 'fail' : q.liqDistance < 0.15 ? 'warn' : 'pass'}`}>
          {distancePct(q.liqDistance)} {against} now
        </span>
      </header>

      <dl className="rows">
        <Row label={`${symbol} price now`} sub={`${signedPct(change24h)} in the last 24 hours`} value={price(q.price)} />
        <Row label="Liquidation price" sub="one touch closes the position and takes what you put in" value={price(q.liqPrice)} strong />
        <Row
          label={`Liquidation price after ${holdLabel}`}
          sub="borrow fees move it towards you every hour"
          value={dead ? 'already liquidated' : price(q.liqPriceAfterHold)}
        />
        <Row label="Price you need to break even" sub={`${pct(q.breakEvenMove, 2)} ${q.side === 'long' ? 'above' : 'below'} now`} value={price(q.breakEvenPrice)} />
      </dl>

      <p className="label section-label">
        {replay ? `If you had opened it in the last ${Math.round(replay.days)} days` : 'How it would have gone recently'}
      </p>
      {replay ? (
        <Replay r={replay} holdLabel={holdLabel} source={source} />
      ) : (
        <p className="replay-note">Price history could not be loaded, so this position could not be replayed against the past.</p>
      )}
    </section>
  )
}

function Replay({ r, holdLabel, source }: { r: HistoryResult; holdLabel: string; source?: string }) {
  const share = (n: number) => n / r.windows
  const label = (n: number) => pct(share(n), n > 0 && share(n) < 0.1 ? 1 : 0)
  return (
    <>
      <div className="replay-bar" role="img" aria-label={`${label(r.liquidated)} liquidated, ${label(r.behind)} ended behind, ${label(r.ahead)} ended ahead`}>
        {r.liquidated > 0 && <span className="replay-liq" style={{ flexGrow: r.liquidated }} />}
        {r.behind > 0 && <span className="replay-behind" style={{ flexGrow: r.behind }} />}
        {r.ahead > 0 && <span className="replay-ahead" style={{ flexGrow: r.ahead }} />}
      </div>
      <dl className="rows rows-quiet">
        <Row label="Liquidated before the end" value={label(r.liquidated)} tone={r.liquidated > 0 ? 'fail' : undefined} />
        <Row label="Survived, ended behind after fees" value={label(r.behind)} />
        <Row label="Survived, ended ahead after fees" value={label(r.ahead)} tone={r.ahead > 0 ? 'pass' : undefined} />
      </dl>
      <p className="replay-note">
        The same position opened at the start of each of the last {r.windows.toLocaleString('en-US')} hours and held for{' '}
        {holdLabel}, using hourly {source ?? 'spot'} highs and lows. The periods overlap, so this shows what recent prices would have done, not odds.
      </p>
    </>
  )
}

function Skeleton() {
  return (
    <div className="cards" aria-hidden="true">
      <div className="card is-skeleton">
        <span className="sk sk-eyebrow" />
        <span className="sk sk-h1" />
        <span className="sk sk-block" />
      </div>
      <div className="card is-skeleton">
        <span className="sk sk-eyebrow" />
        <span className="sk sk-h1" />
        <span className="sk sk-block" />
      </div>
    </div>
  )
}
