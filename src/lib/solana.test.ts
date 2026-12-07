import { Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js'
import { describe, expect, it } from 'vitest'
import { FLAG_SIZE, flagAddress, flagInstruction, marketKey, parseFlag, withdrawInstruction } from '../flags'
import {
  addressBytes,
  base58Decode,
  base58Encode,
  buildTransaction,
  concat,
  findProgramAddress,
  isOnCurve,
  sha256,
  shortvec,
} from './solana'

// Every helper here is hand-written, so each one is checked against @solana/web3.js,
// the reference implementation. web3.js is a test-only dependency and does not ship with the page.

const text = new TextEncoder()
const random = () => Keypair.generate().publicKey
const PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')

describe('base58', () => {
  it('matches web3.js for random keys', () => {
    for (let i = 0; i < 50; i++) {
      const key = random()
      expect(base58Encode(key.toBytes())).toBe(key.toBase58())
      expect([...addressBytes(key.toBase58())]).toEqual([...key.toBytes()])
    }
  })

  it('keeps leading zero bytes', () => {
    expect(base58Encode(new Uint8Array(32))).toBe('11111111111111111111111111111111')
    expect([...addressBytes(SystemProgram.programId.toBase58())]).toEqual(new Array(32).fill(0))
    expect([...base58Decode('112')]).toEqual([0, 0, 1])
  })

  it('rejects text that is not an address', () => {
    expect(() => base58Decode('0OIl')).toThrow()
    expect(() => addressBytes('abc')).toThrow()
  })
})

describe('isOnCurve', () => {
  it('agrees with web3.js on wallet keys and on hashes', async () => {
    let off = 0
    for (let i = 0; i < 200; i++) {
      const key = random().toBytes()
      expect(isOnCurve(key)).toBe(true)
      const hash = await sha256(key)
      const expected = PublicKey.isOnCurve(hash)
      expect(isOnCurve(hash)).toBe(expected)
      if (!expected) off++
    }
    // About half of all random 32-byte strings are not points, so both outcomes were exercised.
    expect(off).toBeGreaterThan(50)
  })
})

describe('findProgramAddress', () => {
  it('finds the same address and bump as web3.js', async () => {
    for (let i = 0; i < 40; i++) {
      const seeds = [text.encode('flag'), marketKey(`POLY-${1000000 + i}`)!, random().toBytes()]
      const [expected, bump] = PublicKey.findProgramAddressSync(seeds, PROGRAM)
      const found = await findProgramAddress(seeds, PROGRAM.toBytes())
      expect(base58Encode(found.address)).toBe(expected.toBase58())
      expect(found.bump).toBe(bump)
    }
  })

  it('derives a well-known address: the USDC token account of a wallet', async () => {
    const wallet = new PublicKey('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
    const tokenProgram = PROGRAM
    const usdc = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
    const ataProgram = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
    const seeds = [wallet.toBytes(), tokenProgram.toBytes(), usdc.toBytes()]
    const [expected] = PublicKey.findProgramAddressSync(seeds, ataProgram)
    const found = await findProgramAddress(seeds, ataProgram.toBytes())
    expect(base58Encode(found.address)).toBe(expected.toBase58())
  })
})

describe('shortvec', () => {
  it('encodes counts the way Solana does', () => {
    expect([...shortvec(0)]).toEqual([0])
    expect([...shortvec(127)]).toEqual([0x7f])
    expect([...shortvec(128)]).toEqual([0x80, 0x01])
    expect([...shortvec(16384)]).toEqual([0x80, 0x80, 0x01])
  })
})

describe('market key', () => {
  it('pads the market id to 32 bytes', () => {
    const key = marketKey('POLY-1339768')!
    expect(key.length).toBe(32)
    expect(new TextDecoder().decode(key.slice(0, 12))).toBe('POLY-1339768')
    expect([...key.slice(12)].every((b) => b === 0)).toBe(true)
  })

  it('refuses ids that do not fit', () => {
    expect(marketKey('')).toBeNull()
    expect(marketKey('x'.repeat(33))).toBeNull()
    expect(marketKey('x'.repeat(32))).not.toBeNull()
  })
})

describe('flag transactions', () => {
  const programId = random()
  const flagger = random()
  const market = marketKey('POLY-1339768')!
  const blockhash = random()

  it('builds a flag_market transaction that web3.js reads back correctly', async () => {
    const ix = await flagInstruction(market, flagger.toBytes(), 3, programId.toBytes())
    const bytes = buildTransaction(flagger.toBytes(), blockhash.toBytes(), ix)
    const tx = Transaction.from(bytes)

    expect(tx.feePayer?.toBase58()).toBe(flagger.toBase58())
    expect(tx.recentBlockhash).toBe(blockhash.toBase58())
    expect(tx.instructions).toHaveLength(1)

    const [read] = tx.instructions
    const [pda] = PublicKey.findProgramAddressSync([text.encode('flag'), market, flagger.toBytes()], programId)
    expect(read.programId.toBase58()).toBe(programId.toBase58())
    expect(read.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
      [pda.toBase58(), false, true],
      [flagger.toBase58(), true, true],
      [SystemProgram.programId.toBase58(), false, false],
    ])

    // Anchor instruction data: 8-byte discriminator, then the arguments in order.
    const disc = (await sha256(text.encode('global:flag_market'))).slice(0, 8)
    expect([...read.data]).toEqual([...concat(disc, market, Uint8Array.of(3))])
    expect(read.data.length).toBe(41)
  })

  it('serializes the same message as web3.js would compile', async () => {
    const ix = await flagInstruction(market, flagger.toBytes(), 1, programId.toBytes())
    const mine = Transaction.from(buildTransaction(flagger.toBytes(), blockhash.toBytes(), ix)).compileMessage()
    const reference = new Transaction({ feePayer: flagger, recentBlockhash: blockhash.toBase58() }).add({
      programId,
      keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.signer, isWritable: k.writable })),
      data: ix.data as never,
    })
    const theirs = reference.compileMessage()
    expect(mine.header).toEqual(theirs.header)
    expect(mine.accountKeys.map((k) => k.toBase58()).sort()).toEqual(theirs.accountKeys.map((k) => k.toBase58()).sort())
    expect(mine.accountKeys[0].toBase58()).toBe(flagger.toBase58())
  })

  it('leaves exactly one empty signature slot for the wallet', async () => {
    const ix = await withdrawInstruction(market, flagger.toBytes(), programId.toBytes())
    const bytes = buildTransaction(flagger.toBytes(), blockhash.toBytes(), ix)
    expect(bytes[0]).toBe(1)
    expect([...bytes.slice(1, 65)].every((b) => b === 0)).toBe(true)
  })

  it('builds a withdraw_flag transaction with only the flag and its owner', async () => {
    const ix = await withdrawInstruction(market, flagger.toBytes(), programId.toBytes())
    const [read] = Transaction.from(buildTransaction(flagger.toBytes(), blockhash.toBytes(), ix)).instructions
    const pda = await flagAddress(market, flagger.toBytes(), programId.toBytes())
    expect(read.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
      [base58Encode(pda), false, true],
      [flagger.toBase58(), true, true],
    ])
    const disc = (await sha256(text.encode('global:withdraw_flag'))).slice(0, 8)
    expect([...read.data]).toEqual([...disc])
  })

  it('can be signed by a real key and verified', async () => {
    const signer = Keypair.generate()
    const ix = await flagInstruction(market, signer.publicKey.toBytes(), 2, programId.toBytes())
    const tx = Transaction.from(buildTransaction(signer.publicKey.toBytes(), blockhash.toBytes(), ix))
    tx.sign(signer)
    expect(tx.verifySignatures()).toBe(true)
  })
})

describe('parseFlag', () => {
  it('reads an account laid out the way the program writes it', () => {
    const flagger = random()
    const data = new Uint8Array(FLAG_SIZE)
    data.set(marketKey('POLY-1339768')!, 8)
    data.set(flagger.toBytes(), 40)
    data[72] = 4
    new DataView(data.buffer).setBigInt64(73, 1796650000n, true)
    expect(parseFlag('addr', data)).toEqual({ address: 'addr', flagger: flagger.toBase58(), reason: 4, createdAt: 1796650000 })
  })

  it('ignores accounts that are too short', () => {
    expect(parseFlag('addr', new Uint8Array(10))).toBeNull()
  })
})
