import { useEffect, useState } from 'react'
import { getEvent, getOrderbook, listEvents, searchEvents, type Book, type PredEvent } from './api'

export interface Async<T> {
  data: T | null
  loading: boolean
  error: string | null
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

export function useEvents(category: string, query: string): Async<PredEvent[]> {
  const [state, setState] = useState<Async<PredEvent[]>>({ data: null, loading: true, error: null })
  useEffect(() => {
    const ctl = new AbortController()
    setState((s) => ({ ...s, loading: true, error: null }))
    const q = query.trim()
    const req = q.length >= 2 ? searchEvents(q, ctl.signal) : listEvents(category, ctl.signal)
    req
      .then((data) => setState({ data: data.filter((e) => e.isActive !== false), loading: false, error: null }))
      .catch((e) => {
        if (ctl.signal.aborted) return
        setState({ data: null, loading: false, error: messageOf(e) })
      })
    return () => ctl.abort()
  }, [category, query])
  return state
}

export function useEvent(eventId: string | null): Async<PredEvent> {
  const [state, setState] = useState<Async<PredEvent>>({ data: null, loading: false, error: null })
  useEffect(() => {
    if (!eventId) {
      setState({ data: null, loading: false, error: null })
      return
    }
    const ctl = new AbortController()
    setState((s) => ({ data: s.data?.eventId === eventId ? s.data : null, loading: true, error: null }))
    getEvent(eventId, ctl.signal)
      .then((data) => setState({ data, loading: false, error: null }))
      .catch((e) => {
        if (ctl.signal.aborted) return
        setState({ data: null, loading: false, error: messageOf(e) })
      })
    return () => ctl.abort()
  }, [eventId])
  return state
}

/** Orderbook for one market, refreshed on an interval while the tab is visible. */
export function useOrderbook(marketId: string | null, intervalMs = 20_000): Async<Book> & { refresh: () => void } {
  const [state, setState] = useState<Async<Book>>({ data: null, loading: false, error: null })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    setState({ data: null, loading: !!marketId, error: null })
  }, [marketId])

  useEffect(() => {
    if (!marketId) return
    const ctl = new AbortController()
    setState((s) => ({ ...s, loading: true }))
    getOrderbook(marketId, ctl.signal)
      .then((data) => setState({ data, loading: false, error: null }))
      .catch((e) => {
        if (ctl.signal.aborted) return
        // Keep the last good book on screen if a refresh fails.
        setState((s) => ({ data: s.data, loading: false, error: messageOf(e) }))
      })
    return () => ctl.abort()
  }, [marketId, tick])

  useEffect(() => {
    if (!marketId) return
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1)
    }, intervalMs)
    return () => clearInterval(t)
  }, [marketId, intervalMs])

  return { ...state, refresh: () => setTick((n) => n + 1) }
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}
