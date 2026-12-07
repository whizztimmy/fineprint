// Records the result of a dispute pool on Solana devnet. Only the resolver key can do this.
//
//   node program/resolve.mjs <market id> <disputed | not-disputed | void> <path to resolver keypair.json>
//
// The market id is the one in the page address, for example POLY-7612072.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from '@solana/web3.js'

const PROGRAM = new PublicKey('JDdd7fuMQ25csfdLEgksz8JzfN8v9hHdAdgwFSJ9Lkso')
const OUTCOMES = { disputed: 1, 'not-disputed': 2, void: 3 }

const [marketId, outcomeName, keyPath] = process.argv.slice(2)
const outcome = OUTCOMES[outcomeName]
if (!marketId || !outcome || !keyPath) {
  console.error('Usage: node program/resolve.mjs <market id> <disputed | not-disputed | void> <path to resolver keypair.json>')
  process.exit(1)
}

const resolver = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath, 'utf8'))))
const market = Buffer.alloc(32)
market.write(marketId, 'utf8')
const [pool] = PublicKey.findProgramAddressSync([Buffer.from('pool'), market], PROGRAM)

const connection = new Connection('https://api.devnet.solana.com', 'confirmed')
if (!(await connection.getAccountInfo(pool))) {
  console.error(`No pool has been opened for ${marketId}.`)
  process.exit(1)
}

const instruction = new TransactionInstruction({
  programId: PROGRAM,
  keys: [
    { pubkey: pool, isSigner: false, isWritable: true },
    { pubkey: resolver.publicKey, isSigner: true, isWritable: false },
  ],
  data: Buffer.concat([
    createHash('sha256').update('global:resolve_pool').digest().subarray(0, 8),
    market,
    Buffer.from([outcome]),
  ]),
})

const signature = await sendAndConfirmTransaction(connection, new Transaction().add(instruction), [resolver])
console.log(`Pool for ${marketId} settled as "${outcomeName}".`)
console.log(`https://explorer.solana.com/tx/${signature}?cluster=devnet`)
