import { Keypair, PublicKey } from '@solana/web3.js'
import { describe, expect, it } from 'vitest'
import { marketKey } from '../flags'
import {
  POOL_SIZE,
  STAKE_SIZE,
  claimInstruction,
  openPoolInstruction,
  parsePool,
  parseStake,
  poolAddress,
  resolvePoolInstruction,
  stakeAddress,
  stakeInstruction,
} from '../pools'
import {
  DISPUTED,
  NOT_DISPUTED,
  OPEN,
  VOID,
  impliedDisputeChance,
  parseSol,
  payout,
  payoutIfRight,
  sol,
  type PoolState,
} from './pool'

const SOL = 1_000_000_000
const pool = (over: Partial<PoolState> = {}): PoolState => ({
  address: 'pool',
  opener: 'opener',
  closesAt: 2_000_000_000,
  disputedTotal: 1 * SOL,
  cleanTotal: 3 * SOL,
  outcome: OPEN,
  createdAt: 1_900_000_000,
  resolvedAt: 0,
  ...over,
})

describe('payout', () => {
  it('is unknown while the pool is open', () => {
    expect(payout(pool(), { side: DISPUTED, lamports: SOL })).toBeNull()
  })

  it('shares the whole pot among the winning side in proportion to stake', () => {
    const settled = pool({ outcome: DISPUTED })
    expect(payout(settled, { side: DISPUTED, lamports: 1 * SOL })).toBe(4 * SOL)
    expect(payout(settled, { side: DISPUTED, lamports: 0.25 * SOL })).toBe(1 * SOL)
    expect(payout(settled, { side: NOT_DISPUTED, lamports: 3 * SOL })).toBe(0)
  })

  it('never pays out more than the pot', () => {
    const settled = pool({ disputedTotal: 1_000_003, cleanTotal: 7_000_001, outcome: NOT_DISPUTED })
    const stakes = [3_000_000, 2_500_000, 1_500_001]
    const paid = stakes.reduce((sum, lamports) => sum + payout(settled, { side: NOT_DISPUTED, lamports })!, 0)
    expect(paid).toBeLessThanOrEqual(8_000_004)
    expect(8_000_004 - paid).toBeLessThan(stakes.length)
  })

  it('returns every stake when the pool is void', () => {
    const settled = pool({ outcome: VOID })
    expect(payout(settled, { side: DISPUTED, lamports: 123 })).toBe(123)
    expect(payout(settled, { side: NOT_DISPUTED, lamports: 456 })).toBe(456)
  })

  it('returns every stake when nobody backed the winning side', () => {
    const settled = pool({ disputedTotal: 0, cleanTotal: 3 * SOL, outcome: DISPUTED })
    expect(payout(settled, { side: NOT_DISPUTED, lamports: 3 * SOL })).toBe(3 * SOL)
  })
})

describe('payoutIfRight', () => {
  it('counts the new stake on its own side', () => {
    // 1 SOL joins 1 SOL on "disputed" against 3 SOL: half of a 5 SOL pot.
    expect(payoutIfRight(pool(), DISPUTED, 1 * SOL)).toBe(2.5 * SOL)
    expect(payoutIfRight(pool(), NOT_DISPUTED, 1 * SOL)).toBe(1.25 * SOL)
  })

  it('is just the stake back when the other side is empty', () => {
    expect(payoutIfRight(pool({ disputedTotal: 0, cleanTotal: 0 }), DISPUTED, SOL)).toBe(SOL)
    expect(payoutIfRight(pool({ disputedTotal: 2 * SOL, cleanTotal: 0 }), DISPUTED, SOL)).toBe(SOL)
  })

  it('agrees with what the program pays once the stake is in', () => {
    const before = pool({ disputedTotal: 1_234_567, cleanTotal: 9_876_543 })
    const mine = 5_000_000
    const after = pool({ disputedTotal: before.disputedTotal + mine, cleanTotal: before.cleanTotal, outcome: DISPUTED })
    expect(payoutIfRight(before, DISPUTED, mine)).toBe(payout(after, { side: DISPUTED, lamports: mine }))
  })
})

describe('impliedDisputeChance', () => {
  it('is the share of the pot staked on a dispute', () => {
    expect(impliedDisputeChance(pool())).toBe(0.25)
  })

  it('gives no price for an empty or one-sided pool', () => {
    expect(impliedDisputeChance(pool({ disputedTotal: 0, cleanTotal: 0 }))).toBeNull()
    expect(impliedDisputeChance(pool({ disputedTotal: SOL, cleanTotal: 0 }))).toBeNull()
    expect(impliedDisputeChance(pool({ disputedTotal: 0, cleanTotal: SOL }))).toBeNull()
  })
})

describe('amounts', () => {
  it('reads SOL typed by hand', () => {
    expect(parseSol('0.01')).toBe(10_000_000)
    expect(parseSol('.5')).toBe(500_000_000)
    expect(parseSol('2')).toBe(2 * SOL)
    expect(parseSol('')).toBeNull()
    expect(parseSol('.')).toBeNull()
    expect(parseSol('0')).toBeNull()
    expect(parseSol('1e3')).toBeNull()
    expect(parseSol('-1')).toBeNull()
  })

  it('prints lamports as SOL', () => {
    expect(sol(10_000_000)).toBe('0.01')
    expect(sol(2_500_000_000)).toBe('2.50')
    expect(sol(1_234_567)).toBe('0.0012')
  })
})

// The instructions are built by hand, so their bytes are checked against how Anchor and
// @solana/web3.js define them.
describe('pool instructions', () => {
  const PROGRAM = new PublicKey('JDdd7fuMQ25csfdLEgksz8JzfN8v9hHdAdgwFSJ9Lkso')
  const programId = PROGRAM.toBytes()
  const market = marketKey('POLY-1520951')!
  const wallet = Keypair.generate().publicKey
  // Anchor names an instruction by the first 8 bytes of sha256("global:<name>"). Worked out separately with Node.
  const NAMES: Record<string, number[]> = {
    open_pool: [96, 215, 110, 61, 1, 246, 205, 228],
    stake: [206, 176, 202, 18, 200, 209, 179, 108],
    resolve_pool: [191, 164, 190, 142, 178, 198, 162, 249],
    claim: [62, 198, 214, 193, 213, 159, 108, 210],
  }
  const anchorName = (name: string) => NAMES[name]
  const text = new TextEncoder()

  it('derives the same pool and stake addresses as web3.js', async () => {
    const [expectedPool] = PublicKey.findProgramAddressSync([text.encode('pool'), market], PROGRAM)
    expect([...(await poolAddress(market, programId))]).toEqual([...expectedPool.toBytes()])
    for (const side of [DISPUTED, NOT_DISPUTED]) {
      const [expected] = PublicKey.findProgramAddressSync(
        [text.encode('stake'), market, wallet.toBytes(), Uint8Array.of(side)],
        PROGRAM,
      )
      expect([...(await stakeAddress(market, wallet.toBytes(), side, programId))]).toEqual([...expected.toBytes()])
    }
  })

  it('encodes open_pool', async () => {
    const ix = await openPoolInstruction(market, wallet.toBytes(), 1_800_000_000, programId)
    expect([...ix.data.slice(0, 8)]).toEqual(anchorName('open_pool'))
    expect([...ix.data.slice(8, 40)]).toEqual([...market])
    expect(new DataView(ix.data.buffer).getBigInt64(40, true)).toBe(1_800_000_000n)
    expect(ix.data).toHaveLength(48)
    expect(ix.keys.map((k) => [k.signer, k.writable])).toEqual([
      [false, true],
      [true, true],
      [false, false],
    ])
  })

  it('encodes stake', async () => {
    const ix = await stakeInstruction(market, wallet.toBytes(), NOT_DISPUTED, 25_000_000, programId)
    expect([...ix.data.slice(0, 8)]).toEqual(anchorName('stake'))
    expect(ix.data[40]).toBe(NOT_DISPUTED)
    expect(new DataView(ix.data.buffer).getBigUint64(41, true)).toBe(25_000_000n)
    expect(ix.data).toHaveLength(49)
    expect(ix.keys).toHaveLength(4)
    expect([...ix.keys[1].pubkey]).toEqual([...(await stakeAddress(market, wallet.toBytes(), NOT_DISPUTED, programId))])
  })

  it('encodes resolve_pool and claim', async () => {
    const resolve = await resolvePoolInstruction(market, wallet.toBytes(), DISPUTED, programId)
    expect([...resolve.data.slice(0, 8)]).toEqual(anchorName('resolve_pool'))
    expect(resolve.data[40]).toBe(DISPUTED)
    expect(resolve.data).toHaveLength(41)

    const claim = await claimInstruction(market, wallet.toBytes(), DISPUTED, programId)
    expect([...claim.data]).toEqual(anchorName('claim'))
    expect(claim.keys).toHaveLength(3)
  })

  it('reads pool and stake accounts at the offsets the program writes them', () => {
    const poolData = new Uint8Array(POOL_SIZE)
    const poolView = new DataView(poolData.buffer)
    poolData.set(market, 8)
    poolData.set(wallet.toBytes(), 40)
    poolView.setBigInt64(72, 1_800_000_000n, true)
    poolView.setBigUint64(80, 111n, true)
    poolView.setBigUint64(88, 222n, true)
    poolData[96] = NOT_DISPUTED
    poolView.setBigInt64(97, 1_700_000_000n, true)
    poolView.setBigInt64(105, 1_750_000_000n, true)
    expect(parsePool('addr', poolData)).toEqual({
      address: 'addr',
      opener: wallet.toBase58(),
      closesAt: 1_800_000_000,
      disputedTotal: 111,
      cleanTotal: 222,
      outcome: NOT_DISPUTED,
      createdAt: 1_700_000_000,
      resolvedAt: 1_750_000_000,
    })

    const stakeData = new Uint8Array(STAKE_SIZE)
    const stakeView = new DataView(stakeData.buffer)
    stakeData.set(market, 8)
    stakeData.set(wallet.toBytes(), 40)
    stakeData[72] = DISPUTED
    stakeView.setBigUint64(73, 5_000_000n, true)
    stakeView.setBigInt64(81, 1_700_000_001n, true)
    expect(parseStake('addr', stakeData)).toEqual({
      address: 'addr',
      staker: wallet.toBase58(),
      side: DISPUTED,
      lamports: 5_000_000,
      createdAt: 1_700_000_001,
    })
    expect(parseStake('addr', new Uint8Array(10))).toBeNull()
  })
})
