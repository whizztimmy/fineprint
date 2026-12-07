import { FLAGS_PROGRAM_ID } from './flags.config'
import {
  addressBytes,
  base58Encode,
  buildTransaction,
  concat,
  findProgramAddress,
  sha256,
  type Instruction,
} from './lib/solana'
import { base64ToBytes, bytesToBase64, isSolanaAddress, signTransaction } from './wallet'

export { FLAGS_PROGRAM_ID }
export const FLAGS_RPC = 'https://api.devnet.solana.com'
export const FLAGS_CHAIN = 'solana:devnet'
export const flagsEnabled = isSolanaAddress(FLAGS_PROGRAM_ID)

export const explorerAddress = (address: string) => `https://explorer.solana.com/address/${address}?cluster=devnet`
export const explorerTx = (signature: string) => `https://explorer.solana.com/tx/${signature}?cluster=devnet`

/** Reasons the program accepts. The numbers are stored on-chain, so they must match program/lib.rs. */
export const REASONS = [
  { id: 1, label: 'The wording is unclear' },
  { id: 2, label: 'No clear resolution source' },
  { id: 3, label: 'The platform can decide at its own discretion' },
  { id: 4, label: 'The deadline or time zone is unclear' },
  { id: 5, label: 'It resolved differently from its rules' },
] as const

export const reasonLabel = (id: number) => REASONS.find((r) => r.id === id)?.label ?? 'Other'

export interface Flag {
  address: string
  flagger: string
  reason: number
  createdAt: number
}

// Layout of a flag account, as declared in program/lib.rs.
export const FLAG_SIZE = 81
const MARKET_OFFSET = 8
const FLAGGER_OFFSET = 40
const REASON_OFFSET = 72
const CREATED_OFFSET = 73

// Rent for a flag account plus the network fee, with a little room. Withdrawing only needs the fee.
const LAMPORTS_TO_FLAG = 1_600_000
const LAMPORTS_TO_WITHDRAW = 10_000

export const SYSTEM_PROGRAM = new Uint8Array(32)
const text = new TextEncoder()

/** A market id as the program stores it: UTF-8 text padded with zero bytes to 32 bytes. */
export function marketKey(marketId: string): Uint8Array | null {
  const bytes = text.encode(marketId)
  if (bytes.length === 0 || bytes.length > 32) return null
  const out = new Uint8Array(32)
  out.set(bytes)
  return out
}

/** Anchor names each instruction by the first 8 bytes of sha256("global:<name>"). */
export const discriminator = async (name: string) => (await sha256(text.encode(`global:${name}`))).slice(0, 8)

export async function flagAddress(market: Uint8Array, flagger: Uint8Array, programId: Uint8Array): Promise<Uint8Array> {
  return (await findProgramAddress([text.encode('flag'), market, flagger], programId)).address
}

export async function flagInstruction(
  market: Uint8Array,
  flagger: Uint8Array,
  reason: number,
  programId: Uint8Array,
): Promise<Instruction> {
  return {
    programId,
    keys: [
      { pubkey: await flagAddress(market, flagger, programId), signer: false, writable: true },
      { pubkey: flagger, signer: true, writable: true },
      { pubkey: SYSTEM_PROGRAM, signer: false, writable: false },
    ],
    data: concat(await discriminator('flag_market'), market, Uint8Array.of(reason)),
  }
}

export async function withdrawInstruction(
  market: Uint8Array,
  flagger: Uint8Array,
  programId: Uint8Array,
): Promise<Instruction> {
  return {
    programId,
    keys: [
      { pubkey: await flagAddress(market, flagger, programId), signer: false, writable: true },
      { pubkey: flagger, signer: true, writable: true },
    ],
    data: await discriminator('withdraw_flag'),
  }
}

export function parseFlag(address: string, data: Uint8Array): Flag | null {
  if (data.length < FLAG_SIZE) return null
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return {
    address,
    flagger: base58Encode(data.slice(FLAGGER_OFFSET, FLAGGER_OFFSET + 32)),
    reason: data[REASON_OFFSET],
    createdAt: Number(view.getBigInt64(CREATED_OFFSET, true)),
  }
}

export async function rpc<T>(method: string, params: unknown[], signal?: AbortSignal): Promise<T> {
  const res = await fetch(FLAGS_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal,
  })
  if (res.status === 429) throw new Error('Solana devnet is busy. Try again in a moment.')
  const body = (await res.json()) as { result?: T; error?: { message: string } }
  if (body.error) throw new Error(body.error.message)
  return body.result as T
}

export interface ProgramAccount {
  pubkey: string
  account: { data: [string, string] }
}

/** Every flag raised against one market, read straight from the program's accounts. */
export async function listFlags(marketId: string, signal?: AbortSignal): Promise<Flag[]> {
  const market = marketKey(marketId)
  if (!flagsEnabled || !market) return []
  const accounts = await rpc<ProgramAccount[]>(
    'getProgramAccounts',
    [
      FLAGS_PROGRAM_ID,
      {
        commitment: 'confirmed',
        encoding: 'base64',
        filters: [{ dataSize: FLAG_SIZE }, { memcmp: { offset: MARKET_OFFSET, bytes: base58Encode(market) } }],
      },
    ],
    signal,
  )
  return accounts
    .map((a) => parseFlag(a.pubkey, base64ToBytes(a.account.data[0])))
    .filter((f): f is Flag => f !== null)
    .sort((a, b) => b.createdAt - a.createdAt)
}

export function explain(message: string): string {
  if (/already in use/i.test(message)) return 'This wallet has already flagged this market.'
  if (/no record of a prior credit|insufficient (funds|lamports)/i.test(message))
    return 'This wallet has no devnet SOL. It is free from faucet.solana.com.'
  if (/blockhash not found/i.test(message)) return 'The transaction took too long to sign. Try again.'
  return message
}

/**
 * Has the user's wallet sign one instruction, sends it to devnet and waits until it is confirmed.
 * `explainError` turns the network's refusal into a sentence for the person reading it.
 */
export async function send(
  ix: Instruction,
  owner: string,
  lamportsNeeded: number,
  explainError: (message: string) => string = explain,
): Promise<string> {
  const balance = await rpc<{ value: number }>('getBalance', [owner, { commitment: 'confirmed' }])
  if (balance.value < lamportsNeeded)
    throw new Error(
      balance.value < LAMPORTS_TO_FLAG
        ? 'This wallet has no devnet SOL. It is free from faucet.solana.com.'
        : 'This wallet does not hold enough devnet SOL for that. More is free from faucet.solana.com.',
    )

  const latest = await rpc<{ value: { blockhash: string } }>('getLatestBlockhash', [{ commitment: 'confirmed' }])
  const unsigned = buildTransaction(addressBytes(owner), addressBytes(latest.value.blockhash), ix)
  const signed = await signTransaction(unsigned, FLAGS_CHAIN)

  let signature: string
  try {
    signature = await rpc<string>('sendTransaction', [
      bytesToBase64(signed),
      { encoding: 'base64', preflightCommitment: 'confirmed' },
    ])
  } catch (e) {
    throw new Error(explainError(e instanceof Error ? e.message : 'The transaction was rejected.'))
  }

  // Wait until the network confirms it, so the next read includes the change.
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 1500))
    const { value } = await rpc<{ value: ({ err: unknown; confirmationStatus?: string } | null)[] }>(
      'getSignatureStatuses',
      [[signature]],
    )
    const status = value[0]
    if (status?.err) throw new Error('The transaction failed on-chain.')
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return signature
  }
  throw new Error('The transaction was sent but not confirmed yet. Check again in a minute.')
}

/** Records this wallet's flag against a market. The wallet signs; returns the transaction signature. */
export async function flagMarket(marketId: string, reason: number, owner: string): Promise<string> {
  const market = marketKey(marketId)
  if (!flagsEnabled || !market) throw new Error('Flags are not available for this market.')
  const ix = await flagInstruction(market, addressBytes(owner), reason, addressBytes(FLAGS_PROGRAM_ID))
  return send(ix, owner, LAMPORTS_TO_FLAG)
}

/** Removes this wallet's flag and returns the account's rent to it. */
export async function withdrawFlag(marketId: string, owner: string): Promise<string> {
  const market = marketKey(marketId)
  if (!flagsEnabled || !market) throw new Error('Flags are not available for this market.')
  const ix = await withdrawInstruction(market, addressBytes(owner), addressBytes(FLAGS_PROGRAM_ID))
  return send(ix, owner, LAMPORTS_TO_WITHDRAW)
}
