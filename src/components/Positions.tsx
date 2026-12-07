import { useEffect, useState } from 'react'
import { getMarket, getOrderbook, listPositions, recentTraders, type Position } from '../api'
import { dateLabel, durationLabel, microToUsd, num, pct, signedUsd, usd } from '../lib/format'
import { quoteExit } from '../lib/quote'
import { analyzeRules, type RulesReport } from '../lib/rules'
import { isSolanaAddress, shortAddress, useWallet } from '../wallet'

interface Checked {
  position: Position
  contracts: number
  cost: number
  feesPaid: number
  markValue: number | null
  payout: number
  exit: ReturnType<typeof quoteExit> | null
  rules: RulesReport | null
  daysLeft: number | null
}

type Load =
  | { state: 'idle' }
  | { state: 'loading'; address: string }
  | { state: 'error'; address: string; message: string }
  | { state: 'done'; address: string; rows: Checked[]; skipped: number }

const MAX_CHECKED = 12

async function checkWallet(address: string, signal: AbortSignal): Promise<{ rows: Checked[]; skipped: number }> {
  const all = await listPositions(address, signal)
  const open = all.filter((p) => !p.claimed && Number(p.contractsDecimal) > 0)
  const picked = open.slice(0, MAX_CHECKED)
  const rows = await Promise.all(
    picked.map(async (position): Promise<Checked> => {
      const contracts = Number(position.contractsDecimal)
      const isOpen = position.marketMetadata?.status === 'open'
      // One failed lookup should not blank the whole wallet, so each falls back to null.
      const [book, market] = await Promise.all([
        isOpen ? getOrderbook(position.marketId, signal).catch(() => null) : null,
        getMarket(position.marketId, signal).catch(() => null),
      ])
      const close = position.settlementDate ?? position.marketMetadata?.closeTime ?? null
      return {
        position,
        contracts,
        cost: microToUsd(position.totalCostUsd),
        feesPaid: microToUsd(position.feesPaidUsd),
        markValue: position.valueUsd === null ? null : microToUsd(position.valueUsd),
        payout: microToUsd(position.payoutUsd),
        exit: book ? quoteExit(book, position.isYes ? 'yes' : 'no', contracts) : null,
        rules: market ? analyzeRules(market.rulesPrimary, market.rulesSecondary) : null,
        daysLeft: close ? (close * 1000 - Date.now()) / 86_400_000 : null,
      }
    }),
  )
  return { rows, skipped: open.length - picked.length }
}

interface Props {
  address: string | null
  onAddress: (address: string | null) => void
  onOpenMarket: (eventId: string, marketId: string) => void
}

export function Positions({ address, onAddress, onOpenMarket }: Props) {
  const wallet = useWallet()
  const [input, setInput] = useState(address ?? '')
  const [load, setLoad] = useState<Load>({ state: 'idle' })
  const [finding, setFinding] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    if (!address) {
      setLoad({ state: 'idle' })
      return
    }
    const ctl = new AbortController()
    setInput(address)
    setLoad({ state: 'loading', address })
    checkWallet(address, ctl.signal)
      .then(({ rows, skipped }) => setLoad({ state: 'done', address, rows, skipped }))
      .catch((e) => {
        if (ctl.signal.aborted) return
        setLoad({ state: 'error', address, message: e instanceof Error ? e.message : 'Could not load this wallet.' })
      })
    return () => ctl.abort()
  }, [address])

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const value = input.trim()
    if (!isSolanaAddress(value)) {
      setNote('That does not look like a Solana wallet address.')
      return
    }
    setNote(null)
    onAddress(value)
  }

  // Lets someone without a wallet see the check working on real, public activity.
  async function useLiveExample() {
    setFinding(true)
    setNote(null)
    try {
      const traders = await recentTraders()
      for (const owner of traders.slice(0, 5)) {
        const positions = await listPositions(owner)
        if (positions.some((p) => !p.claimed && p.marketMetadata?.status === 'open')) {
          onAddress(owner)
          return
        }
      }
      setNote('No recent trader has open positions right now. Try again in a minute.')
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Could not load recent traders.')
    } finally {
      setFinding(false)
    }
  }

  const connected = wallet.account?.address ?? null

  return (
    <article className="market positions">
      <header className="market-head">
        <p className="eyebrow">Wallet check</p>
        <h1>What are your open bets really worth?</h1>
        <p className="lede">
          Enter any Solana wallet. Fineprint reads its prediction positions from Jupiter, then works out what each one
          would return if you sold it into today's order book, and how clearly its rules are written.
        </p>
      </header>

      <form className="ticket wallet-form" onSubmit={submit}>
        <div className="ticket-field grow">
          <label className="label" htmlFor="wallet-address">
            Solana wallet address
          </label>
          <input
            id="wallet-address"
            className="text-input"
            placeholder="Paste a wallet address"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <button className="btn" type="submit">
          Check wallet
        </button>
        <div className="wallet-alt">
          {connected && connected !== address && (
            <button type="button" className="link plain" onClick={() => onAddress(connected)}>
              Use my connected wallet ({shortAddress(connected)})
            </button>
          )}
          <button type="button" className="link plain" onClick={useLiveExample} disabled={finding}>
            {finding ? 'Finding an active wallet...' : 'No wallet? Check the most recent trader on Jupiter'}
          </button>
        </div>
        {note && <p className="banner banner-warn wide">{note}</p>}
      </form>

      {load.state === 'loading' && (
        <div className="cards" aria-busy="true">
          <div className="card is-skeleton">
            <span className="sk sk-title" />
            <span className="sk sk-line" />
            <span className="sk sk-line" />
          </div>
          <div className="card is-skeleton">
            <span className="sk sk-title" />
            <span className="sk sk-line" />
            <span className="sk sk-line" />
          </div>
        </div>
      )}

      {load.state === 'error' && <p className="banner banner-fail">{load.message}</p>}

      {load.state === 'done' && load.rows.length === 0 && (
        <div className="empty">
          <h2>No open positions</h2>
          <p>
            {shortAddress(load.address)} holds no open prediction positions on Jupiter. Check a trade first to see what
            one would cost.
          </p>
        </div>
      )}

      {load.state === 'done' && load.rows.length > 0 && <Results load={load} onOpenMarket={onOpenMarket} />}
    </article>
  )
}

function Results({
  load,
  onOpenMarket,
}: {
  load: Extract<Load, { state: 'done' }>
  onOpenMarket: (eventId: string, marketId: string) => void
}) {
  const { rows, address, skipped } = load
  const paid = rows.reduce((s, r) => s + r.cost + r.feesPaid, 0)
  const fees = rows.reduce((s, r) => s + r.feesPaid, 0)
  const marked = rows.reduce((s, r) => s + (r.markValue ?? 0), 0)
  const exitable = rows.filter((r) => r.exit)
  const exitNow = exitable.reduce((s, r) => s + r.exit!.net, 0)
  const exitMarked = exitable.reduce((s, r) => s + (r.markValue ?? 0), 0)
  const haircut = exitMarked > 0 ? 1 - exitNow / exitMarked : 0
  const unclear = rows.filter((r) => r.rules?.clarity === 'high' || r.rules?.clarity === 'none')
  const stuck = rows.filter((r) => r.markValue !== null && r.exit && !r.exit.filled)
  const halted = rows.filter((r) => r.markValue === null).length
  const flagged = new Set([...unclear, ...stuck]).size

  return (
    <>
      <section className="verdict verdict-neutral" aria-label="Wallet summary">
        <header>
          <div>
            <p className="eyebrow">
              {rows.length} open {rows.length === 1 ? 'position' : 'positions'}
              <span className="dot-sep" />
              <a href={`https://solscan.io/account/${address}`} target="_blank" rel="noreferrer noopener">
                {shortAddress(address)} on Solscan
              </a>
            </p>
            <h2>
              Shown as {usd(marked)}. Sells for {usd(exitNow)}.
            </h2>
          </div>
        </header>
        <dl className="stats">
          <div>
            <dt>Paid in, with fees</dt>
            <dd>{usd(paid)}</dd>
            <p>{usd(fees)} of that was fees</p>
          </div>
          <div>
            <dt>Value at the quoted price</dt>
            <dd>{usd(marked)}</dd>
            <p>what a portfolio screen shows</p>
          </div>
          <div>
            <dt>Cash if you sold now</dt>
            <dd>{usd(exitNow)}</dd>
            <p>{haircut > 0.0005 ? `${pct(haircut)} below the quoted value` : 'in line with the quoted value'}</p>
          </div>
          <div>
            <dt>Needs a second look</dt>
            <dd>{flagged}</dd>
            <p>
              {unclear.length} with high-ambiguity rules, {stuck.length} hard to sell
              {halted > 0 && `, ${halted} no longer trading`}
            </p>
          </div>
        </dl>
      </section>

      <ul className="position-list">
        {rows.map((r) => (
          <PositionRow key={r.position.pubkey} row={r} onOpenMarket={onOpenMarket} />
        ))}
      </ul>
      {skipped > 0 && <p className="footnote">Showing the first {rows.length} positions. {skipped} more were not checked.</p>}
      <p className="footnote">
        Positions and fees come from Jupiter's records of this wallet's Solana transactions. Sale values are worked out
        from the live order book, with fees estimated at 2% of the trade plus a price-based fee.
      </p>
    </>
  )
}

const CLARITY_PILL: Record<RulesReport['clarity'], { label: string; tone: string }> = {
  clear: { label: 'Clear rules', tone: 'pass' },
  some: { label: 'Some ambiguity', tone: 'warn' },
  high: { label: 'High ambiguity', tone: 'fail' },
  none: { label: 'No rules', tone: 'fail' },
}

function PositionRow({ row, onOpenMarket }: { row: Checked; onOpenMarket: (eventId: string, marketId: string) => void }) {
  const { position: p, exit, rules } = row
  const option = p.marketMetadata?.marketOptions?.find((o) => o.buyYes === p.isYes)?.label
  const side = option ?? (p.isYes ? 'Yes' : 'No')
  const paid = row.cost + row.feesPaid
  const title = p.marketMetadata?.title && p.marketMetadata.title !== side ? p.marketMetadata.title : null
  // No quoted value means trading has stopped and the position is waiting to settle.
  const halted = row.markValue === null
  const topRisk = rules?.findings.find((f) => f.level === 'risk' || f.level === 'warn')

  return (
    <li className="card position">
      <header className="position-head">
        <div>
          <p className="eyebrow">
            {p.eventMetadata?.category}
            {row.daysLeft !== null && (
              <>
                <span className="dot-sep" />
                {row.daysLeft > 0 ? `settles in ${durationLabel(row.daysLeft)}` : 'awaiting settlement'}
              </>
            )}
          </p>
          <h3>{p.eventMetadata?.title}</h3>
          <p className="position-sub">
            <span className={`side side-${p.isYes ? 'yes' : 'no'}`}>{side}</span>
            {title && <span>{title}</span>}
            <span>
              {num(row.contracts, 2)} contracts at {(microToUsd(p.avgPriceUsd) * 100).toFixed(1)}¢
            </span>
          </p>
        </div>
        <div className="position-pills">
          {rules && <span className={`pill pill-${CLARITY_PILL[rules.clarity].tone}`}>{CLARITY_PILL[rules.clarity].label}</span>}
          {!halted && exit && !exit.filled && <span className="pill pill-fail">Hard to sell</span>}
          {halted && <span className="pill pill-neutral">Trading stopped</span>}
        </div>
      </header>

      <dl className="position-stats">
        <div>
          <dt>You paid</dt>
          <dd>{usd(paid)}</dd>
          <p>incl. {usd(row.feesPaid)} fees</p>
        </div>
        <div>
          <dt>Quoted value</dt>
          <dd>{row.markValue === null ? 'n/a' : usd(row.markValue)}</dd>
          <p>{row.markValue === null ? 'trading has stopped' : signedUsd(row.markValue - paid) + ' vs paid'}</p>
        </div>
        <div>
          <dt>Sell now</dt>
          <dd>{exit && !halted ? usd(exit.net) : 'n/a'}</dd>
          <p className={halted || !exit ? undefined : exit.net - paid < 0 ? 'tone-fail' : 'tone-pass'}>
            {halted
              ? 'waiting to settle'
              : exit
              ? exit.filled
                ? signedUsd(exit.net - paid) + ' after fees'
                : `only ${num(exit.sold, 1)} of ${num(row.contracts, 1)} can sell`
              : 'no order book'}
          </p>
        </div>
        <div>
          <dt>If it wins</dt>
          <dd>{usd(row.payout)}</dd>
          <p className="tone-pass">{signedUsd(row.payout - paid)}</p>
        </div>
      </dl>

      {topRisk && (
        <p className="position-flag">
          <strong>{topRisk.title}.</strong> {topRisk.quote ? `"${topRisk.quote}"` : topRisk.detail}
        </p>
      )}

      <footer className="position-foot">
        <button className="link plain" onClick={() => onOpenMarket(p.eventId, p.marketId)}>
          Open the full check for this market
        </button>
        <a href={`https://solscan.io/account/${p.pubkey}`} target="_blank" rel="noreferrer noopener">
          Position account {shortAddress(p.pubkey)}
        </a>
        <span className="muted">opened {dateLabel(p.openedAt * 1000)}</span>
      </footer>
    </li>
  )
}
