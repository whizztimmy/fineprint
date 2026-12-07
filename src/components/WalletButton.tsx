import { useEffect, useRef, useState } from 'react'
import { connectWallet, disconnectWallet, shortAddress, useWallet } from '../wallet'

export function WalletButton({ onCheckPositions }: { onCheckPositions: (address: string) => void }) {
  const { wallets, account, wallet, connecting, error } = useWallet()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  return (
    <div className="wallet" ref={ref}>
      <button className={'wallet-btn' + (account ? ' is-connected' : '')} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {account ? (
          <>
            {wallet?.icon && <img src={wallet.icon} alt="" />}
            {shortAddress(account.address)}
          </>
        ) : connecting ? (
          'Connecting...'
        ) : (
          <span>
            Connect<span className="wide-only"> wallet</span>
          </span>
        )}
      </button>

      {open && (
        <div className="popover" role="dialog" aria-label="Wallet">
          {account ? (
            <>
              <p className="label">Connected with {wallet?.name}</p>
              <p className="popover-address">{account.address}</p>
              <button
                className="popover-item"
                onClick={() => {
                  onCheckPositions(account.address)
                  setOpen(false)
                }}
              >
                Check my positions
              </button>
              <button
                className="popover-item"
                onClick={() => {
                  void disconnectWallet()
                  setOpen(false)
                }}
              >
                Disconnect
              </button>
            </>
          ) : wallets.length > 0 ? (
            <>
              <p className="label">Choose a Solana wallet</p>
              {wallets.map((w) => (
                <button
                  key={w.name}
                  className="popover-item"
                  onClick={async () => {
                    await connectWallet(w)
                    setOpen(false)
                  }}
                >
                  {w.icon && <img src={w.icon} alt="" />}
                  {w.name}
                </button>
              ))}
              {error && <p className="popover-note is-error">{error}</p>}
              <p className="popover-note">Connecting only shares your public address. Fineprint cannot move funds.</p>
            </>
          ) : (
            <>
              <p className="label">No Solana wallet found</p>
              <p className="popover-note">
                Install Phantom, Solflare or Backpack in this browser to connect. You can still check any wallet by
                pasting its address under My positions.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  )
}
