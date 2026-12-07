import { useEffect, useRef, useState } from 'react'
import { ApiError, buildBuyOrder, executeOrder, getOrderStatus, type BuiltOrder } from '../api'
import { cents, microToUsd, num, usd } from '../lib/format'
import type { Check, Quote } from '../lib/quote'
import { base64ToBytes, bytesToBase64, shortAddress, signTransaction, useWallet } from '../wallet'

// Jupiter's side of the order. It is prepared in the background while the person reads the review.
type Build =
  | { status: 'loading' }
  | { status: 'ready'; built: BuiltOrder }
  | { status: 'failed'; message: string }

type Step =
  | { name: 'review' }
  | { name: 'signing' }
  | { name: 'sent'; built: BuiltOrder; signature?: string; status: string }
  | { name: 'error'; message: string }

// A prepared transaction goes stale after about a minute, so it is rebuilt while the review is open.
const REBUILD_MS = 30_000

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

function explain(e: unknown, amount: number): string {
  if (e instanceof ApiError) {
    if (e.code === 'INSUFFICIENT_FUNDS') return `This wallet does not hold enough USDC for a ${usd(amount)} order.`
    if (/unsupported_region/i.test(e.code) || /not available in your region/i.test(e.message))
      return 'Jupiter does not accept prediction orders from your region.'
    return e.message
  }
  return e instanceof Error ? e.message : 'Something went wrong.'
}

export function OrderDialog({ marketId, question, sideLabel, isYes, amount, quote, checks, onClose }: Props) {
  const { account, wallet } = useWallet()
  const [build, setBuild] = useState<Build>({ status: 'loading' })
  const [step, setStep] = useState<Step>({ name: 'review' })
  const [acknowledged, setAcknowledged] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  const owner = account?.address ?? null
  const reviewing = step.name === 'review'

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  // Ask Jupiter to prepare the order. Preparing it signs nothing, sends nothing and moves no money.
  useEffect(() => {
    if (!owner || !reviewing) return
    let cancelled = false
    const prepare = () =>
      buildBuyOrder({ ownerPubkey: owner, marketId, isYes, amountUsd: amount })
        .then((built) => {
          if (cancelled) return
          if (built.transaction) setBuild({ status: 'ready', built })
          else setBuild({ status: 'failed', message: 'Jupiter did not return a transaction for this order.' })
        })
        .catch((e) => {
          if (cancelled) return
          // A failed refresh keeps the last good order rather than blanking the review.
          setBuild((b) => (b.status === 'ready' ? b : { status: 'failed', message: explain(e, amount) }))
        })
    prepare()
    const t = setInterval(() => !document.hidden && prepare(), REBUILD_MS)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [owner, marketId, isYes, amount, reviewing])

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

  async function confirmAndSign(built: BuiltOrder) {
    setStep({ name: 'signing' })
    try {
      const signed = await signTransaction(base64ToBytes(built.transaction!))
      const result = await executeOrder(bytesToBase64(signed), built.execution?.context)
      if (result.error) throw new Error(result.error)
      setStep({ name: 'sent', built, signature: result.signature, status: result.status ?? 'created' })
    } catch (e) {
      setStep({ name: 'error', message: explain(e, amount) })
    }
  }

  const failed = checks.filter((c) => c.status === 'fail')
  const built = build.status === 'ready' ? build.built : null
  const jupFee = built?.order.estimatedTotalFeeUsd ? microToUsd(built.order.estimatedTotalFeeUsd) : null
  const jupContracts = built?.order.contractsDecimal ? Number(built.order.contractsDecimal) : null
  const jupMax = built?.order.maxBuyPriceUsd ? microToUsd(built.order.maxBuyPriceUsd) : null
  const pending = build.status === 'loading' ? 'checking' : 'n/a'
  const needsAck = failed.length > 0
  const canConfirm = !!built && reviewing && (!needsAck || acknowledged)
  const walletName = wallet?.name ?? 'your wallet'

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="order-h">
      <header className="dialog-head">
        <div>
          <p className="eyebrow">{step.name === 'sent' ? 'Order sent' : 'Review before you place'}</p>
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

      {(step.name === 'review' || step.name === 'signing') && (
        <div className="dialog-body">
          <dl className="rows rows-quiet order-summary">
            <div className="row">
              <dt>Total cost with fees</dt>
              <dd>{usd(quote.totalCost)}</dd>
            </div>
            <div className="row">
              <dt>You get back if {sideLabel} wins</dt>
              <dd>{usd(quote.payout)}</dd>
            </div>
            <div className="row">
              <dt>You get back if it loses</dt>
              <dd>{usd(0)}</dd>
            </div>
            <div className="row">
              <dt>Break-even price</dt>
              <dd>{cents(quote.breakeven)}</dd>
            </div>
          </dl>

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
                <td>{jupContracts === null ? pending : num(jupContracts, 2)}</td>
              </tr>
              <tr>
                <th>Fee</th>
                <td>{usd(quote.fee)}</td>
                <td>{jupFee === null ? pending : usd(jupFee)}</td>
              </tr>
              <tr>
                <th>Price</th>
                <td>avg {cents(quote.avgPrice)}</td>
                <td>{jupMax === null ? pending : `up to ${cents(jupMax)}`}</td>
              </tr>
            </tbody>
          </table>

          {!owner && <p className="banner banner-warn">Connect a Solana wallet to place this order.</p>}

          {build.status === 'failed' && (
            <p className="banner banner-fail" role="alert">
              {build.message} <span className="banner-note">Nothing was signed or sent.</span>
            </p>
          )}

          {needsAck && (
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
              <label className="ack">
                <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
                I have read this and still want to place the order
              </label>
            </div>
          )}

          <p className="footnote">
            This is a real order paid in USDC{owner ? ` from ${shortAddress(owner)}` : ''}. Nothing is sent when you open
            this screen. After you confirm here, {walletName} shows the transaction and nothing moves until you approve
            it there. Orders are filled by Jupiter's keepers and are not guaranteed to fill.
          </p>
          <div className="dialog-actions">
            <button className="btn btn-quiet" onClick={onClose}>
              Cancel
            </button>
            <button className="btn" disabled={!canConfirm} onClick={() => built && confirmAndSign(built)}>
              {step.name === 'signing'
                ? `Waiting for ${walletName}...`
                : owner && build.status === 'loading'
                  ? 'Preparing order...'
                  : `Confirm and sign in ${walletName}`}
            </button>
          </div>
        </div>
      )}

      {step.name === 'error' && (
        <div className="dialog-body">
          <p className="banner banner-fail" role="alert">
            {step.message}
          </p>
          <p className="footnote">No order was placed.</p>
          <div className="dialog-actions">
            <button className="btn btn-quiet" onClick={onClose}>
              Close
            </button>
            <button className="btn" onClick={() => setStep({ name: 'review' })}>
              Back to review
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
