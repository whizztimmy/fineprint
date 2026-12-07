import { useEffect, useRef, useState } from 'react'
import { ApiError, buildBuyOrder, executeOrder, getOrderStatus, type BuiltOrder } from '../api'
import { cents, microToUsd, num, usd } from '../lib/format'
import type { Check, Quote } from '../lib/quote'
import { base64ToBytes, bytesToBase64, shortAddress, signTransaction, useWallet } from '../wallet'

type Step =
  | { name: 'building' }
  | { name: 'review'; built: BuiltOrder }
  | { name: 'signing'; built: BuiltOrder }
  | { name: 'sent'; built: BuiltOrder; signature?: string; status: string }
  | { name: 'error'; message: string }

interface Props {
  marketId: string
  question: string
  sideLabel: string
  isYes: boolean
  amount: number
  quote: Quote
  checks: Check[]
  onClose: () => void
}

function explain(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'INSUFFICIENT_FUNDS') return 'This wallet does not hold enough USDC for this order.'
    if (/unsupported_region/i.test(e.code) || /not available in your region/i.test(e.message))
      return 'Jupiter does not accept prediction orders from your region.'
    return e.message
  }
  return e instanceof Error ? e.message : 'Something went wrong.'
}

export function OrderDialog({ marketId, question, sideLabel, isYes, amount, quote, checks, onClose }: Props) {
  const { account, wallet } = useWallet()
  const [step, setStep] = useState<Step>({ name: 'building' })
  const ref = useRef<HTMLDialogElement>(null)
  const owner = account?.address ?? null

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  // Ask Jupiter to build the order. Nothing is signed or sent at this point.
  useEffect(() => {
    if (!owner) return
    let cancelled = false
    setStep({ name: 'building' })
    buildBuyOrder({ ownerPubkey: owner, marketId, isYes, amountUsd: amount })
      .then((built) => {
        if (cancelled) return
        if (!built.transaction) setStep({ name: 'error', message: 'Jupiter did not return a transaction for this order.' })
        else setStep({ name: 'review', built })
      })
      .catch((e) => !cancelled && setStep({ name: 'error', message: explain(e) }))
    return () => {
      cancelled = true
    }
  }, [owner, marketId, isYes, amount])

  // After sending, follow the order until Jupiter's keepers fill it or give up.
  const sentOrder = step.name === 'sent' ? step.built.order.orderPubkey : null
  const sentStatus = step.name === 'sent' ? step.status : null
  useEffect(() => {
    if (!sentOrder || sentStatus === 'filled' || sentStatus === 'failed') return
    let tries = 0
    const t = setInterval(async () => {
      tries++
      try {
        const { status } = await getOrderStatus(sentOrder)
        if (status) setStep((s) => (s.name === 'sent' ? { ...s, status } : s))
      } catch {
        // Status is not available for the first few seconds after sending.
      }
      if (tries >= 20) clearInterval(t)
    }, 3000)
    return () => clearInterval(t)
  }, [sentOrder, sentStatus])

  async function signAndSend(built: BuiltOrder) {
    setStep({ name: 'signing', built })
    try {
      const signed = await signTransaction(base64ToBytes(built.transaction!))
      const result = await executeOrder(bytesToBase64(signed), built.execution?.context)
      if (result.error) throw new Error(result.error)
      setStep({ name: 'sent', built, signature: result.signature, status: result.status ?? 'created' })
    } catch (e) {
      setStep({ name: 'error', message: explain(e) })
    }
  }

  const failed = checks.filter((c) => c.status === 'fail')
  const built = 'built' in step ? step.built : null
  const jupFee = built?.order.estimatedTotalFeeUsd ? microToUsd(built.order.estimatedTotalFeeUsd) : null
  const jupContracts = built?.order.contractsDecimal ? Number(built.order.contractsDecimal) : null
  const jupMax = built?.order.maxBuyPriceUsd ? microToUsd(built.order.maxBuyPriceUsd) : null

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="order-h">
      <header className="dialog-head">
        <div>
          <p className="eyebrow">Place this trade</p>
          <h2 id="order-h">
            {usd(amount)} on {sideLabel}
          </h2>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <p className="dialog-q">{question}</p>

      {!owner && <p className="banner banner-warn">Connect a Solana wallet to build this order.</p>}

      {owner && step.name === 'building' && (
        <div className="dialog-body" aria-busy="true">
          <span className="sk sk-line" />
          <span className="sk sk-line" />
          <span className="sk sk-line" />
          <p className="footnote">Asking Jupiter to build the order. Nothing is signed yet.</p>
        </div>
      )}

      {step.name === 'error' && (
        <div className="dialog-body">
          <p className="banner banner-fail">{step.message}</p>
          <p className="footnote">No order was placed.</p>
        </div>
      )}

      {built && (step.name === 'review' || step.name === 'signing') && (
        <div className="dialog-body">
          <table className="compare">
            <thead>
              <tr>
                <th />
                <th>Fineprint estimate</th>
                <th>Jupiter's order</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th>Contracts</th>
                <td>{num(quote.contracts, 2)}</td>
                <td>{jupContracts === null ? 'n/a' : num(jupContracts, 2)}</td>
              </tr>
              <tr>
                <th>Fee</th>
                <td>{usd(quote.fee)}</td>
                <td>{jupFee === null ? 'n/a' : usd(jupFee)}</td>
              </tr>
              <tr>
                <th>Price</th>
                <td>avg {cents(quote.avgPrice)}</td>
                <td>{jupMax === null ? 'n/a' : `up to ${cents(jupMax)}`}</td>
              </tr>
            </tbody>
          </table>

          {failed.length > 0 && (
            <div className="banner banner-warn">
              <strong>
                {failed.length} {failed.length === 1 ? 'check' : 'checks'} did not pass:
              </strong>
              <ul className="plain-list">
                {failed.map((c) => (
                  <li key={c.id}>
                    {c.label}. {c.summary}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="footnote">
            This is a real order paid in USDC from {shortAddress(owner ?? '')}. Jupiter builds the transaction, your
            wallet shows it to you, and nothing moves until you approve it there. Orders are filled by Jupiter's keepers
            and are not guaranteed to fill.
          </p>
          <div className="dialog-actions">
            <button className="btn btn-quiet" onClick={onClose}>
              Cancel
            </button>
            <button className="btn" disabled={step.name === 'signing'} onClick={() => signAndSend(built)}>
              {step.name === 'signing' ? 'Waiting for your wallet...' : `Sign in ${wallet?.name ?? 'wallet'}`}
            </button>
          </div>
        </div>
      )}

      {step.name === 'sent' && (
        <div className="dialog-body">
          <p className={`banner ${step.status === 'failed' ? 'banner-fail' : 'banner-pass'}`}>
            {step.status === 'filled'
              ? 'Order filled.'
              : step.status === 'failed'
                ? 'Jupiter could not fill this order. Your funds are returned when the order closes.'
                : 'Order sent. Waiting for Jupiter to fill it.'}
          </p>
          <dl className="rows rows-quiet">
            {step.signature && (
              <div className="row">
                <dt>Transaction</dt>
                <dd>
                  <a href={`https://solscan.io/tx/${step.signature}`} target="_blank" rel="noreferrer noopener">
                    {shortAddress(step.signature)} on Solscan
                  </a>
                </dd>
              </div>
            )}
            <div className="row">
              <dt>Position account</dt>
              <dd>
                <a href={`https://solscan.io/account/${step.built.order.positionPubkey}`} target="_blank" rel="noreferrer noopener">
                  {shortAddress(step.built.order.positionPubkey)}
                </a>
              </dd>
            </div>
            <div className="row">
              <dt>Status</dt>
              <dd className="cap">{step.status}</dd>
            </div>
          </dl>
          <div className="dialog-actions">
            <button className="btn" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      )}
    </dialog>
  )
}
