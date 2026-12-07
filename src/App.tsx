import { useCallback, useEffect, useState } from 'react'
import { Browser } from './components/Browser'
import { MarketView } from './components/MarketView'
import { PerpsView } from './components/PerpsView'
import { Positions } from './components/Positions'
import { WalletButton } from './components/WalletButton'
import { useDebounced, useEvent, useEvents } from './hooks'

type View = 'trade' | 'perps' | 'positions'

interface Route {
  view: View
  eventId: string | null
  marketId: string | null
  wallet: string | null
  /** Amount carried into the trade check from another screen. Not kept in the URL. */
  amount: number | null
}

function readUrl(): Route {
  const p = new URLSearchParams(window.location.search)
  return {
    view: p.get('view') === 'positions' ? 'positions' : p.get('view') === 'perps' ? 'perps' : 'trade',
    eventId: p.get('event'),
    marketId: p.get('market'),
    // The wallet being checked is kept out of the URL on purpose, so it never lands in history or logs.
    wallet: null,
    amount: null,
  }
}

const NAV: { view: View; label: string; short: string }[] = [
  { view: 'trade', label: 'Check a prediction', short: 'Predictions' },
  { view: 'perps', label: 'Check a perp', short: 'Perps' },
  { view: 'positions', label: 'My positions', short: 'Positions' },
]

export default function App() {
  const [category, setCategory] = useState('all')
  const [query, setQuery] = useState('')
  const [route, setRoute] = useState<Route>(readUrl)
  const [showList, setShowList] = useState(false)

  const events = useEvents(category, useDebounced(query, 350))
  const event = useEvent(route.eventId)

  // Land on the busiest market so the first screen is never empty.
  const firstEventId = events.data?.[0]?.eventId
  useEffect(() => {
    if (firstEventId) setRoute((r) => (r.eventId ? r : { ...r, eventId: firstEventId }))
  }, [firstEventId])

  useEffect(() => {
    const p = new URLSearchParams()
    if (route.view !== 'trade') {
      p.set('view', route.view)
    } else {
      if (route.eventId) p.set('event', route.eventId)
      if (route.marketId) p.set('market', route.marketId)
    }
    window.history.replaceState(null, '', p.toString() ? `?${p}` : window.location.pathname)
  }, [route])

  const selectEvent = useCallback((eventId: string) => {
    setRoute((r) => ({ ...r, view: 'trade', eventId, marketId: null, amount: null }))
    setShowList(false)
    window.scrollTo({ top: 0 })
  }, [])

  const selectMarket = useCallback((marketId: string) => {
    setRoute((r) => (r.marketId === marketId ? r : { ...r, marketId }))
  }, [])

  const openMarket = useCallback((eventId: string, marketId: string, amount?: number) => {
    setRoute((r) => ({ ...r, view: 'trade', eventId, marketId, amount: amount ?? null }))
    window.scrollTo({ top: 0 })
  }, [])

  const setView = (view: View) => {
    setRoute((r) => ({ ...r, view }))
    setShowList(false)
    window.scrollTo({ top: 0 })
  }

  const checkWallet = useCallback((wallet: string | null) => {
    setRoute((r) => ({ ...r, view: 'positions', wallet }))
  }, [])

  const onTrade = route.view === 'trade'
  // While a newly chosen event loads, the previous one is still in memory. Never show it under the new address.
  const current = event.data && event.data.eventId === route.eventId ? event.data : null

  return (
    <div className={'app' + (showList && onTrade ? ' show-list' : '') + (onTrade ? '' : ' no-browser')}>
      <header className="topbar">
        <a className="brand" href={window.location.pathname}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="4" fill="currentColor" />
            <path d="M8 9h8M8 12.5h8M8 16h4.5" stroke="#f6f5f1" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <span className="brand-name">Fineprint</span>
        </a>
        <nav className="nav" aria-label="Sections">
          {NAV.map((n) => (
            <button key={n.view} className={route.view === n.view ? 'is-on' : ''} onClick={() => setView(n.view)} aria-current={route.view === n.view ? 'page' : undefined}>
              <span className="wide-only">{n.label}</span>
              <span className="narrow-only">{n.short}</span>
            </button>
          ))}
        </nav>
        <p className="source">
          <span className="live-dot" /> Live from Jupiter {route.view === 'perps' ? 'Perps' : 'Predict'} on Solana
        </p>
        {onTrade && (
          <button className="list-toggle" onClick={() => setShowList((v) => !v)} aria-expanded={showList}>
            {showList ? 'Close' : 'Markets'}
          </button>
        )}
        <WalletButton onCheckPositions={checkWallet} />
      </header>

      <div className="layout">
        {onTrade && (
          <Browser
            events={events}
            category={category}
            onCategory={setCategory}
            query={query}
            onQuery={setQuery}
            selectedId={route.eventId}
            onSelect={selectEvent}
          />
        )}
        <main className="main">
          {route.view === 'positions' && <Positions address={route.wallet} onAddress={checkWallet} onOpenMarket={openMarket} />}
          {route.view === 'perps' && <PerpsView onOpenMarket={openMarket} />}
          {onTrade && event.error && (
            <div className="empty">
              <h2>Could not load this market</h2>
              <p>{event.error}</p>
            </div>
          )}
          {onTrade && !event.error && !current && (
            <div className="market is-loading" aria-busy="true">
              <span className="sk sk-eyebrow" />
              <span className="sk sk-h1" />
              <span className="sk sk-block" />
              <span className="sk sk-block" />
            </div>
          )}
          {onTrade && !event.error && current && (
            <MarketView key={`${current.eventId}:${route.amount ?? ''}`} event={current} marketId={route.marketId} onMarket={selectMarket} initialAmount={route.amount} />
          )}
        </main>
      </div>
    </div>
  )
}
