// Solana wallet connection through the Wallet Standard, the interface Phantom,
// Solflare, Backpack and others expose in the browser. No wallet library is
// bundled: wallets announce themselves with window events and we talk to the
// features they register.

import { useSyncExternalStore } from 'react'

const SOLANA_MAINNET = 'solana:mainnet'
const CONNECT = 'standard:connect'
const DISCONNECT = 'standard:disconnect'
const SIGN_TX = 'solana:signTransaction'

export interface WalletAccount {
  address: string
  publicKey: Uint8Array
  chains: readonly string[]
  features: readonly string[]
}

interface ConnectFeature {
  connect(input?: { silent?: boolean }): Promise<{ accounts: readonly WalletAccount[] }>
}
interface DisconnectFeature {
  disconnect(): Promise<void>
}
interface SignTransactionFeature {
  signTransaction(input: {
    account: WalletAccount
    transaction: Uint8Array
    chain?: string
  }): Promise<readonly { signedTransaction: Uint8Array }[]>
}

export interface StandardWallet {
  name: string
  icon: string
  chains: readonly string[]
  accounts: readonly WalletAccount[]
  features: Record<string, unknown>
}

interface State {
  wallets: StandardWallet[]
  wallet: StandardWallet | null
  account: WalletAccount | null
  connecting: boolean
  error: string | null
}

let state: State = { wallets: [], wallet: null, account: null, connecting: false, error: null }
const listeners = new Set<() => void>()

function set(patch: Partial<State>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

const supportsSolana = (w: StandardWallet) =>
  w.chains?.some((c) => c.startsWith('solana:')) && CONNECT in w.features && SIGN_TX in w.features

let started = false
function startDiscovery() {
  if (started || typeof window === 'undefined') return
  started = true
  const api = {
    register: (...wallets: StandardWallet[]) => {
      const known = new Set(state.wallets.map((w) => w.name))
      const fresh = wallets.filter((w) => supportsSolana(w) && !known.has(w.name))
      if (fresh.length) set({ wallets: [...state.wallets, ...fresh] })
      return () => {}
    },
  }
  // Wallets that load after us announce themselves with this event...
  window.addEventListener('wallet-standard:register-wallet', (event) => {
    const callback = (event as CustomEvent<(a: typeof api) => void>).detail
    if (typeof callback === 'function') callback(api)
  })
  // ...and wallets that loaded before us are waiting for this one.
  window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api }))
}

export async function connectWallet(wallet: StandardWallet): Promise<void> {
  set({ connecting: true, error: null })
  try {
    const { accounts } = await (wallet.features[CONNECT] as ConnectFeature).connect()
    const account = accounts.find((a) => a.chains.some((c) => c.startsWith('solana:'))) ?? accounts[0]
    if (!account) throw new Error('The wallet did not share an account.')
    set({ wallet, account, connecting: false })
  } catch (e) {
    set({ connecting: false, error: e instanceof Error ? e.message : 'The wallet connection was cancelled.' })
  }
}

export async function disconnectWallet(): Promise<void> {
  const feature = state.wallet?.features[DISCONNECT] as DisconnectFeature | undefined
  set({ wallet: null, account: null, error: null })
  try {
    await feature?.disconnect()
  } catch {
    // The wallet is already disconnected on our side; nothing else to do.
  }
}

/** Asks the connected wallet to sign a serialized transaction. The wallet shows it to the user first. */
export async function signTransaction(transaction: Uint8Array, chain: string = SOLANA_MAINNET): Promise<Uint8Array> {
  const { wallet, account } = state
  if (!wallet || !account) throw new Error('Connect a wallet first.')
  const feature = wallet.features[SIGN_TX] as SignTransactionFeature
  const [result] = await feature.signTransaction({ account, transaction, chain })
  if (!result?.signedTransaction) throw new Error('The wallet did not return a signed transaction.')
  return result.signedTransaction
}

export function useWallet(): State {
  startDiscovery()
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
}

export const isSolanaAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim())

export const shortAddress = (a: string) => (a.length > 10 ? `${a.slice(0, 4)}...${a.slice(-4)}` : a)

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}
