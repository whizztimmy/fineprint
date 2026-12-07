import { useEffect, useMemo, useState } from 'react'
import type { Market, PredEvent } from '../api'
import { useNow, useOrderbook } from '../hooks'
import { buildChecks, MIN_ORDER_USD } from '../lib/checks'
import {
  annualizedLabel,
  cents,
  compactUsd,
  dateLabel,
  durationLabel,
  microToUsd,
  num,
  pct,
  signedPct,
  signedUsd,
  usd,
} from '../lib/format'
import { lockup, quoteBuy, type Check, type Quote, type Side } from '../lib/quote'
import { analyzeRules } from '../lib/rules'
import { useWallet } from '../wallet'
import { flagsEnabled } from '../flags'
import { FlagsPanel } from './FlagsPanel'
import { PoolPanel } from './PoolPanel'
import { OrderDialog } from './OrderDialog'
import { RulesPanel } from './RulesPanel'

const PRESETS = [25, 100, 500, 2500]
const BENCHMARK_RATE = 0.04

const yesPrice = (m: Market) => microToUsd(m.pricing?.buyYesPriceUsd)

interface Props {
  event: PredEvent
  marketId: string | null
  onMarket: (marketId: string) => void
  /** Amount to start with, when the market was opened from another screen with a figure in mind. */
  initialAmount?: number | null
}

export function MarketView({ event, marketId, onMarket, initialAmount }: Props) {
  const markets = useMemo(() => {
    const all = event.markets ?? []
    const open = all.filter((m) => m.status === 'open')
    return [...(open.length ? open : all)].sort((a, b) => yesPrice(b) - yesPrice(a))
  }, [event])

  const market = markets.find((m) => m.marketId === marketId) ?? markets[0] ?? null
  const [side, setSide] = useState<Side>('yes')
  const [amountText, setAmountText] = useState(initialAmount ? String(initialAmount) : '100')
  const amount = Math.max(0, Number(amountText.replace(/[^0-9.]/g, '')) || 0)

  useEffect(() => {
    if (market && market.marketId !== marketId) onMarket(market.marketId)
  }, [market, marketId, onMarket])

  const wallet = useWallet()
  const [ordering, setOrdering] = useState(false)
  const book = useOrderbook(market?.marketId ?? null)
  const quote = useMemo(() => (book.data ? quoteBuy(book.data, side, amount) : null), [book.data, side, amount])
  const rules = useMemo(() => analyzeRules(market?.rulesPrimary ?? '', market?.rulesSecondary ?? ''), [market])

  if (!market) {
    return (
      <div className="empty">
        <h2>No open markets</h2>
        <p>This event has no markets that are open for trading right now.</p>
      </div>
    )
  }

  const labels = { yes: market.outcomes?.[0] ?? 'Yes', no: market.outcomes?.[1] ?? 'No' }
  const lock = quote ? lockup(market.closeTime, quote.roi, quote.totalCost, BENCHMARK_RATE) : null
  const checks = quote && lock ? buildChecks(quote, lock, rules, BENCHMARK_RATE) : null
  const closeMs = market.closeTime ? market.closeTime * 1000 : null
  const multi = markets.length > 1
  const question = multi && market.title ? `${event.metadata.title} ${market.title}` : event.metadata.title

  return (
    <article className="market">
      <header className="market-head">
        <p className="eyebrow">
          {event.category}
          <span className="dot-sep" />
          {compactUsd(microToUsd(event.volumeUsd))} traded
          {closeMs && (
            <>
              <span className="dot-sep" />
              closes {dateLabel(closeMs)}
            </>
          )}
        </p>
        <h1>{event.metadata.title}</h1>
      </header>

      {multi && (
        <section className="outcomes" aria-label="Outcomes">
          <p className="label">
            Outcome <span className="muted">{markets.length} in this event</span>
          </p>
          <ul>
            {markets.map((m) => {
              const p = yesPrice(m)
              return (
                <li key={m.marketId}>
                  <button
                    className={'outcome' + (m.marketId === market.marketId ? ' is-selected' : '')}
                    onClick={() => onMarket(m.marketId)}
                    aria-pressed={m.marketId === market.marketId}
                  >
                    <span className="outcome-title">{m.title || 'Yes / No'}</span>
                    <span className="outcome-bar" aria-hidden="true">
                      <span style={{ width: `${Math.min(100, p * 100)}%` }} />
                    </span>
                    <span className="outcome-price">{p > 0 ? pct(p, 0) : 'n/a'}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <section className="ticket" aria-label="Your trade">
        <div className="ticket-field">
          <span className="label">I think</span>
          <div className="segmented" role="radiogroup" aria-label="Side">
            {(['yes', 'no'] as const).map((s) => {
              const price = microToUsd(s === 'yes' ? market.pricing?.buyYesPriceUsd : market.pricing?.buyNoPriceUsd)
              return (
                <button
                  key={s}
                  role="radio"
                  aria-checked={side === s}
                  className={`seg seg-${s}` + (side === s ? ' is-on' : '')}
                  onClick={() => setSide(s)}
                >
                  <span>{labels[s]}</span>
                  <span className="seg-price">{price > 0 ? cents(price) : ''}</span>
                </button>
              )
            })}
          </div>
        </div>
        <div className="ticket-field">
          <label className="label" htmlFor="amount">
            I want to spend
          </label>
          <div className="amount">
            <span>$</span>
            <input
              id="amount"
              inputMode="decimal"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value.replace(/[^0-9.]/g, ''))}
              aria-describedby="amount-hint"
            />
          </div>
        </div>
        <div className="presets" aria-label="Quick amounts">
          {PRESETS.map((p) => (
            <button key={p} className={'preset' + (amount === p ? ' is-on' : '')} onClick={() => setAmountText(String(p))}>
              ${p.toLocaleString('en-US')}
            </button>
          ))}
        </div>
        <p className="ticket-q" id="amount-hint">
          {question}
        </p>
      </section>

      {amount > 0 && amount < MIN_ORDER_USD && (
        <p className="banner banner-warn">Jupiter's minimum order is ${MIN_ORDER_USD}. The numbers below are shown for reference.</p>
      )}

      {!book.data && book.loading && <BookSkeleton />}
      {!book.data && !book.loading && book.error && (
        <div className="banner banner-fail">
          {book.error}{' '}
          <button className="link" onClick={book.refresh}>
            Try again
          </button>
        </div>
      )}
      {book.data && !quote && (
        <div className="banner banner-warn">
          {amount > 0
            ? `Nobody is selling ${labels[side]} in this market right now, so there is no price to check.`
            : 'Enter an amount to see what the trade would really cost.'}
        </div>
      )}

      {quote && lock && checks && (
        <>
          <Verdict checks={checks} fetchedAt={book.data!.fetchedAt} onRefresh={book.refresh} stale={!!book.error} />
          <div className="cards">
            <PayCard quote={quote} label={labels[side]} />
            <GetCard quote={quote} lock={lock} closeMs={closeMs} label={labels[side]} />
          </div>
        </>
      )}

      <RulesPanel report={rules} sideLabel={labels[side]} />

      {flagsEnabled && <FlagsPanel key={market.marketId} marketId={market.marketId} />}

      {flagsEnabled && (
        <PoolPanel key={`pool:${market.marketId}`} marketId={market.marketId} closeTime={market.closeTime} clarity={rules.clarity} />
      )}

      <footer className="market-foot">
        {quote && checks && (
          <button className="btn" disabled={!wallet.account || amount < MIN_ORDER_USD} onClick={() => setOrdering(true)}>
            {wallet.account ? `Review trade: ${usd(amount)} on ${labels[side]}` : 'Connect a wallet to place this trade'}
          </button>
        )}
        <a className="btn btn-quiet" href={`https://jup.ag/prediction/${event.eventId}`} target="_blank" rel="noreferrer noopener">
          Open on Jupiter
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6 3h7v7M13 3 4 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </a>
        <p>
          Checking a trade needs no wallet. To place one you review it, confirm it, then approve it in your own wallet.
          Nothing is sent before that. Orders settle on Solana through Jupiter. Fineprint is not financial advice.
        </p>
      </footer>

      {ordering && quote && checks && (
        <OrderDialog
          marketId={market.marketId}
          question={question}
          sideLabel={labels[side]}
          isYes={side === 'yes'}
          amount={amount}
          quote={quote}
          checks={checks}
          onClose={() => setOrdering(false)}
        />
      )}
    </article>
  )
}

function Verdict({
  checks,
  fetchedAt,
  onRefresh,
  stale,
}: {
  checks: Check[]
  fetchedAt: number
  onRefresh: () => void
  stale: boolean
}) {
  const now = useNow(1000)
  const passed = checks.filter((c) => c.status === 'pass').length
  const fails = checks.filter((c) => c.status === 'fail').length
  const tone = fails > 0 ? 'fail' : passed === checks.length ? 'pass' : 'warn'
  const age = Math.max(0, Math.round((now - fetchedAt) / 1000))
  return (
    <section className={`verdict verdict-${tone}`} aria-label="Checks">
      <header>
        <div>
          <p className="eyebrow">Before you bet</p>
          <h2>
            {passed} of {checks.length} checks passed
          </h2>
        </div>
        <p className="updated">
          {stale ? 'Refresh failed, showing last prices' : `Live order book, updated ${age < 2 ? 'just now' : `${age}s ago`}`}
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

export function StatusIcon({ status }: { status: Check['status'] }) {
  return (
    <span className={`status status-${status}`} aria-label={status === 'pass' ? 'Passed' : status === 'warn' ? 'Caution' : 'Failed'}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        {status === 'pass' && <path d="m4 8.5 2.6 2.6L12 5.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />}
        {status === 'warn' && <path d="M8 4v5M8 11.6v.1" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />}
        {status === 'fail' && <path d="m5 5 6 6M11 5l-6 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />}
      </svg>
    </span>
  )
}

export function Row({ label, value, sub, strong, tone }: { label: string; value: string; sub?: string; strong?: boolean; tone?: string }) {
  return (
    <div className={'row' + (strong ? ' is-strong' : '')}>
      <dt>
        {label}
        {sub && <span className="row-sub">{sub}</span>}
      </dt>
      <dd className={tone ? `tone-${tone}` : undefined}>{value}</dd>
    </div>
  )
}

function PayCard({ quote: q, label }: { quote: Quote; label: string }) {
  // Square-root scale so one very large level does not flatten the rest.
  const maxQty = Math.sqrt(Math.max(...q.fills.map((f) => f.available)))
  return (
    <section className="card" aria-labelledby="pay-h">
      <header className="card-head">
        <div>
          <p className="eyebrow">What you pay</p>
          <h2 id="pay-h">{usd(q.totalCost)}</h2>
        </div>
        <span className={`pill pill-${q.frictionPct > 0.05 ? 'fail' : q.frictionPct > 0.02 ? 'warn' : 'pass'}`}>
          {pct(q.frictionPct)} in costs
        </span>
      </header>

      <dl className="rows">
        <Row label={`${num(q.contracts)} ${label} contracts`} sub={`average ${cents(q.avgPrice)} each`} value={usd(q.spent)} />
        <Row label="Trading fees" sub="estimated from real filled orders" value={usd(q.fee)} />
        <Row label="Total you pay" value={usd(q.totalCost)} strong />
      </dl>

      <p className="label section-label">Where the cost comes from</p>
      <dl className="rows rows-quiet">
        <Row label="Spread" sub={`fair price ${cents(q.mid)}, best offer ${cents(q.bestAsk)}`} value={usd(q.spreadCost)} />
        <Row
          label="Slippage"
          sub={q.levelsUsed > 1 ? `your order runs up to ${cents(q.worstPrice)}` : 'fills at the best offer'}
          value={usd(q.slippageCost)}
        />
        <Row label="Flat fee" sub="2% of the trade" value={usd(q.feeProtocol)} />
        <Row label="Price-based fee" sub="highest near 50¢, lowest near 0¢ and $1" value={usd(q.feeVenue)} />
        <Row label="Cost of getting in" value={`${usd(q.friction)} (${pct(q.frictionPct)})`} strong />
      </dl>

      <p className="label section-label">Order book you would buy from</p>
      <table className="book">
        <thead>
          <tr>
            <th>Price</th>
            <th>On offer</th>
            <th>You take</th>
          </tr>
        </thead>
        <tbody>
          {q.fills.slice(0, 6).map((f) => (
            <tr key={f.price} className={f.take > 0 ? 'is-hit' : undefined}>
              <td>{cents(f.price)}</td>
              <td>
                <span className="depth">
                  <span className="depth-all" style={{ width: `${(Math.sqrt(f.available) / maxQty) * 100}%` }} />
                  <span className="depth-take" style={{ width: `${(Math.sqrt(f.take) / maxQty) * 100}%` }} />
                </span>
                <span className="depth-num">{num(f.available, 0)}</span>
              </td>
              <td>{f.take > 0 ? num(f.take) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!q.filled && (
        <p className="banner banner-fail in-card">
          The book only holds {usd(q.depthUsd)} of {label} offers. {usd(q.budget - q.spent)} of your order would not fill.
        </p>
      )}
    </section>
  )
}

function GetCard({
  quote: q,
  lock,
  closeMs,
  label,
}: {
  quote: Quote
  lock: ReturnType<typeof lockup>
  closeMs: number | null
  label: string
}) {
  const market = Math.min(100, Math.max(0, q.mid * 100))
  const need = Math.min(100, Math.max(0, q.breakeven * 100))
  return (
    <section className="card" aria-labelledby="get-h">
      <header className="card-head">
        <div>
          <p className="eyebrow">What you get</p>
          <h2 id="get-h">
            {usd(q.payout)} <span className="h-sub">if {label} wins</span>
          </h2>
        </div>
        <span className="pill pill-neutral">{signedPct(q.roi, q.roi >= 1 ? 0 : 1)}</span>
      </header>

      <dl className="rows">
        <Row label={`If ${label} wins`} sub="each contract pays $1, no fee to claim" value={signedUsd(q.profit)} tone="pass" />
        <Row label={`If ${label} loses`} sub="contracts expire worthless" value={signedUsd(-q.totalCost)} tone="fail" />
      </dl>

      <p className="label section-label">How often you need to be right</p>
      <div className="scale" role="img" aria-label={`Market says ${pct(q.mid)}, you break even at ${pct(q.breakeven)}`}>
        <div className="scale-track">
          <span className="scale-gap" style={{ left: `${market}%`, width: `${Math.max(0, need - market)}%` }} />
          <span className="scale-mark scale-market" style={{ left: `${market}%` }} />
          <span className="scale-mark scale-need" style={{ left: `${need}%` }} />
        </div>
        <div className="scale-legend">
          <span>
            <i className="key key-market" /> Market says {pct(q.mid)}
          </span>
          <span>
            <i className="key key-need" /> You break even at {pct(q.breakeven)}
          </span>
        </div>
      </div>

      <p className="label section-label">How long your money is tied up</p>
      <dl className="rows rows-quiet">
        <Row
          label="Locked until the market closes"
          sub={closeMs ? dateLabel(closeMs) : 'no close date listed'}
          value={lock.days === null ? 'Unknown' : durationLabel(lock.days)}
        />
        <Row
          label="Return per year, if you win"
          value={lock.annualized === null ? 'Under a day' : annualizedLabel(lock.annualized)}
        />
        {lock.benchmarkProfit !== null && lock.days !== null && lock.days >= 1 && (
          <Row
            label={`Same money at ${pct(BENCHMARK_RATE, 0)} savings`}
            sub="no risk, same period"
            value={signedUsd(lock.benchmarkProfit)}
          />
        )}
        <Row
          label="If you sold straight back"
          sub={q.exitFilled ? `a ${pct(q.exitLossPct)} round-trip loss` : 'not enough buyers to exit in full'}
          value={usd(q.exitValue)}
        />
      </dl>
      <p className="footnote">Payout arrives after the market resolves, which can be later than the close date.</p>
    </section>
  )
}

function BookSkeleton() {
  return (
    <div className="cards" aria-hidden="true">
      <div className="card is-skeleton">
        <span className="sk sk-title" />
        <span className="sk sk-line" />
        <span className="sk sk-line" />
        <span className="sk sk-line" />
      </div>
      <div className="card is-skeleton">
        <span className="sk sk-title" />
        <span className="sk sk-line" />
        <span className="sk sk-line" />
        <span className="sk sk-line" />
      </div>
    </div>
  )
}
