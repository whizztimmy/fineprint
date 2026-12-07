import { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js'
import { describe, expect, it } from 'vitest'
import { FLAGS_PROGRAM_ID, FLAGS_RPC, SYSTEM_PROGRAM, marketKey } from '../src/flags'
import { DISPUTED, NOT_DISPUTED, OPEN, payout } from '../src/lib/pool'
import { addressBytes, buildTransaction, concat, type Instruction } from '../src/lib/solana'
import {
  RESOLVER,
  claimInstruction,
  getPool,
  listStakes,
  openPoolInstruction,
  poolsEnabled,
  resolvePoolInstruction,
  stakeInstruction,
} from '../src/pools'

// A live run of a whole dispute pool on Solana devnet: open, stake on both sides, settle, claim.
// It is skipped in the normal test run because it needs the resolver key.
// Run it with:  DEVNET=1 DEVNET_SECRET='[...]' npx vitest run program/pools.devnet.test.ts
// DEVNET_SECRET is the resolver keypair as a JSON byte array. It also funds a throwaway second wallet.

declare const process: { env: Record<string, string | undefined> }
const live = poolsEnabled && !!process.env.DEVNET && !!process.env.DEVNET_SECRET

describe.skipIf(!live)('dispute pool on devnet', () => {
  const connection = new Connection(FLAGS_RPC, 'confirmed')
  const resolver = live ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.DEVNET_SECRET!))) : Keypair.generate()
  const other = Keypair.generate()
  const marketId = `TEST-POOL-${Date.now()}`
  const market = marketKey(marketId)!
  const programId = () => addressBytes(FLAGS_PROGRAM_ID)
  const A = 20_000_000 // resolver's stake on "disputed"
  const B = 10_000_000 // second wallet's stake on "not disputed"

  async function send(ix: Instruction, signer: Keypair): Promise<string> {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash()
    const tx = Transaction.from(buildTransaction(signer.publicKey.toBytes(), addressBytes(blockhash), ix))
    tx.sign(signer)
    const signature = await connection.sendRawTransaction(tx.serialize())
    const result = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight })
    if (result.value.err) throw new Error(JSON.stringify(result.value.err))
    return signature
  }

  const u64 = (n: number) => {
    const out = new Uint8Array(8)
    new DataView(out.buffer).setBigUint64(0, BigInt(n), true)
    return out
  }

  it('is run with the resolver key', () => {
    expect(resolver.publicKey.toBase58()).toBe(RESOLVER)
  })

  it('funds a second wallet', async () => {
    const transfer: Instruction = {
      programId: SYSTEM_PROGRAM,
      keys: [
        { pubkey: resolver.publicKey.toBytes(), signer: true, writable: true },
        { pubkey: other.publicKey.toBytes(), signer: false, writable: true },
      ],
      data: concat(Uint8Array.of(2, 0, 0, 0), u64(B + 5_000_000)),
    }
    await send(transfer, resolver)
    expect(await connection.getBalance(other.publicKey)).toBe(B + 5_000_000)
  }, 60_000)

  it('has no pool before one is opened', async () => {
    expect(await getPool(marketId)).toBeNull()
  }, 60_000)

  it('refuses a closing time in the past', async () => {
    const past = Math.floor(Date.now() / 1000) - 60
    await expect(send(await openPoolInstruction(market, resolver.publicKey.toBytes(), past, programId()), resolver)).rejects.toThrow()
  }, 60_000)

  it('opens a pool', async () => {
    const closesAt = Math.floor(Date.now() / 1000) + 3600
    console.log('open_pool', await send(await openPoolInstruction(market, resolver.publicKey.toBytes(), closesAt, programId()), resolver))
    const pool = await getPool(marketId)
    expect(pool).toMatchObject({ closesAt, disputedTotal: 0, cleanTotal: 0, outcome: OPEN, opener: RESOLVER })
  }, 60_000)

  it('takes stakes on both sides and holds the SOL in the pool account', async () => {
    const empty = await connection.getBalance(new PublicKey((await getPool(marketId))!.address))
    console.log('stake', await send(await stakeInstruction(market, resolver.publicKey.toBytes(), DISPUTED, A, programId()), resolver))
    console.log('stake', await send(await stakeInstruction(market, other.publicKey.toBytes(), NOT_DISPUTED, B, programId()), other))
    const pool = (await getPool(marketId))!
    expect(pool).toMatchObject({ disputedTotal: A, cleanTotal: B, outcome: OPEN })
    expect((await connection.getBalance(new PublicKey(pool.address))) - empty).toBe(A + B)
    const stakes = await listStakes(marketId)
    expect(stakes.map((s) => [s.staker, s.side, s.lamports])).toEqual(
      expect.arrayContaining([
        [RESOLVER, DISPUTED, A],
        [other.publicKey.toBase58(), NOT_DISPUTED, B],
      ]),
    )
    expect(stakes).toHaveLength(2)
  }, 90_000)

  it('refuses a second stake from the same wallet on the same side', async () => {
    await expect(send(await stakeInstruction(market, resolver.publicKey.toBytes(), DISPUTED, A, programId()), resolver)).rejects.toThrow()
  }, 60_000)

  it('refuses a stake below the minimum', async () => {
    await expect(send(await stakeInstruction(market, resolver.publicKey.toBytes(), NOT_DISPUTED, 1000, programId()), resolver)).rejects.toThrow()
  }, 60_000)

  it('refuses a claim before the pool is settled', async () => {
    await expect(send(await claimInstruction(market, resolver.publicKey.toBytes(), DISPUTED, programId()), resolver)).rejects.toThrow()
  }, 60_000)

  it('refuses a result from any key but the resolver', async () => {
    await expect(send(await resolvePoolInstruction(market, other.publicKey.toBytes(), NOT_DISPUTED, programId()), other)).rejects.toThrow()
    expect((await getPool(marketId))!.outcome).toBe(OPEN)
  }, 60_000)

  it('records the result', async () => {
    console.log('resolve_pool', await send(await resolvePoolInstruction(market, resolver.publicKey.toBytes(), DISPUTED, programId()), resolver))
    const pool = (await getPool(marketId))!
    expect(pool.outcome).toBe(DISPUTED)
    expect(Math.abs(pool.resolvedAt - Date.now() / 1000)).toBeLessThan(600)
  }, 60_000)

  it('refuses a stake and a second result once settled', async () => {
    await expect(send(await stakeInstruction(market, resolver.publicKey.toBytes(), NOT_DISPUTED, B, programId()), resolver)).rejects.toThrow()
    await expect(send(await resolvePoolInstruction(market, resolver.publicKey.toBytes(), NOT_DISPUTED, programId()), resolver)).rejects.toThrow()
  }, 60_000)

  it('pays the winner the whole pot and the loser nothing', async () => {
    const pool = (await getPool(marketId))!
    expect(payout(pool, { side: DISPUTED, lamports: A })).toBe(A + B)
    const poolKey = new PublicKey(pool.address)
    const poolBefore = await connection.getBalance(poolKey)

    const loserBefore = await connection.getBalance(other.publicKey)
    console.log('claim (lost)', await send(await claimInstruction(market, other.publicKey.toBytes(), NOT_DISPUTED, programId()), other))
    // The loser is paid nothing from the pool; it only gets its stake account's deposit back, less the fee.
    expect(await connection.getBalance(poolKey)).toBe(poolBefore)
    expect((await connection.getBalance(other.publicKey)) - loserBefore).toBeLessThan(2_000_000)

    const winnerBefore = await connection.getBalance(resolver.publicKey)
    console.log('claim (won)', await send(await claimInstruction(market, resolver.publicKey.toBytes(), DISPUTED, programId()), resolver))
    expect(poolBefore - (await connection.getBalance(poolKey))).toBe(A + B)
    expect((await connection.getBalance(resolver.publicKey)) - winnerBefore).toBeGreaterThan(A + B)

    expect(await listStakes(marketId)).toHaveLength(0)
  }, 120_000)

  it('refuses a second claim', async () => {
    await expect(send(await claimInstruction(market, resolver.publicKey.toBytes(), DISPUTED, programId()), resolver)).rejects.toThrow()
  }, 60_000)
})
