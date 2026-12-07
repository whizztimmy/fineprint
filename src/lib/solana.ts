// The few pieces of Solana needed to call one small program, written out by hand so no
// Solana library has to ship with the page. The tests check every piece against @solana/web3.js.

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export function base58Encode(bytes: Uint8Array): string {
  let n = 0n
  for (const b of bytes) n = (n << 8n) | BigInt(b)
  let out = ''
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out
    n /= 58n
  }
  for (const b of bytes) {
    if (b !== 0) break
    out = '1' + out
  }
  return out
}

export function base58Decode(text: string): Uint8Array {
  let n = 0n
  for (const ch of text) {
    const i = ALPHABET.indexOf(ch)
    if (i < 0) throw new Error('Not a base58 string')
    n = n * 58n + BigInt(i)
  }
  const bytes: number[] = []
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn))
    n >>= 8n
  }
  for (const ch of text) {
    if (ch !== '1') break
    bytes.unshift(0)
  }
  return Uint8Array.from(bytes)
}

/** A Solana address (or blockhash) as its 32 bytes. */
export function addressBytes(address: string): Uint8Array {
  const bytes = base58Decode(address)
  if (bytes.length !== 32) throw new Error('Not a Solana address')
  return bytes
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource))
}

// Program addresses must not be valid ed25519 public keys, so finding one means checking
// whether 32 bytes decode to a point on the curve.
const P = 2n ** 255n - 19n
const mod = (a: bigint) => ((a % P) + P) % P

function pow(base: bigint, exp: bigint): bigint {
  let result = 1n
  let b = mod(base)
  let e = exp
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P
    b = (b * b) % P
    e >>= 1n
  }
  return result
}

const D = mod(-121665n * pow(121666n, P - 2n))

export function isOnCurve(bytes: Uint8Array): boolean {
  let y = 0n
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i])
  y = mod(y)
  const yy = (y * y) % P
  const u = mod(yy - 1n)
  const v = mod(D * yy + 1n)
  // x = u v^3 (u v^7)^((p-5)/8) is a square root of u/v when one exists.
  const v3 = (((v * v) % P) * v) % P
  const v7 = (((v3 * v3) % P) * v) % P
  const x = (((u * v3) % P) * pow(u * v7, (P - 5n) / 8n)) % P
  const vxx = (((v * x) % P) * x) % P
  return vxx === u || vxx === mod(-u)
}

const PDA_MARKER = new TextEncoder().encode('ProgramDerivedAddress')

/** The address a program owns for these seeds: the first bump, counting down from 255, that lands off the curve. */
export async function findProgramAddress(
  seeds: Uint8Array[],
  programId: Uint8Array,
): Promise<{ address: Uint8Array; bump: number }> {
  for (let bump = 255; bump >= 0; bump--) {
    const address = await sha256(concat(...seeds, Uint8Array.of(bump), programId, PDA_MARKER))
    if (!isOnCurve(address)) return { address, bump }
  }
  throw new Error('No program address exists for these seeds')
}

export interface AccountMeta {
  pubkey: Uint8Array
  signer: boolean
  writable: boolean
}

export interface Instruction {
  programId: Uint8Array
  keys: AccountMeta[]
  data: Uint8Array
}

/** Solana's variable-length encoding for small counts. */
export function shortvec(n: number): Uint8Array {
  const out: number[] = []
  for (;;) {
    const b = n & 0x7f
    n >>= 7
    if (n === 0) {
      out.push(b)
      break
    }
    out.push(b | 0x80)
  }
  return Uint8Array.from(out)
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

/**
 * An unsigned legacy transaction holding one instruction, paid for and signed by one wallet.
 * The signature slot is left as zeros for the wallet to fill in.
 */
export function buildTransaction(feePayer: Uint8Array, recentBlockhash: Uint8Array, ix: Instruction): Uint8Array {
  const metas: AccountMeta[] = [{ pubkey: feePayer, signer: true, writable: true }]
  const add = (m: AccountMeta) => {
    const found = metas.find((x) => same(x.pubkey, m.pubkey))
    if (found) {
      found.signer ||= m.signer
      found.writable ||= m.writable
    } else metas.push({ ...m })
  }
  ix.keys.forEach(add)
  add({ pubkey: ix.programId, signer: false, writable: false })

  // Accounts are listed as: signers that can be written, signers that cannot, then the same for non-signers.
  const rank = (m: AccountMeta) => (m.signer ? 0 : 2) + (m.writable ? 0 : 1)
  const [payer, ...rest] = metas
  rest.sort((a, b) => rank(a) - rank(b))
  const ordered = [payer, ...rest]

  const signers = ordered.filter((m) => m.signer).length
  if (signers !== 1) throw new Error('Only transactions signed by one wallet are supported')
  const header = Uint8Array.of(
    signers,
    ordered.filter((m) => m.signer && !m.writable).length,
    ordered.filter((m) => !m.signer && !m.writable).length,
  )
  const index = (key: Uint8Array) => ordered.findIndex((m) => same(m.pubkey, key))

  const message = concat(
    header,
    shortvec(ordered.length),
    ...ordered.map((m) => m.pubkey),
    recentBlockhash,
    shortvec(1),
    Uint8Array.of(index(ix.programId)),
    shortvec(ix.keys.length),
    Uint8Array.from(ix.keys.map((k) => index(k.pubkey))),
    shortvec(ix.data.length),
    ix.data,
  )
  return concat(shortvec(1), new Uint8Array(64), message)
}
