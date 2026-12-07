// Client for the dispute pool instructions of the Fineprint program (program/lib.rs) on Solana devnet.
// Reading needs no wallet. Every change is a transaction the user's own wallet signs.

import {
  FLAGS_PROGRAM_ID,
  SYSTEM_PROGRAM,
  discriminator,
  explain,
  flagsEnabled,
  marketKey,
  rpc,
  send,
  type ProgramAccount,
} from './flags'
import { addressBytes, base58Encode, concat, findProgramAddress, type Instruction } from './lib/solana'
import { MIN_STAKE_LAMPORTS, sol, type PoolState, type Side, type StakeState } from './lib/pool'
import { base64ToBytes } from './wallet'

export const poolsEnabled = flagsEnabled

/** The one key that can record a pool's result. It must match RESOLVER in program/lib.rs. */
export const RESOLVER = '4NVsAGMBF1TZkuh3Q4YyXFQAEFUVXhF3M6yT6mMxDXub'

// Account layouts, as declared in program/lib.rs.
export const POOL_SIZE = 113
export const STAKE_SIZE = 89
const MARKET_OFFSET = 8

// Rent for each new account plus the network fee, with a little room.
export const LAMPORTS_TO_OPEN = 1_800_000
export const STAKE_DEPOSIT_LAMPORTS = 1_600_000
const LAMPORTS_TO_CLAIM = 10_000

const text = new TextEncoder()

function u64(n: number): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true)
  return out
}

function i64(n: number): Uint8Array {
  const out = new Uint8Array(8)
  new DataView(out.buffer).setBigInt64(0, BigInt(n), true)
  return out
}

export async function poolAddress(market: Uint8Array, programId: Uint8Array): Promise<Uint8Array> {
  return (await findProgramAddress([text.encode('pool'), market], programId)).address
}

export async function stakeAddress(
  market: Uint8Array,
  staker: Uint8Array,
  side: number,
  programId: Uint8Array,
): Promise<Uint8Array> {
  return (await findProgramAddress([text.encode('stake'), market, staker, Uint8Array.of(side)], programId)).address
}

export async function openPoolInstruction(
  market: Uint8Array,
  opener: Uint8Array,
  closesAt: number,
  programId: Uint8Array,
): Promise<Instruction> {
  return {
    programId,
    keys: [
      { pubkey: await poolAddress(market, programId), signer: false, writable: true },
      { pubkey: opener, signer: true, writable: true },
      { pubkey: SYSTEM_PROGRAM, signer: false, writable: false },
    ],
    data: concat(await discriminator('open_pool'), market, i64(closesAt)),
  }
}

export async function stakeInstruction(
  market: Uint8Array,
  staker: Uint8Array,
  side: number,
  lamports: number,
  programId: Uint8Array,
): Promise<Instruction> {
  return {
    programId,
    keys: [
      { pubkey: await poolAddress(market, programId), signer: false, writable: true },
      { pubkey: await stakeAddress(market, staker, side, programId), signer: false, writable: true },
      { pubkey: staker, signer: true, writable: true },
      { pubkey: SYSTEM_PROGRAM, signer: false, writable: false },
    ],
    data: concat(await discriminator('stake'), market, Uint8Array.of(side), u64(lamports)),
  }
}

export async function resolvePoolInstruction(
  market: Uint8Array,
  resolver: Uint8Array,
  outcome: number,
  programId: Uint8Array,
): Promise<Instruction> {
  return {
    programId,
    keys: [
      { pubkey: await poolAddress(market, programId), signer: false, writable: true },
      { pubkey: resolver, signer: true, writable: false },
    ],
    data: concat(await discriminator('resolve_pool'), market, Uint8Array.of(outcome)),
  }
}

export async function claimInstruction(
  market: Uint8Array,
  staker: Uint8Array,
  side: number,
  programId: Uint8Array,
): Promise<Instruction> {
  return {
    programId,
    keys: [
      { pubkey: await poolAddress(market, programId), signer: false, writable: true },
      { pubkey: await stakeAddress(market, staker, side, programId), signer: false, writable: true },
      { pubkey: staker, signer: true, writable: true },
    ],
    data: await discriminator('claim'),
  }
}

export function parsePool(address: string, data: Uint8Array): PoolState | null {
  if (data.length < POOL_SIZE) return null
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return {
    address,
    opener: base58Encode(data.slice(40, 72)),
    closesAt: Number(view.getBigInt64(72, true)),
    disputedTotal: Number(view.getBigUint64(80, true)),
    cleanTotal: Number(view.getBigUint64(88, true)),
    outcome: data[96],
    createdAt: Number(view.getBigInt64(97, true)),
    resolvedAt: Number(view.getBigInt64(105, true)),
  }
}

export function parseStake(address: string, data: Uint8Array): StakeState | null {
  if (data.length < STAKE_SIZE) return null
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const side = data[72]
  if (side !== 1 && side !== 2) return null
  return {
    address,
    staker: base58Encode(data.slice(40, 72)),
    side,
    lamports: Number(view.getBigUint64(73, true)),
    createdAt: Number(view.getBigInt64(81, true)),
  }
}

/** The pool for a market, or null if nobody has opened one. */
export async function getPool(marketId: string, signal?: AbortSignal): Promise<PoolState | null> {
  const market = marketKey(marketId)
  if (!poolsEnabled || !market) return null
  const address = base58Encode(await poolAddress(market, addressBytes(FLAGS_PROGRAM_ID)))
  const found = await rpc<{ value: { data: [string, string] } | null }>(
    'getAccountInfo',
    [address, { commitment: 'confirmed', encoding: 'base64' }],
    signal,
  )
  return found.value ? parsePool(address, base64ToBytes(found.value.data[0])) : null
}

/** Every stake still held in a market's pool. A stake disappears once it has been claimed. */
export async function listStakes(marketId: string, signal?: AbortSignal): Promise<StakeState[]> {
  const market = marketKey(marketId)
  if (!poolsEnabled || !market) return []
  const accounts = await rpc<ProgramAccount[]>(
    'getProgramAccounts',
    [
      FLAGS_PROGRAM_ID,
      {
        commitment: 'confirmed',
        encoding: 'base64',
        filters: [{ dataSize: STAKE_SIZE }, { memcmp: { offset: MARKET_OFFSET, bytes: base58Encode(market) } }],
      },
    ],
    signal,
  )
  return accounts
    .map((a) => parseStake(a.pubkey, base64ToBytes(a.account.data[0])))
    .filter((s): s is StakeState => s !== null)
    .sort((a, b) => a.createdAt - b.createdAt)
}

// The program's own refusals (PoolError in program/lib.rs), in the order they are declared there.
const POOL_ERRORS = [
  'The closing time must be in the future and within a year.',
  'Choose "disputed" or "not disputed".',
  `The smallest stake is ${sol(MIN_STAKE_LAMPORTS)} SOL.`,
  'Staking on this pool has closed.',
  'This pool has already been settled.',
  'This pool has not been settled yet.',
  'That is not a result the pool accepts.',
  'Only the resolver key can record the result.',
  'This stake belongs to a different pool.',
  'The pool total is too large.',
]

function explainPool(message: string, inUse: string): string {
  const custom = /custom program error: 0x([0-9a-f]+)/i.exec(message)
  if (custom) {
    const code = parseInt(custom[1], 16)
    if (code === 0) return inUse
    if (code >= 6000 && code < 6000 + POOL_ERRORS.length) return POOL_ERRORS[code - 6000]
  }
  if (/already in use/i.test(message)) return inUse
  return explain(message)
}

function programFor(marketId: string): { market: Uint8Array; programId: Uint8Array } {
  const market = marketKey(marketId)
  if (!poolsEnabled || !market) throw new Error('Dispute pools are not available for this market.')
  return { market, programId: addressBytes(FLAGS_PROGRAM_ID) }
}

/** Opens the pool for a market. Staking stops at `closesAt` (unix seconds). */
export async function openPool(marketId: string, closesAt: number, owner: string): Promise<string> {
  const { market, programId } = programFor(marketId)
  const ix = await openPoolInstruction(market, addressBytes(owner), closesAt, programId)
  return send(ix, owner, LAMPORTS_TO_OPEN, (m) => explainPool(m, 'Someone has just opened this pool. Refresh to see it.'))
}

export async function stakeOnPool(marketId: string, side: Side, lamports: number, owner: string): Promise<string> {
  const { market, programId } = programFor(marketId)
  const ix = await stakeInstruction(market, addressBytes(owner), side, lamports, programId)
  return send(ix, owner, lamports + STAKE_DEPOSIT_LAMPORTS, (m) =>
    explainPool(m, 'This wallet has already staked on that side of the pool.'),
  )
}

/** Pays out a stake after the pool is settled and returns the stake account's deposit. */
export async function claimStake(marketId: string, side: Side, owner: string): Promise<string> {
  const { market, programId } = programFor(marketId)
  const ix = await claimInstruction(market, addressBytes(owner), side, programId)
  return send(ix, owner, LAMPORTS_TO_CLAIM, (m) => explainPool(m, 'This stake has already been claimed.'))
}
