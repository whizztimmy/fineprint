// The sums behind a dispute pool. They mirror program/lib.rs, which is what actually pays out.
//
// A pool asks one question about a prediction market: will its result be disputed?
// Wallets stake SOL on either answer. When the result is recorded, the side that was
// right shares everything staked, in proportion to what each wallet put in.

export const OPEN = 0
export const DISPUTED = 1
export const NOT_DISPUTED = 2
export const VOID = 3

export type Side = typeof DISPUTED | typeof NOT_DISPUTED

export const LAMPORTS_PER_SOL = 1_000_000_000
export const MIN_STAKE_LAMPORTS = 1_000_000

export interface PoolState {
  address: string
  opener: string
  /** Unix seconds. Staking stops here. */
  closesAt: number
  disputedTotal: number
  cleanTotal: number
  outcome: number
  createdAt: number
  resolvedAt: number
}

export interface StakeState {
  address: string
  staker: string
  side: Side
  lamports: number
  createdAt: number
}

export const sideLabel = (side: number) => (side === DISPUTED ? 'Disputed' : 'Not disputed')

export const sideTotal = (pool: Pick<PoolState, 'disputedTotal' | 'cleanTotal'>, side: number) =>
  side === DISPUTED ? pool.disputedTotal : pool.cleanTotal

export const potOf = (pool: Pick<PoolState, 'disputedTotal' | 'cleanTotal'>) => pool.disputedTotal + pool.cleanTotal

/**
 * What a stake is paid when it is claimed, in lamports. Null while the pool is still open.
 * A void pool, or one where nobody backed the winning side, returns every stake.
 */
export function payout(pool: PoolState, stake: Pick<StakeState, 'side' | 'lamports'>): number | null {
  if (pool.outcome === OPEN) return null
  const winners = pool.outcome === DISPUTED ? pool.disputedTotal : pool.outcome === NOT_DISPUTED ? pool.cleanTotal : 0
  if (pool.outcome === VOID || winners === 0) return stake.lamports
  if (stake.side !== pool.outcome) return 0
  // Whole lamports, rounded down, exactly as the program does it.
  return Number((BigInt(stake.lamports) * BigInt(potOf(pool))) / BigInt(winners))
}

/**
 * What a new stake would be paid if its side wins and nobody else stakes after it.
 * Later stakes on the same side shrink this; later stakes on the other side grow it.
 */
export function payoutIfRight(pool: Pick<PoolState, 'disputedTotal' | 'cleanTotal'>, side: Side, lamports: number): number {
  if (lamports <= 0) return 0
  const pot = potOf(pool) + lamports
  const winners = sideTotal(pool, side) + lamports
  return Number((BigInt(lamports) * BigInt(pot)) / BigInt(winners))
}

/**
 * The chance of a dispute that the stakes imply: the share of the pot on "disputed".
 * Null until both sides hold something, because a one-sided pool says nothing about odds.
 */
export function impliedDisputeChance(pool: Pick<PoolState, 'disputedTotal' | 'cleanTotal'>): number | null {
  if (pool.disputedTotal <= 0 || pool.cleanTotal <= 0) return null
  return pool.disputedTotal / potOf(pool)
}

/** Text typed as SOL, in lamports. Null when it is not a usable amount. */
export function parseSol(text: string): number | null {
  if (!/^\d*\.?\d*$/.test(text.trim()) || !/\d/.test(text)) return null
  const lamports = Math.round(Number(text) * LAMPORTS_PER_SOL)
  return Number.isSafeInteger(lamports) && lamports > 0 ? lamports : null
}

export function sol(lamports: number): string {
  return (lamports / LAMPORTS_PER_SOL).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
}
