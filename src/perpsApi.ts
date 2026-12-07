// Live data for the perps check.
//
// Prices, borrow rates and quotes come from the API behind Jupiter Perps (Solana). It needs no key,
// but it is not a documented public API, so every call here is read only and failure is expected.
// Hourly price history comes from Binance's public market data, with Coinbase as a fallback.

import type { Candle, PerpMarket, PerpSide } from './lib/perps'

const PERPS = 'https://perps-api.jup.ag/v1'
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

export interface PerpState {
  price: number
  change24h: number
  /** Borrow fee per hour as a fraction of position size. */
  longBorrowRate: number
  shortBorrowRate: number
  longAvailable: number
  shortAvailable: number
  fetchedAt: number
}

async function getJson(url: string, signal?: AbortSignal, init?: RequestInit) {
  let res: Response
  try {
    res = await fetch(url, { ...init, signal })
  } catch (e) {
    if (signal?.aborted) throw e
    throw new Error('Could not reach the price service. Check your connection and try again.')
  }
  if (!res.ok) throw new Error(`The price service answered with an error (${res.status}).`)
  return res.json()
}

export async function getPerpState(market: PerpMarket, signal?: AbortSignal): Promise<PerpState> {
  const [stats, pool] = await Promise.all([
    getJson(`${PERPS}/market-stats?mint=${market.mint}`, signal),
    getJson(`${PERPS}/pool-info?mint=${market.mint}`, signal),
  ])
  const price = Number(stats.price)
  if (!(price > 0)) throw new Error('Jupiter did not return a price for this market.')
  return {
    price,
    change24h: Number(stats.priceChange24H) / 100,
    // The API gives percent per hour: "0.0014" means 0.0014% an hour.
    longBorrowRate: Number(pool.longBorrowRatePercent) / 100,
    shortBorrowRate: Number(pool.shortBorrowRatePercent) / 100,
    longAvailable: Number(pool.longAvailableLiquidity),
    shortAvailable: Number(pool.shortAvailableLiquidity),
    fetchedAt: Date.now(),
  }
}

export interface History {
  candles: Candle[]
  source: 'Binance' | 'Coinbase'
}

/** Hourly candles, oldest first. About 41 days from Binance, about 12 from the Coinbase fallback. */
export async function getHistory(market: PerpMarket, signal?: AbortSignal): Promise<History> {
  try {
    const rows = (await getJson(
      `https://data-api.binance.vision/api/v3/klines?symbol=${market.binance}&interval=1h&limit=1000`,
      signal,
    )) as (string | number)[][]
    const candles = rows.map((r) => ({ t: Number(r[0]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]) }))
    if (candles.length > 24) return { candles, source: 'Binance' }
  } catch (e) {
    if (signal?.aborted) throw e
  }
  const rows = (await getJson(
    `https://api.exchange.coinbase.com/products/${market.coinbase}/candles?granularity=3600`,
    signal,
  )) as number[][]
  // Coinbase rows are [time in seconds, low, high, open, close, volume], newest first.
  const candles = rows.map((r) => ({ t: r[0] * 1000, o: r[3], h: r[2], l: r[1], c: r[4] })).reverse()
  if (candles.length <= 24) throw new Error('Not enough price history came back.')
  return { candles, source: 'Coinbase' }
}

export interface JupiterPerpQuote {
  entryPrice: number
  liquidationPrice: number
  size: number
  openFee: number
}

/**
 * Asks Jupiter for its own quote for the same position. No wallet is named, so Jupiter returns the
 * numbers only: there is no transaction to sign and nothing is sent to the chain.
 */
export async function getJupiterPerpQuote(
  market: PerpMarket,
  side: PerpSide,
  depositUsd: number,
  leverage: number,
  signal?: AbortSignal,
): Promise<JupiterPerpQuote> {
  const body = {
    marketMint: market.mint,
    inputMint: USDC_MINT,
    // Jupiter holds a long's collateral in the asset itself and a short's in USDC.
    collateralMint: side === 'long' ? market.mint : USDC_MINT,
    collateralTokenDelta: String(Math.round(depositUsd * 1e6)),
    leverage: String(leverage),
    side,
    maxSlippageBps: '100',
  }
  const data = await getJson(`${PERPS}/positions/increase`, signal, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const q = data?.quote
  const liquidationPrice = Number(q?.liquidationPriceUsd)
  if (!(liquidationPrice > 0)) throw new Error('Jupiter did not return a quote.')
  return {
    entryPrice: Number(q.entryPriceUsd),
    liquidationPrice,
    size: Number(q.positionSizeUsd),
    openFee: Number(q.openFeeUsd) + Number(q.priceImpactFeeUsd ?? 0),
  }
}
