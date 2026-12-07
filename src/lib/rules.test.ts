import { describe, expect, it } from 'vitest'
import { analyzeRules } from './rules'

const ids = (text: string) => analyzeRules(text).findings.map((f) => f.id)
const find = (text: string, id: string) => analyzeRules(text).findings.find((f) => f.id === id)

// Wording modelled on rules published for live markets.
const CLEAR = `This market will immediately resolve to "Yes" if any Binance 1 minute candle for Bitcoin (BTC/USDT) between November 24, 2025, 14:00 and December 31, 2026, 23:59 in the ET timezone has a final "Low" price equal to or lower than the price specified in the title. Otherwise, this market will resolve to "No."

The resolution source for this market is Binance, specifically the BTC/USDT "Low" prices available at https://www.binance.com/en/trade/BTC_USDT, with the chart settings on "1m" for one-minute candles selected on the top bar.`

const CONSENSUS_ONLY = `This market will resolve to the largest company in the world by market cap on December 31, 2026, as of market close.

The resolution source for this market will be a consensus of credible reporting.`

const CONSENSUS_BACKUP = `This market will resolve according to the team that wins the 2026-27 UEFA Champions League. If the final is cancelled or no winner is declared by June 30, 2027, 11:59 PM ET, this market will resolve to "Other".

The primary resolution source will be official information from UEFA Champions League; however, a consensus of credible reporting may also be used.`

describe('analyzeRules', () => {
  it('rates precise, sourced rules as clear', () => {
    const r = analyzeRules(CLEAR)
    expect(r.clarity).toBe('clear')
    expect(r.score).toBe(0)
    expect(r.sourceUrls).toEqual(['https://www.binance.com/en/trade/BTC_USDT'])
    expect(ids(CLEAR)).toEqual(expect.arrayContaining(['source', 'tz', 'default']))
  })

  it('finds the default outcome', () => {
    expect(analyzeRules(CLEAR).defaultOutcome).toBe('No')
  })

  it('does not cut a quoted sentence at the dot inside a URL', () => {
    expect(find(CLEAR, 'source')?.quote).toContain('binance.com/en/trade/BTC_USDT')
  })

  it('treats "consensus of credible reporting" as a dispute risk when it is the only source', () => {
    const f = find(CONSENSUS_ONLY, 'consensus')
    expect(f?.level).toBe('risk')
    expect(f?.quote).toBe('The resolution source for this market will be a consensus of credible reporting.')
  })

  it('does not count a consensus sentence as a named source', () => {
    expect(ids(CONSENSUS_ONLY)).not.toContain('source')
    expect(ids(CONSENSUS_ONLY)).not.toContain('no-source')
  })

  it('rates short, consensus-only rules with an untimed deadline as high ambiguity', () => {
    const r = analyzeRules(CONSENSUS_ONLY)
    expect(r.clarity).toBe('high')
    expect(ids(CONSENSUS_ONLY)).toEqual(expect.arrayContaining(['consensus', 'thin']))
  })

  it('downgrades reporting to a warning when an official source comes first', () => {
    const f = find(CONSENSUS_BACKUP, 'consensus')
    expect(f?.level).toBe('warn')
    expect(f?.title).toBe('News reports are the backup source')
    // The same sentence must not be counted twice as a swappable source.
    expect(ids(CONSENSUS_BACKUP)).not.toContain('fallback')
    expect(analyzeRules(CONSENSUS_BACKUP).clarity).toBe('some')
  })

  it('notes when edge cases are spelled out', () => {
    expect(find(CONSENSUS_BACKUP, 'edge')?.level).toBe('good')
  })

  it('flags platform discretion', () => {
    const text = `${CLEAR}\n\nPolymarket may issue a clarification at its sole discretion if the outcome is unclear.`
    expect(find(text, 'discretion')?.level).toBe('risk')
  })

  it('flags wording with no fixed threshold', () => {
    const text = `${CLEAR}\n\nA ceasefire counts if it broadly halts hostilities and is substantially observed.`
    expect(find(text, 'subjective')?.level).toBe('warn')
  })

  it('accepts time zones written out in words', () => {
    const text =
      'This market will resolve to "Yes" if a ceasefire goes into effect by December 31, 2027, 11:59 PM Eastern European Time (EET). The resolution source is the official statement at https://example.org/statement. Further detail is given so that the rules are not treated as too short to cover unusual outcomes such as a delay.'
    expect(ids(text)).toContain('tz')
    expect(ids(text)).not.toContain('no-tz')
  })

  it('flags a cutoff date with no time zone', () => {
    const text =
      'This market will resolve to "Yes" if the bill is signed by March 31, 2027. The resolution source is the official register at https://example.org/register. Further detail is given so that the rules are not treated as too short to cover unusual outcomes such as a delay.'
    expect(ids(text)).toContain('no-tz')
  })

  it('reports missing rules', () => {
    const r = analyzeRules('', '')
    expect(r.clarity).toBe('none')
    expect(r.findings[0].level).toBe('risk')
  })

  it('lists the most serious findings first', () => {
    const order = { risk: 0, warn: 1, info: 2, good: 3 }
    const levels = analyzeRules(CONSENSUS_ONLY + '\n\n' + CONSENSUS_BACKUP).findings.map((f) => order[f.level])
    expect(levels).toEqual([...levels].sort((a, b) => a - b))
  })

  it('produces highlights that stay inside the text and never overlap', () => {
    for (const text of [CLEAR, CONSENSUS_ONLY, CONSENSUS_BACKUP]) {
      const r = analyzeRules(text)
      let cursor = 0
      for (const h of r.highlights) {
        expect(h.start).toBeGreaterThanOrEqual(cursor)
        expect(h.end).toBeGreaterThan(h.start)
        expect(h.end).toBeLessThanOrEqual(r.text.length)
        cursor = h.end
      }
    }
  })
})
