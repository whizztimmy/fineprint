import { useEffect, useState } from 'react'
import { FLAGS_PROGRAM_ID, explorerAddress, explorerTx, marketKey } from '../flags'
import { dateLabel, pct } from '../lib/format'
import {
  DISPUTED,
  MIN_STAKE_LAMPORTS,
  NOT_DISPUTED,
  OPEN,
  VOID,
  impliedDisputeChance,
  parseSol,
  payout,
  payoutIfRight,
  potOf,
  sideLabel,
  sideTotal,
  sol,
  type PoolState,
  type Side,
  type StakeState,
} from '../lib/pool'
import type { RulesReport } from '../lib/rules'
import { RULES_EVIDENCE, disputeRate } from '../lib/rulesEvidence'
import { RESOLVER, STAKE_DEPOSIT_LAMPORTS, claimStake, getPool, listStakes, openPool, stakeOnPool } from '../pools'
import { shortAddress, useWallet } from '../wallet'

interface Notice {
  tone: 'pass' | 'fail'
  text: string
  signature?: string
}

const SIDES: Side[] = [DISPUTED, NOT_DISPUTED]
const YEAR_SECONDS = 365 * 24 * 60 * 60

const wallets = (n: number) => (n === 1 ? '1 wallet' : `${n} wallets`)

function settledLine(outcome: number): string {
  if (outcome === DISPUTED) return 'Settled: the result was disputed.'
  if (outcome === NOT_DISPUTED) return 'Settled: the result was not disputed.'
  return 'This pool was voided. Every stake can be taken back in full.'
}

/** How often rules with this rating were disputed in the backtest, where the backtest covers the rating. */
function historyLine(clarity: RulesReport['clarity']): string | null {
  const group = clarity === 'high' ? RULES_EVIDENCE.high : clarity === 'clear' ? RULES_EVIDENCE.clear : null
  if (!group) return null
  const rating = clarity === 'high' ? 'High ambiguity' : 'Clear'
  return `For comparison: Fineprint rates these rules ${rating}, and across ${RULES_EVIDENCE.markets.toLocaleString('en-US')} past markets, rules with that rating were disputed ${disputeRate(group)} of the time.`
}

/**
 * A pool where wallets stake on whether a market's result will be disputed. It lives in the
 * Fineprint program on Solana devnet (program/lib.rs) and is read without a wallet.
 */
export function PoolPanel({
  marketId,
  closeTime,
  clarity,
}: {
  marketId: string
  /** When the market itself closes, in unix seconds. Staking stops then. */
  closeTime: number | null
  clarity: RulesReport['clarity']
}) {
  const { account, wallet } = useWallet()
  const owner = account?.address ?? null
  const [data, setData] = useState<{ pool: PoolState | null; stakes: StakeState[] } | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [side, setSide] = useState<Side>(DISPUTED)
  const [amountText, setAmountText] = useState('0.01')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [version, setVersion] = useState(0)
  const [now] = useState(() => Math.floor(Date.now() / 1000))

  useEffect(() => {
    const ctrl = new AbortController()
    getPool(marketId, ctrl.signal)
      .then(async (pool) => {
        const stakes = pool ? await listStakes(marketId, ctrl.signal) : []
        setData({ pool, stakes })
        setLoadFailed(false)
      })
      .catch(() => !ctrl.signal.aborted && setLoadFailed(true))
    return () => ctrl.abort()
  }, [marketId, version])

  if (!marketKey(marketId)) return null

  const pool = data?.pool ?? null
  const stakes = data?.stakes ?? []
  const mine = owner ? stakes.filter((s) => s.staker === owner) : []
  const staking = !!pool && pool.outcome === OPEN && now < pool.closesAt
  const canOpen = closeTime !== null && closeTime > now + 60
  const waiting = `Waiting for ${wallet?.name ?? 'your wallet'}...`

  const lamports = parseSol(amountText)
  const tooSmall = lamports !== null && lamports < MIN_STAKE_LAMPORTS
  const alreadyOnSide = mine.some((s) => s.side === side)
  const ifRight = pool && lamports ? payoutIfRight(pool, side, lamports) : 0
  const otherSideEmpty = !!pool && sideTotal(pool, side === DISPUTED ? NOT_DISPUTED : DISPUTED) === 0
  const chance = pool ? impliedDisputeChance(pool) : null
  const history = historyLine(clarity)

  async function run(key: string, done: string, action: () => Promise<string>) {
    setBusy(key)
    setNotice(null)
    try {
      const signature = await action()
      setNotice({ tone: 'pass', text: done, signature })
      setVersion((v) => v + 1)
    } catch (e) {
      setNotice({ tone: 'fail', text: e instanceof Error ? e.message : 'Something went wrong.' })
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="card pool" aria-labelledby="pool-h">
      <header className="card-head">
        <div>
          <p className="eyebrow">Cover the dispute risk</p>
          <h2 id="pool-h">Dispute pool</h2>
        </div>
        <span className="pill pill-neutral">Solana devnet</span>
      </header>

      <p className="pool-lede">
        Will this market's result be disputed? Wallets stake test SOL on either answer, and the side that was right
        shares everything staked. For someone holding this market, a stake on "disputed" works as cover: it pays out in
        the case where the position is most at risk.
      </p>

      {data === null && !loadFailed && (
        <div aria-busy="true">
          <span className="sk sk-line" />
          <span className="sk sk-line" />
        </div>
      )}

      {loadFailed && (
        <p className="banner banner-warn flags-retry">
          Could not read the pool from Solana devnet.
          <button className="link-btn" onClick={() => setVersion((v) => v + 1)}>
            Try again
          </button>
        </p>
      )}

      {data !== null && !pool && (
        <div className="pool-empty">
          <p>
            <strong>Nobody has opened a pool for this market yet.</strong>{' '}
            {canOpen
              ? 'Opening one creates an empty pool that anyone can stake in until the market closes.'
              : 'A pool can only be opened while the market is still open and lists a closing time.'}
          </p>
          {canOpen &&
            (owner ? (
              <button
                className="btn"
                disabled={busy !== null}
                onClick={() =>
                  run('open', 'The pool is open on Solana.', () =>
                    openPool(marketId, Math.min(closeTime, now + YEAR_SECONDS), owner),
                  )
                }
              >
                {busy === 'open' ? waiting : 'Open the pool'}
              </button>
            ) : (
              <p className="muted">Connect a wallet to open one.</p>
            ))}
        </div>
      )}

      {pool && (
        <>
          <div className="pool-sides">
            {SIDES.map((s) => {
              const total = sideTotal(pool, s)
              const count = stakes.filter((x) => x.side === s).length
              const won = pool.outcome === s
              return (
                <div className={'pool-side' + (won ? ' is-won' : '')} key={s}>
                  <p className="label">{s === DISPUTED ? 'Staked on disputed' : 'Staked on not disputed'}</p>
                  <p className="pool-amount">
                    {sol(total)} <span>SOL</span>
                  </p>
                  <p className="pool-sub">{won ? 'This side was right' : pool.outcome === OPEN ? (count ? `from ${wallets(count)}` : 'no stakes yet') : ' '}</p>
                </div>
              )
            })}
          </div>

          {potOf(pool) > 0 && (
            <div className="pool-bar" aria-hidden="true">
              <span style={{ flexGrow: pool.disputedTotal }} className="pool-bar-yes" />
              <span style={{ flexGrow: pool.cleanTotal }} />
            </div>
          )}

          {pool.outcome === OPEN ? (
            <div className="pool-price">
              <p>
                {chance !== null ? (
                  <>
                    The stakes put the chance of a dispute at <strong>{pct(chance, 0)}</strong>.
                  </>
                ) : potOf(pool) === 0 ? (
                  'No stakes yet, so the pool has no price.'
                ) : (
                  'Only one side has stakes, so the pool has no price yet.'
                )}{' '}
                {staking
                  ? `Staking closes ${dateLabel(pool.closesAt * 1000)}, when the market does.`
                  : `Staking closed ${dateLabel(pool.closesAt * 1000)}. The result has not been recorded yet.`}
              </p>
              {history && <p>{history}</p>}
            </div>
          ) : (
            <p className={`banner banner-${pool.outcome === VOID ? 'warn' : 'pass'} in-card`}>{settledLine(pool.outcome)}</p>
          )}

          {mine.length > 0 && (
            <ul className="pool-mine">
              {mine.map((s) => {
                const due = payout(pool, s)
                const key = `claim-${s.side}`
                return (
                  <li key={s.address}>
                    <p>
                      You staked <strong>{sol(s.lamports)} SOL</strong> on {sideLabel(s.side).toLowerCase()}.
                      {due === 0 && ' That side lost, so the stake is gone. Closing it returns its small deposit.'}
                    </p>
                    {due !== null && (
                      <button
                        className={due > 0 ? 'btn' : 'btn btn-quiet'}
                        disabled={busy !== null}
                        onClick={() =>
                          run(
                            key,
                            due > 0 ? `${sol(due)} SOL was paid to your wallet.` : 'The stake was closed and its deposit returned.',
                            () => claimStake(marketId, s.side, owner!),
                          )
                        }
                      >
                        {busy === key ? waiting : due > 0 ? `Claim ${sol(due)} SOL` : 'Close this stake'}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          {staking &&
            (owner ? (
              <div className="pool-form">
                <div className="pool-field">
                  <span className="label">I think the result will be</span>
                  <div className="segmented" role="radiogroup" aria-label="Side of the pool">
                    {SIDES.map((s) => (
                      <button
                        key={s}
                        role="radio"
                        aria-checked={side === s}
                        className={'seg' + (side === s ? ' is-on' : '')}
                        disabled={busy !== null}
                        onClick={() => setSide(s)}
                      >
                        {sideLabel(s)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="pool-field">
                  <label className="label" htmlFor="pool-amount">
                    I stake
                  </label>
                  <div className="amount amount-pool">
                    <input
                      id="pool-amount"
                      inputMode="decimal"
                      value={amountText}
                      disabled={busy !== null}
                      onChange={(e) => setAmountText(e.target.value.replace(/[^0-9.]/g, ''))}
                    />
                    <span className="suffix">SOL</span>
                  </div>
                </div>
                <button
                  className="btn"
                  disabled={busy !== null || !lamports || tooSmall || alreadyOnSide}
                  onClick={() =>
                    run('stake', `Your stake of ${sol(lamports!)} SOL is in the pool.`, () =>
                      stakeOnPool(marketId, side, lamports!, owner),
                    )
                  }
                >
                  {busy === 'stake' ? waiting : 'Stake test SOL'}
                </button>
                <p className="pool-hint">
                  {alreadyOnSide
                    ? 'This wallet already has a stake on that side. Each wallet can stake once per side.'
                    : tooSmall
                      ? `The smallest stake is ${sol(MIN_STAKE_LAMPORTS)} SOL.`
                      : !lamports
                        ? 'Enter how much test SOL to stake.'
                        : otherSideEmpty
                          ? 'Nobody has staked on the other side yet. Unless someone does, being right only gets your stake back.'
                          : `If you are right and nobody else stakes, you get back ${sol(ifRight)} SOL: your ${sol(lamports)} plus ${sol(ifRight - lamports)} from the other side. If you are wrong, you lose the stake.`}
                </p>
              </div>
            ) : (
              <p className="muted">Connect a wallet to stake. Reading the pool needs no wallet.</p>
            ))}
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
        A result counts as disputed if it is formally challenged on the market's oracle. This is a working prototype on
        devnet, Solana's test network. The SOL is free test SOL with no value, so nothing
        here is real money, and the pool only holds what real wallets have staked. The stakes are held and paid out by{' '}
        <a href={explorerAddress(FLAGS_PROGRAM_ID)} target="_blank" rel="noreferrer noopener">
          a Solana program
        </a>
        , not by Fineprint. One thing is still trusted: the result is recorded by hand by{' '}
        <a href={explorerAddress(RESOLVER)} target="_blank" rel="noreferrer noopener">
          a single key
        </a>{' '}
        held by the project. A stake also takes a deposit of about {sol(STAKE_DEPOSIT_LAMPORTS)} SOL, returned when it is
        claimed.
      </p>
    </section>
  )
}
