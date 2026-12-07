// Measures the rules reader against real dispute history.
//
// Polymarket's public market list records, for every closed market, whether its proposed
// outcome was disputed on the UMA oracle. Most Jupiter Predict markets carry Polymarket's
// rule text, so this runs the same reader the app uses over those texts and compares its
// verdict with what actually happened.
//
//   node research/rules-backtest.mjs <main-cache.json> <fresh-cache.json>
//
// Three groups are reported:
//   fit    the 14,000 highest-volume closed markets, those closed before SPLIT. The reader's
//          points and cut-offs were chosen looking at these.
//   later  the same list, closed on or after SPLIT. Not used to choose points or cut-offs.
//   fresh  the next 6,000 markets by volume. Never looked at while building the reader.
//
// A dispute is not proof that the wording was vague (some are about timing or a bad
// proposal), so read the result as a correlation, not a prediction for any one market.
import fs from 'node:fs'
import { analyzeRules } from '../src/lib/rules.ts'

const API = 'https://gamma-api.polymarket.com/markets'
const SPLIT = '2026-07-01'
const [mainCache, freshCache] = process.argv.slice(2)

async function fetchByVolume(count, startCeiling, cache) {
  if (cache && fs.existsSync(cache)) return JSON.parse(fs.readFileSync(cache, 'utf8'))
  const seen = new Map()
  // The list stops paging at 2,000 rows, so walk down in volume windows instead.
  let ceiling = startCeiling
  while (seen.size < count) {
    let last = null
    for (let offset = 0; offset < 2000; offset += 100) {
      const url = `${API}?closed=true&limit=100&offset=${offset}&order=volumeNum&ascending=false` + (ceiling ? `&volume_num_max=${ceiling}` : '')
      let page
      for (let attempt = 0; ; attempt++) {
        try {
          const res = await fetch(url)
          if (res.ok) { page = await res.json(); break }
          if (attempt >= 4) throw new Error(`HTTP ${res.status} at offset ${offset}`)
        } catch (err) {
          // Dropped connections are retried; anything else after five tries is fatal.
          if (attempt >= 4) throw err
        }
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)))
      }
      if (!page.length) { last = 0; break }
      for (const m of page) {
        seen.set(m.id, { id: m.id, event: m.events?.[0]?.id ?? m.id, question: m.question, description: m.description ?? '', statuses: m.umaResolutionStatuses ?? '[]', volume: m.volumeNum ?? 0, closed: m.closedTime ?? '' })
      }
      last = page.at(-1).volumeNum ?? 0
      await new Promise((r) => setTimeout(r, 120))
    }
    console.error(`fetched ${seen.size}, down to $${Math.round(last)}`)
    if (!last || last === ceiling) break
    ceiling = last
  }
  const out = [...seen.values()]
  if (cache) fs.writeFileSync(cache, JSON.stringify(out))
  return out
}

function prepare(raw, skipEvents = new Set()) {
  const markets = raw
    .filter((m) => m.description.trim())
    .map((m) => {
      let statuses = []
      try { statuses = JSON.parse(m.statuses) } catch { /* leave empty */ }
      return { ...m, statuses }
    })
    // Keep only markets whose oracle history was recorded, so a dispute would be visible.
    .filter((m) => m.statuses.length > 0 && !skipEvents.has(m.event))
    .map((m) => ({ ...m, disputed: m.statuses.includes('disputed'), report: analyzeRules(m.description) }))
  // Markets in one event share a rule template and tend to be disputed together, so each
  // event is counted once, using its highest-volume market.
  const byEvent = new Map()
  for (const m of markets) if (!byEvent.has(m.event) || byEvent.get(m.event).volume < m.volume) byEvent.set(m.event, m)
  return [...byEvent.values()]
}

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a')
// Risk ratio with a 95% interval (log method).
function riskRatio(a, n1, b, n2) {
  if (!a || !b) return null
  const rr = a / n1 / (b / n2)
  const se = Math.sqrt(1 / a - 1 / n1 + 1 / b - 1 / n2)
  return { rr: +rr.toFixed(2), lo: +Math.exp(Math.log(rr) - 1.96 * se).toFixed(2), hi: +Math.exp(Math.log(rr) + 1.96 * se).toFixed(2) }
}
const fmtRR = (r) => (r ? `${r.rr}x (95% interval ${r.lo} to ${r.hi})` : 'n/a')

function table(rows, label) {
  const groups = { clear: { n: 0, disputed: 0 }, some: { n: 0, disputed: 0 }, high: { n: 0, disputed: 0 } }
  for (const m of rows) {
    const g = groups[m.report.clarity]
    if (!g) continue
    g.n++
    if (m.disputed) g.disputed++
  }
  const total = rows.length, disputed = rows.filter((m) => m.disputed).length
  console.log(`\n## ${label}: ${total} events, ${disputed} disputed (${pct(disputed, total)})`)
  for (const k of ['clear', 'some', 'high']) console.log(`  ${k.padEnd(6)} n=${String(groups[k].n).padStart(5)}  disputed=${String(groups[k].disputed).padStart(4)}  rate=${pct(groups[k].disputed, groups[k].n)}`)
  const { clear: c, high: h } = groups
  const ratio = riskRatio(h.disputed, h.n, c.disputed, c.n)
  console.log(`  high vs clear: ${fmtRR(ratio)}`)
  return { events: total, disputed, groups, highVsClear: ratio }
}

const main = prepare(await fetchByVolume(14_000, null, mainCache))
const fit = main.filter((m) => m.closed < SPLIT), later = main.filter((m) => m.closed >= SPLIT)

console.log(`## Dispute rate by score, fit period only (${fit.length} events)`)
const byScore = new Map()
for (const m of fit) {
  const g = byScore.get(m.report.score) ?? { n: 0, d: 0 }
  g.n++
  if (m.disputed) g.d++
  byScore.set(m.report.score, g)
}
for (const [s, g] of [...byScore].sort((a, b) => a[0] - b[0])) console.log(`  score ${String(s).padStart(3)}  n=${String(g.n).padStart(5)}  ${pct(g.d, g.n)}`)

const result = { ranOn: new Date().toISOString().slice(0, 10), split: SPLIT, fit: table(fit, `Fit period, closed before ${SPLIT}`), later: table(later, `Later period, closed from ${SPLIT}`) }

if (freshCache) {
  const floor = Math.min(...main.map((m) => m.volume))
  const seenEvents = new Set(main.map((m) => m.event))
  const fresh = prepare(await fetchByVolume(6_000, floor, freshCache), seenEvents)
  result.fresh = table(fresh, 'Fresh markets, never used to build the reader')
}

console.log('\n## By finding, fit period (dispute rate with the finding vs without)')
const ids = [...new Set(fit.flatMap((m) => m.report.findings.map((f) => f.id)))].sort()
result.findings = {}
for (const id of ids) {
  const withF = fit.filter((m) => m.report.findings.some((f) => f.id === id))
  const without = fit.filter((m) => !m.report.findings.some((f) => f.id === id))
  const a = withF.filter((m) => m.disputed).length, b = without.filter((m) => m.disputed).length
  result.findings[id] = { n: withF.length, disputed: a, ratio: riskRatio(a, withF.length, b, without.length) }
  console.log(`  ${id.padEnd(15)} n=${String(withF.length).padStart(5)}  with=${pct(a, withF.length).padStart(6)}  without=${pct(b, without.length).padStart(6)}  ${fmtRR(result.findings[id].ratio)}`)
}
const closed = main.map((m) => m.closed).filter(Boolean).sort()
result.from = closed[0]?.slice(0, 10)
result.to = closed.at(-1)?.slice(0, 10)
console.log(`\nmain sample closed between ${result.from} and ${result.to}`)
fs.writeFileSync(new URL('./rules-backtest-result.json', import.meta.url), JSON.stringify(result, null, 1) + '\n')
