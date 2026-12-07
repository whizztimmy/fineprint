import { CATEGORIES, type PredEvent } from '../api'
import type { Async } from '../hooks'
import { compactUsd, durationLabel, microToUsd } from '../lib/format'

interface Props {
  events: Async<PredEvent[]>
  category: string
  onCategory: (id: string) => void
  query: string
  onQuery: (q: string) => void
  selectedId: string | null
  onSelect: (eventId: string) => void
}

function closesIn(e: PredEvent): string | null {
  const iso = e.metadata.closeTime
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!isFinite(ms)) return null
  const days = (ms - Date.now()) / 86_400_000
  return days <= 0 ? 'Closing' : durationLabel(days)
}

export function Browser({ events, category, onCategory, query, onQuery, selectedId, onSelect }: Props) {
  const searching = query.trim().length >= 2
  return (
    <aside className="browser" aria-label="Markets">
      <div className="browser-head">
        <label className="search">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            placeholder="Search markets"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            aria-label="Search markets"
          />
        </label>
        <div className="chips" role="tablist" aria-label="Categories">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={!searching && c.id === category}
              className={'chip' + (!searching && c.id === category ? ' is-on' : '')}
              onClick={() => {
                onQuery('')
                onCategory(c.id)
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <div className="browser-list">
        {events.loading && !events.data && (
          <ul className="event-list" aria-hidden="true">
            {Array.from({ length: 8 }, (_, i) => (
              <li key={i} className="event-row is-skeleton">
                <span className="sk sk-title" />
                <span className="sk sk-meta" />
              </li>
            ))}
          </ul>
        )}
        {events.error && <p className="list-note is-error">{events.error}</p>}
        {events.data && events.data.length === 0 && (
          <p className="list-note">{searching ? `No markets match "${query.trim()}".` : 'No open markets in this category.'}</p>
        )}
        {events.data && events.data.length > 0 && (
          <ul className={'event-list' + (events.loading ? ' is-stale' : '')}>
            {events.data.map((e) => {
              const closes = closesIn(e)
              return (
                <li key={e.eventId}>
                  <button
                    className={'event-row' + (e.eventId === selectedId ? ' is-selected' : '')}
                    onClick={() => onSelect(e.eventId)}
                    aria-current={e.eventId === selectedId}
                  >
                    <span className="event-title">{e.metadata.title}</span>
                    <span className="event-meta">
                      <span className="cap">{e.category}</span>
                      <span>{compactUsd(microToUsd(e.volumeUsd))} traded</span>
                      {closes && <span>{closes === 'Closing' ? 'Closing' : `${closes} left`}</span>}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </aside>
  )
}
