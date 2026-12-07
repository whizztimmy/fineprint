import { useEffect, useState } from 'react'
import {
  FLAGS_PROGRAM_ID,
  REASONS,
  explorerAddress,
  explorerTx,
  flagMarket,
  listFlags,
  marketKey,
  reasonLabel,
  withdrawFlag,
  type Flag,
} from '../flags'
import { listPositions } from '../api'
import { shortAddress, useWallet } from '../wallet'

interface Notice {
  tone: 'pass' | 'fail'
  text: string
  signature?: string
}

// Wallets are free to create, so a flag from a wallet with money in the market says more.
// Only the first few flaggers are checked, to stay inside Jupiter's rate limit.
const HOLDER_CHECK_LIMIT = 10

function holderLine(holders: number, checked: number, total: number): string {
  if (total === 1) return holders ? 'The flagging wallet holds a position in this market on Jupiter.' : 'The flagging wallet does not hold a position in this market on Jupiter.'
  const of = checked < total ? `the first ${checked} flagging wallets` : `the ${checked} flagging wallets`
  if (holders === 0) return `None of ${of} hold a position in this market on Jupiter.`
  return `${holders} of ${of} hold a position in this market on Jupiter.`
}

function countLine(n: number): string {
  if (n === 0) return 'No wallet has flagged these rules yet.'
  return n === 1 ? '1 wallet has flagged these rules.' : `${n} wallets have flagged these rules.`
}

/**
 * Flags that traders have raised against a market's rules. They are stored by the Fineprint
 * flags program on Solana (program/lib.rs), one per wallet per market, and read without a wallet.
 */
export function FlagsPanel({ marketId }: { marketId: string }) {
  const { account, wallet } = useWallet()
  const owner = account?.address ?? null
  const [flags, setFlags] = useState<Flag[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reason, setReason] = useState(0)
  const [busy, setBusy] = useState<'flag' | 'withdraw' | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [version, setVersion] = useState(0)
  const [holders, setHolders] = useState<{ of: Flag[]; holders: number; checked: number } | null>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    listFlags(marketId, ctrl.signal)
      .then((found) => {
        setFlags(found)
        setLoadFailed(false)
      })
      .catch(() => !ctrl.signal.aborted && setLoadFailed(true))
    return () => ctrl.abort()
  }, [marketId, version])

  // Which flagging wallets actually hold this market. Public data, read from Jupiter.
  useEffect(() => {
    if (!flags?.length) return
    const ctrl = new AbortController()
    const wallets = flags.slice(0, HOLDER_CHECK_LIMIT).map((f) => f.flagger)
    Promise.all(wallets.map((w) => listPositions(w, ctrl.signal).then((ps) => ps.some((p) => p.marketId === marketId))))
      .then((held) => setHolders({ of: flags, holders: held.filter(Boolean).length, checked: wallets.length }))
      .catch(() => {
        // Leave the line out if Jupiter cannot be reached. The flag count still stands.
      })
    return () => ctrl.abort()
  }, [flags, marketId])

  if (!marketKey(marketId)) return null

  const mine = owner ? (flags?.find((f) => f.flagger === owner) ?? null) : null
  const byReason = REASONS.map((r) => ({ ...r, count: flags?.filter((f) => f.reason === r.id).length ?? 0 })).filter(
    (r) => r.count > 0,
  )

  async function run(kind: 'flag' | 'withdraw') {
    if (!owner) return
    setBusy(kind)
    setNotice(null)
    try {
      const signature = kind === 'flag' ? await flagMarket(marketId, reason, owner) : await withdrawFlag(marketId, owner)
      setNotice({
        tone: 'pass',
        text: kind === 'flag' ? 'Your flag is recorded on Solana.' : 'Your flag was withdrawn and its deposit returned.',
        signature,
      })
      setReason(0)
      setVersion((v) => v + 1)
    } catch (e) {
      setNotice({ tone: 'fail', text: e instanceof Error ? e.message : 'Something went wrong.' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="card flags" aria-labelledby="flags-h">
      <header className="card-head">
        <div>
          <p className="eyebrow">What other traders found</p>
          <h2 id="flags-h">Flags on these rules</h2>
        </div>
        <span className="pill pill-neutral">Solana devnet</span>
      </header>

      {flags === null && !loadFailed && (
        <div aria-busy="true">
          <span className="sk sk-line" />
          <span className="sk sk-line" />
        </div>
      )}

      {loadFailed && (
        <p className="banner banner-warn flags-retry">
          Could not read flags from Solana devnet.
          <button className="link-btn" onClick={() => setVersion((v) => v + 1)}>
            Try again
          </button>
        </p>
      )}

      {flags !== null && (
        <>
          <p className="flags-count">
            <strong>{flags.length}</strong>
            <span>{countLine(flags.length)}</span>
          </p>

          {holders?.of === flags && <p className="flags-holders">{holderLine(holders.holders, holders.checked, flags.length)}</p>}

          {byReason.length > 0 && (
            <dl className="rows rows-quiet">
              {byReason.map((r) => (
                <div className="row" key={r.id}>
                  <dt>{r.label}</dt>
                  <dd>{r.count}</dd>
                </div>
              ))}
            </dl>
          )}

          {mine ? (
            <div className="flag-form">
              <p className="flag-mine">
                You flagged this market: <strong>{reasonLabel(mine.reason).toLowerCase()}</strong>.
              </p>
              <button className="btn btn-quiet" disabled={busy !== null} onClick={() => run('withdraw')}>
                {busy === 'withdraw' ? `Waiting for ${wallet?.name ?? 'your wallet'}...` : 'Withdraw my flag'}
              </button>
            </div>
          ) : owner ? (
            <div className="flag-form">
              <label className="flag-reason">
                <span className="label">Read the rules and found a problem?</span>
                <select value={reason} disabled={busy !== null} onChange={(e) => setReason(Number(e.target.value))}>
                  <option value={0}>Choose what is wrong</option>
                  {REASONS.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn" disabled={reason === 0 || busy !== null} onClick={() => run('flag')}>
                {busy === 'flag' ? `Waiting for ${wallet?.name ?? 'your wallet'}...` : 'Flag these rules'}
              </button>
            </div>
          ) : (
            <p className="muted">Connect a wallet to add your own flag. Reading flags needs no wallet.</p>
          )}
        </>
      )}

      {notice && (
        <p className={`banner banner-${notice.tone}`} role={notice.tone === 'fail' ? 'alert' : 'status'}>
          {notice.text}{' '}
          {notice.signature && (
            <a href={explorerTx(notice.signature)} target="_blank" rel="noreferrer noopener">
              View transaction {shortAddress(notice.signature)}
            </a>
          )}
        </p>
      )}

      <p className="footnote">
        Each wallet can flag a market once. That limit is enforced by{' '}
        <a href={explorerAddress(FLAGS_PROGRAM_ID)} target="_blank" rel="noreferrer noopener">
          a Solana program
        </a>
        , and the flags are public accounts anyone can read. It runs on devnet, Solana's test network, so no real money is
        involved: a flag takes a deposit of about 0.0015 devnet SOL, returned when you withdraw it. Flags are opinions
        from wallets, not verified facts, and wallets are free to create, so Fineprint also shows which flagging wallets hold
        a position in the market.
      </p>
    </section>
  )
}
