import type { ReactNode } from 'react'
import type { FindingLevel, RulesReport } from '../lib/rules'
import { RULES_EVIDENCE, disputeRate } from '../lib/rulesEvidence'

const LEVEL_LABEL: Record<FindingLevel, string> = {
  risk: 'Dispute risk',
  warn: 'Read twice',
  info: 'Good to know',
  good: 'Clear',
}

const CLARITY: Record<RulesReport['clarity'], { label: string; tone: string }> = {
  clear: { label: 'Clear rules', tone: 'pass' },
  some: { label: 'Some ambiguity', tone: 'warn' },
  high: { label: 'High ambiguity', tone: 'fail' },
  none: { label: 'No rules published', tone: 'fail' },
}

function Highlighted({ report }: { report: RulesReport }) {
  const { text, highlights } = report
  const parts: ReactNode[] = []
  let cursor = 0
  highlights.forEach((h, i) => {
    if (h.start > cursor) parts.push(text.slice(cursor, h.start))
    parts.push(
      <mark key={i} className={`hl hl-${h.level}`}>
        {text.slice(h.start, h.end)}
      </mark>,
    )
    cursor = h.end
  })
  if (cursor < text.length) parts.push(text.slice(cursor))
  return <div className="rules-text">{parts}</div>
}

export function RulesPanel({ report, sideLabel }: { report: RulesReport; sideLabel: string }) {
  const clarity = CLARITY[report.clarity]
  const against =
    report.defaultOutcome && report.defaultOutcome.toLowerCase() !== sideLabel.toLowerCase() && /^(yes|no)$/i.test(sideLabel)
  return (
    <section className="card rules" aria-labelledby="rules-h">
      <header className="card-head">
        <div>
          <p className="eyebrow">What decides it</p>
          <h2 id="rules-h">Resolution rules</h2>
        </div>
        <span className={`pill pill-${clarity.tone}`}>{clarity.label}</span>
      </header>

      <div className="rules-grid">
        <ul className="findings">
          {report.findings.map((f) => (
            <li key={f.id} className={`finding finding-${f.level}`}>
              <span className="finding-tag">{LEVEL_LABEL[f.level]}</span>
              <p className="finding-title">{f.title}</p>
              <p className="finding-detail">
                {f.detail}
                {f.id === 'default' && against && ` You are buying ${sideLabel}, so the burden of proof is on your side.`}
              </p>
              {f.quote && <blockquote>{f.quote}</blockquote>}
            </li>
          ))}
        </ul>

        <div className="rules-source">
          <p className="label">Full rules, as published</p>
          {report.text ? <Highlighted report={report} /> : <p className="muted">Nothing published.</p>}
          {report.sourceUrls.length > 0 && (
            <div className="sources">
              <p className="label">Sources named in the rules</p>
              <ul>
                {report.sourceUrls.slice(0, 4).map((u) => (
                  <li key={u}>
                    <a href={u} target="_blank" rel="noreferrer noopener">
                      {u.replace(/^https?:\/\/(www\.)?/, '')}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
      <p className="footnote">
        Automated reading of the published rules. Checked against history: across {RULES_EVIDENCE.markets.toLocaleString('en-US')} past
        markets it was never tuned on, rules rated High ambiguity were disputed {disputeRate(RULES_EVIDENCE.high)} of the time and rules
        rated Clear {disputeRate(RULES_EVIDENCE.clear)}.{' '}
        <a href={RULES_EVIDENCE.url} target="_blank" rel="noreferrer noopener">
          How it was tested
        </a>
        . It rates the wording. It does not predict how this market will resolve.
      </p>
    </section>
  )
}
