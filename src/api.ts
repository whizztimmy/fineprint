// Thin client for the Jupiter Prediction Market API (Solana).
// Docs: https://developers.jup.ag/docs/prediction

const BASE = 'https://api.jup.ag/prediction/v1'
const API_KEY = import.meta.env.VITE_JUP_API_KEY as string | undefined

export interface Pricing {
  buyYesPriceUsd: number | null
  sellYesPriceUsd: number | null
  buyNoPriceUsd: number | null
  sellNoPriceUsd: number | null
  volume: number | null
}

export interface Market {
  marketId: string
  provider: string
  status: string
  result: string | null
  title: string
  openTime: number | null
  closeTime: number | null
  rulesPrimary: string
  rulesSecondary: string
  pricing: Pricing
  outcomes?: string[]
}

export interface PredEvent {
  eventId: string
  isActive: boolean
  isLive: boolean
  category: string
  subcategory: string
  tags: string[]
  metadata: {
    title: string
    subtitle?: string
    imageUrl?: string
    closeTime?: string
    slug?: string
  }
  volumeUsd: string
  volume24hr: string
  closeCondition: string
  markets?: Market[]
}

export interface Level {
  price: number // dollars, 0 to 1
  qty: number // contracts
}

export interface Book {
  yesBids: Level[]
  noBids: Level[]
  fetchedAt: number
}

export class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, message: string, code = '') {
    super(message)
    this.status = status
    this.code = code
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function request<T>(path: string, init?: RequestInit, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {}
  if (API_KEY) headers['x-api-key'] = API_KEY
  if (init?.body) headers['Content-Type'] = 'application/json'
  const isRead = !init?.method || init.method === 'GET'

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(BASE + path, { ...init, signal, headers })
    if (res.ok) return res.json() as Promise<T>
    // Reads are safe to repeat, so wait out a rate limit instead of failing the screen.
    if (res.status === 429 && isRead && attempt < 2) {
      await sleep(1500 * (attempt + 1))
      continue
    }
    let detail = ''
    let code = ''
    try {
      const body = await res.json()
      detail = typeof body?.message === 'string' ? body.message : ''
      code = typeof body?.code === 'string' ? body.code : ''
    } catch {
      // No JSON body: fall back to the status code below.
    }
    const message =
      res.status === 429
        ? 'Jupiter is rate limiting requests. Wait a few seconds and try again.'
        : detail || `Jupiter returned an error (${res.status}).`
    throw new ApiError(res.status, message, code)
  }
}

const get = <T>(path: string, signal?: AbortSignal) => request<T>(path, undefined, signal)

export const CATEGORIES = [
  { id: 'all', label: 'Trending' },
  { id: 'crypto', label: 'Crypto' },
  { id: 'politics', label: 'Politics' },
  { id: 'economics', label: 'Economics' },
  { id: 'finance', label: 'Finance' },
  { id: 'sports', label: 'Sports' },
  { id: 'tech', label: 'Tech' },
  { id: 'culture', label: 'Culture' },
] as const

export async function listEvents(category: string, signal?: AbortSignal): Promise<PredEvent[]> {
  // Nested markets make this response about 100x larger, so the list skips them.
  const params = new URLSearchParams({ filter: 'trending', start: '0', end: '30', includeMarkets: 'false' })
  if (category !== 'all') params.set('category', category)
  const json = await get<{ data: PredEvent[] }>(`/events?${params}`, signal)
  return json.data ?? []
}

export async function searchEvents(query: string, signal?: AbortSignal): Promise<PredEvent[]> {
  const params = new URLSearchParams({ query, limit: '30' })
  const json = await get<{ data: PredEvent[] }>(`/events/search?${params}`, signal)
  return json.data ?? []
}

export async function getEvent(eventId: string, signal?: AbortSignal): Promise<PredEvent> {
  return get<PredEvent>(`/events/${encodeURIComponent(eventId)}?includeMarkets=true`, signal)
}

interface RawBook {
  yes?: [number, number][]
  no?: [number, number][]
  yes_dollars?: [string, number][]
  no_dollars?: [string, number][]
}

function parseSide(dollars?: [string, number][], cents?: [number, number][]): Level[] {
  if (dollars && dollars.length) {
    return dollars.map(([p, q]) => ({ price: Number(p), qty: Number(q) }))
  }
  return (cents ?? []).map(([p, q]) => ({ price: p / 100, qty: Number(q) }))
}

export async function getOrderbook(marketId: string, signal?: AbortSignal): Promise<Book> {
  const raw = await get<RawBook>(`/orderbook/${encodeURIComponent(marketId)}`, signal)
  return {
    yesBids: parseSide(raw.yes_dollars, raw.yes),
    noBids: parseSide(raw.no_dollars, raw.no),
    fetchedAt: Date.now(),
  }
}

export async function getMarket(marketId: string, signal?: AbortSignal): Promise<Market> {
  return get<Market>(`/markets/${encodeURIComponent(marketId)}`, signal)
}

// ---------- Wallet data: positions held on Solana ----------

export interface Position {
  /** Position account on Solana */
  pubkey: string
  ownerPubkey: string
  /** Market account on Solana */
  market: string
  marketId: string
  eventId: string
  isYes: boolean
  contractsDecimal: string
  totalCostUsd: string
  feesPaidUsd: string
  avgPriceUsd: string
  markPriceUsd: string | null
  sellPriceUsd: string | null
  valueUsd: string | null
  payoutUsd: string
  settlementDate: number | null
  claimable: boolean
  claimed: boolean
  openedAt: number
  eventMetadata: { title: string; category: string; closeTime?: number }
  marketMetadata: {
    title: string
    status: string
    result: string | null
    closeTime: number | null
    marketOptions?: { label: string; buyYes: boolean }[]
  }
}

export async function listPositions(ownerPubkey: string, signal?: AbortSignal): Promise<Position[]> {
  const params = new URLSearchParams({ ownerPubkey, start: '0', end: '30' })
  const json = await get<{ data: Position[] }>(`/positions?${params}`, signal)
  return json.data ?? []
}

/** Wallets behind the most recent fills, newest first. Public on-chain activity. */
export async function recentTraders(signal?: AbortSignal): Promise<string[]> {
  const json = await get<{ data: { ownerPubkey: string }[] }>('/trades?limit=20', signal)
  return [...new Set((json.data ?? []).map((t) => t.ownerPubkey))]
}

// ---------- Orders: built by Jupiter, signed by the user's wallet ----------

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

export interface BuiltOrder {
  /** Base64 unsigned Solana transaction */
  transaction: string | null
  execution?: { context?: Record<string, unknown> } | null
  order: {
    orderPubkey: string | null
    positionPubkey: string
    contractsDecimal?: string
    contractsMicro?: string
    orderCostUsd?: string
    maxBuyPriceUsd?: string | null
    estimatedTotalFeeUsd?: string
    estimatedProtocolFeeUsd?: string
    estimatedVenueFeeUsd?: string
    slippageBps?: number
  }
}

export async function buildBuyOrder(input: {
  ownerPubkey: string
  marketId: string
  isYes: boolean
  amountUsd: number
}): Promise<BuiltOrder> {
  return request<BuiltOrder>('/orders', {
    method: 'POST',
    body: JSON.stringify({
      ownerPubkey: input.ownerPubkey,
      marketId: input.marketId,
      isYes: input.isYes,
      isBuy: true,
      depositAmount: String(Math.round(input.amountUsd * 1e6)),
      depositMint: USDC_MINT,
    }),
  })
}

export interface ExecuteResult {
  status?: string
  signature?: string
  error?: string | null
}

export async function executeOrder(signedTransaction: string, context?: Record<string, unknown>): Promise<ExecuteResult> {
  return request<ExecuteResult>('/execute', {
    method: 'POST',
    body: JSON.stringify(context ? { signedTransaction, context } : { signedTransaction }),
  })
}

export async function getOrderStatus(orderPubkey: string): Promise<{ status?: string }> {
  return get<{ status?: string }>(`/orders/status/${encodeURIComponent(orderPubkey)}`)
}
