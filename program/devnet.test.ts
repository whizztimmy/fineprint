import { Connection, Keypair, LAMPORTS_PER_SOL, Transaction } from '@solana/web3.js'
import { describe, expect, it } from 'vitest'
import { FLAGS_PROGRAM_ID, FLAGS_RPC, flagInstruction, flagsEnabled, listFlags, marketKey, withdrawInstruction } from '../src/flags'
import { addressBytes, buildTransaction, type Instruction } from '../src/lib/solana'

// A live check against the deployed program on Solana devnet. It is skipped in the normal test run.
// Run it with:  DEVNET=1 npx vitest run program/devnet.test.ts
// It uses a throwaway key funded from the devnet faucet (or from DEVNET_SECRET, a JSON byte array).

declare const process: { env: Record<string, string | undefined> }
const live = flagsEnabled && !!process.env.DEVNET

describe.skipIf(!live)('rule flags program on devnet', () => {
  const connection = new Connection(FLAGS_RPC, 'confirmed')
  const signer = process.env.DEVNET_SECRET
    ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.DEVNET_SECRET)))
    : Keypair.generate()
  const marketId = `TEST-${Date.now()}`
  const market = marketKey(marketId)!
  const programId = () => addressBytes(FLAGS_PROGRAM_ID)

  async function send(ix: Instruction): Promise<string> {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash()
    const tx = Transaction.from(buildTransaction(signer.publicKey.toBytes(), addressBytes(blockhash), ix))
    tx.sign(signer)
    const signature = await connection.sendRawTransaction(tx.serialize())
    const result = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight })
    if (result.value.err) throw new Error(JSON.stringify(result.value.err))
    return signature
  }

  it('funds the test wallet', async () => {
    if ((await connection.getBalance(signer.publicKey)) < 0.01 * LAMPORTS_PER_SOL) {
      const signature = await connection.requestAirdrop(signer.publicKey, 0.05 * LAMPORTS_PER_SOL)
      const latest = await connection.getLatestBlockhash()
      await connection.confirmTransaction({ signature, ...latest })
    }
    expect(await connection.getBalance(signer.publicKey)).toBeGreaterThan(0.005 * LAMPORTS_PER_SOL)
  }, 60_000)

  it('records a flag that can be read back', async () => {
    const signature = await send(await flagInstruction(market, signer.publicKey.toBytes(), 3, programId()))
    console.log('flag_market', signature)
    const flags = await listFlags(marketId)
    expect(flags).toHaveLength(1)
    expect(flags[0].flagger).toBe(signer.publicKey.toBase58())
    expect(flags[0].reason).toBe(3)
    expect(Math.abs(flags[0].createdAt - Date.now() / 1000)).toBeLessThan(600)
  }, 60_000)

  it('refuses a second flag from the same wallet on the same market', async () => {
    await expect(send(await flagInstruction(market, signer.publicKey.toBytes(), 1, programId()))).rejects.toThrow()
  }, 60_000)

  it('refuses a reason the program does not know', async () => {
    const other = marketKey(`${marketId}-B`)!
    await expect(send(await flagInstruction(other, signer.publicKey.toBytes(), 9, programId()))).rejects.toThrow()
  }, 60_000)

  it('withdraws the flag and returns the deposit', async () => {
    const before = await connection.getBalance(signer.publicKey)
    const signature = await send(await withdrawInstruction(market, signer.publicKey.toBytes(), programId()))
    console.log('withdraw_flag', signature)
    expect(await listFlags(marketId)).toHaveLength(0)
    expect(await connection.getBalance(signer.publicKey)).toBeGreaterThan(before)
  }, 60_000)
})
