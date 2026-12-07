// Reads a market's resolution rules and rates how likely the outcome is to be argued over.
// This is pattern matching, not legal analysis, and it cannot tell you how a market will
// resolve.
//
// The points below are not guesses. They were fitted to the dispute history of closed
// Polymarket markets (most Jupiter Predict markets carry the same rule text) and checked
// on markets the fit never saw: see research/rules-backtest.mjs and the README. What the
// history shows is that single soft words matter little. What matters is how a market is
// settled: by a score or a price feed (rarely disputed), or by someone judging whether an
// event "counts" (often disputed).

export type FindingLevel = 'good' | 'info' | 'warn' | 'risk'

export interface Finding {
  id: string
  level: FindingLevel
  title: string
  detail: string
  quote?: string
}

export interface Highlight {
  start: number
  end: number
  level: FindingLevel
}

export interface RulesReport {
  clarity: 'clear' | 'some' | 'high' | 'none'
  score: number
  findings: Finding[]
  highlights: Highlight[]
  sourceUrls: string[]
  defaultOutcome: 'Yes' | 'No' | null
  text: string
}

interface Pattern {
  id: string
  re: RegExp
  level: FindingLevel
  weight: number
  title: string
  detail: string
}

const PATTERNS: Pattern[] = [
  {
    id: 'consensus',
    re: /consensus of credible (reporting|sources)|credible (reporting|media|news)|widely reported|credible sources?/gi,
    level: 'risk',
    weight: 2,
    title: 'Decided by a judgment call on news reports',
    detail:
      'No single official figure settles this. Someone has to decide which reports count, and that is where most public disputes have started.',
  },
  {
    id: 'discretion',
    re: /sole discretion|reserves? the right|at (its|their|the) (own )?discretion|will be (determined|decided) by (polymarket|kalshi|jupiter|the (team|platform|exchange))|additional clarification|may (issue|provide) (a )?clarification/gi,
    level: 'risk',
    weight: 2,
    title: 'The platform can decide or clarify later',
    detail:
      'The rules leave room for the operator to interpret the outcome or add clarifications after you have bought.',
  },
  {
    id: 'fallback',
    re: /another credible (source|resolution source)|other credible sources?|alternative (source|resolution source)|may (also )?be used|a different source/gi,
    level: 'info',
    weight: 0,
    title: 'The source can be swapped',
    detail: 'If the named source is unavailable, a different one may be used. Two sources can disagree.',
  },
  {
    id: 'subjective',
    re: /\b(significant(ly)?|substantial(ly)?|meaningful(ly)?|generally|typically|reasonabl[ey]|essentially|effectively|largely|broadly|materially|in spirit|clearly intended)\b/gi,
    level: 'warn',
    weight: 1,
    title: 'Wording that needs interpretation',
    detail: 'These words have no fixed threshold, so two reasonable people can read them differently.',
  },
  {
    id: 'split',
    re: /50[-/ ]50|50% ?[-/] ?50%|split (evenly|equally)|resolve(d|s)? (to )?50/gi,
    level: 'info',
    weight: 0,
    title: 'Can resolve 50-50',
    detail: 'In some scenarios, such as a cancellation, each side gets half back. If you paid more than 50 cents you lose money in that case.',
  },
  {
    id: 'early',
    re: /may resolve as soon as|can resolve as soon as|resolve(d)? (early|immediately)|as soon as (the|a|an|it)/gi,
    level: 'info',
    weight: 0,
    title: 'Can resolve before the close date',
    detail: 'Your money may come back sooner than the listed close date.',
  },
  {
    id: 'edge',
    re: /if [^.\n]{0,140}\b(exactly|tie[ds]?|postponed|cancell?ed|delayed|rescheduled|not (released|published|available)|no (statement|data|result|winner))\b/gi,
    level: 'good',
    weight: 0,
    title: 'Edge cases are spelled out',
    detail: 'The rules say what happens in at least one awkward scenario, such as a tie, a delay or missing data.',
  },
]

// A sentence ends at a period followed by whitespace, so URLs stay intact.
const SOURCE_RE = /(the )?(primary )?resolution source(?:[^.\n]|\.(?!\s|$))*\.?/gi
const URL_RE = /https?:\/\/[^\s)"'<>]+/gi
const DEFAULT_RE = /otherwise,?[^.\n]{0,60}resolves? to\s*["“”']?(yes|no)\b|will resolve to\s*["“”']?(yes|no)["“”']?\s*(otherwise|if not)/i
const TZ_RE =
  /\b(ET|EST|EDT|UTC|GMT|PT|PST|PDT|CT|CST|CDT|MT|MST|MDT|CET|CEST|EET|EEST|BST|IST|JST|KST|HKT|SGT|AEST|AEDT)\b|\b(Eastern|Central|Pacific|Mountain|European|Standard|Daylight|Universal|Mean) (\w+ )?Time\b|\btime ?zone\b/
// Only a date used as a cutoff counts: "by March 31", "before June 1", "11:59 PM".
const DATE_RE =
  /\b(by|before|until|through|between|no later than|prior to)\s+(?:[a-z]+,?\s+){0,3}?(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}|\b11:59\s?pm\b/i
// How the market is settled. These carry most of the signal in the dispute history.
const GAME_RE = /\b(overtime|extra time|innings?|forfeit|walkover|final score|the (game|match|fight|race|bout))\b/i
const FEED_RE =
  /\b(binance|coinbase|chainlink|pyth|coingecko|coinmarketcap|kraken|bybit|okx|candle|closing price|close price|opening price|settlement price)\b/i
const COUNT_RE =
  /\b(will|would|does|do|shall) not (qualify|count|be considered)\b|\b(will|would) (also )?(qualify|count)\b|\bqualif(y|ies|ying)\b|\bregardless of\b|\bdefined as\b/gi
const SPEECH_RE = /\b(says?|mentions?|utters?)\b/gi
const CONFIRM_RE = /\bconfirm(s|ed|ation)?\b|\bpublicly\b/gi
const LONG_RULES = 1500
// Score cut-offs, chosen on the earlier half of the dispute history only.
const SOME_AT = 2
const HIGH_AT = 4
// News reports named as a backup to an official source, not as the only source.
const BACKUP_RE = /\b(however|primary (resolution )?sources?|may also be used|will also be used|also be used|unavailable|not (been )?published)\b/i

function sentenceAt(text: string, index: number, full = false): string {
  // A period only ends a sentence when whitespace or a closing quote follows,
  // so URLs and decimals are not cut in half.
  const isBreak = (i: number) =>
    text[i] === '\n' || (/[.!?]/.test(text[i]) && (i + 1 >= text.length || /[\s"”']/.test(text[i + 1])))
  let start = index
  while (start > 0 && !isBreak(start - 1)) start--
  let end = index
  while (end < text.length && !isBreak(end)) end++
  if (end + 1 < text.length && /["”']/.test(text[end + 1])) end++
  const s = text
    .slice(start, Math.min(end + 1, text.length))
    .replace(/^["”'\s]+(?=[A-Z])/, '')
    .trim()
  return !full && s.length > 240 ? s.slice(0, 237).trimEnd() + '...' : s
}

export function analyzeRules(primary: string, secondary = ''): RulesReport {
  const text = [primary, secondary].map((s) => (s ?? '').trim()).filter(Boolean).join('\n\n')
  if (!text) {
    return {
      clarity: 'none',
      score: 0,
      findings: [
        {
          id: 'missing',
          level: 'risk',
          title: 'No rules were published for this market',
          detail: 'Without written rules there is nothing to hold a resolution to.',
        },
      ],
      highlights: [],
      sourceUrls: [],
      defaultOutcome: null,
      text,
    }
  }

  const findings: Finding[] = []
  const highlights: Highlight[] = []
  let score = 0

  for (const p of PATTERNS) {
    const matches = [...text.matchAll(p.re)]
    if (!matches.length) continue
    for (const m of matches) {
      highlights.push({ start: m.index, end: m.index + m[0].length, level: p.level })
    }
    let quote = sentenceAt(text, matches[0].index)

    // Reporting is only a backup when every mention sits next to an official source.
    const sole = p.id === 'consensus' ? matches.find((m) => !BACKUP_RE.test(sentenceAt(text, m.index, true))) : undefined
    if (sole) quote = sentenceAt(text, sole.index)
    if (p.id === 'consensus' && !sole) {
      // An official source comes first and reporting only fills in. The history shows no
      // extra disputes for this on its own, so it is noted without adding to the score.
      for (const h of highlights.slice(-matches.length)) h.level = 'info'
      findings.push({
        id: p.id,
        level: 'info',
        title: 'News reports are the backup source',
        detail:
          'An official source comes first, but if it is silent or unclear the outcome falls back on someone judging which reports are credible.',
        quote,
      })
      continue
    }
    // The backup wording is already covered by the finding above when it is the same sentence.
    if (p.id === 'fallback' && findings.some((f) => f.id === 'consensus' && f.quote === quote)) continue

    score += p.weight
    findings.push({ id: p.id, level: p.level, title: p.title, detail: p.detail, quote })
  }

  // "The resolution source is a consensus of credible reporting" names no real source.
  const consensusRe = PATTERNS[0].re
  const sourceMatches = [...text.matchAll(SOURCE_RE)].filter((m) => {
    consensusRe.lastIndex = 0
    return !consensusRe.test(m[0])
  })
  const consensusOnly = findings.some((f) => f.id === 'consensus')
  const sourceUrls = [...new Set([...text.matchAll(URL_RE)].map((m) => m[0].replace(/[.,;]+$/, '')))]
  if (sourceMatches.length || sourceUrls.length) {
    for (const m of sourceMatches) highlights.push({ start: m.index, end: m.index + m[0].trimEnd().length, level: 'good' })
    findings.push({
      id: 'source',
      level: 'good',
      title: 'A resolution source is named',
      detail: sourceUrls.length
        ? 'You can check the same source the market will use.'
        : 'The rules say what will be used to settle the outcome.',
      quote: sourceMatches.length ? sentenceAt(text, sourceMatches[0].index) : undefined,
    })
  } else if (!consensusOnly) {
    findings.push({
      id: 'no-source',
      level: 'info',
      title: 'No resolution source is named',
      detail: 'The rules do not say whose data or announcement settles the outcome.',
    })
  }

  const hasDate = DATE_RE.test(text)
  const hasTz = TZ_RE.test(text)
  if (hasDate && !hasTz) {
    findings.push({
      id: 'no-tz',
      level: 'info',
      title: 'Deadline has no time zone',
      detail: 'A date without a time zone can be read as up to a day apart, which matters for events near the cutoff.',
    })
  } else if (hasDate && hasTz) {
    findings.push({
      id: 'tz',
      level: 'good',
      title: 'Deadline includes a time zone',
      detail: 'The cutoff is pinned to a specific clock.',
    })
  }

  if (text.length < 260) {
    findings.push({
      id: 'thin',
      level: 'info',
      title: 'The rules are very short',
      detail: 'Short rules rarely cover delays, ties or missing data, so unusual outcomes are left open.',
    })
  }

  const def = text.match(DEFAULT_RE)
  const defaultOutcome = def ? ((def[1] ?? def[2]).toLowerCase() === 'yes' ? 'Yes' : 'No') : null
  if (def && def.index !== undefined) {
    highlights.push({ start: def.index, end: def.index + def[0].length, level: 'info' })
    findings.push({
      id: 'default',
      level: 'info',
      title: `Defaults to ${defaultOutcome} if the conditions are not met`,
      detail: `Anything unclear or unproven by the deadline lands on ${defaultOutcome}.`,
      quote: sentenceAt(text, def.index),
    })
  }

  // How it is settled.
  const first = (re: RegExp) => {
    re.lastIndex = 0
    const all = [...text.matchAll(re)]
    for (const m of all) highlights.push({ start: m.index, end: m.index + m[0].length, level: 'warn' })
    return all[0]
  }
  if (GAME_RE.test(text) || findings.some((f) => f.id === 'split')) {
    score -= 4
    findings.push({
      id: 'settled-result',
      level: 'good',
      title: 'Settled by a result on the field',
      detail: 'A final score or official result decides this. Markets like this are very rarely disputed.',
    })
  }
  if (FEED_RE.test(text)) {
    score -= 2
    findings.push({
      id: 'settled-feed',
      level: 'good',
      title: 'Settled by a price feed',
      detail: 'A named price source decides this, so there is little to argue about.',
    })
  }
  const count = first(COUNT_RE)
  if (count) {
    score += 3
    findings.push({
      id: 'count-list',
      level: 'risk',
      title: 'The rules list what does and does not count',
      detail:
        'When rules have to define what qualifies, real events often land between the lines. This is the strongest sign of a disputed outcome in past markets.',
      quote: sentenceAt(text, count.index),
    })
  }
  const speech = first(SPEECH_RE)
  if (speech) {
    score += 2
    findings.push({
      id: 'speech',
      level: 'risk',
      title: 'Depends on what someone says',
      detail: 'Markets on exact words or statements are argued over more than any other kind.',
      quote: sentenceAt(text, speech.index),
    })
  }
  if (def || hasDate) {
    score += 2
    findings.push({
      id: 'deadline',
      level: 'warn',
      title: 'Depends on a cut-off date',
      detail: 'Whether something happened, and happened in time, is a common argument. Scores and price feeds do not have this problem.',
    })
  }
  const confirm = first(CONFIRM_RE)
  if (confirm) {
    score += 1
    findings.push({
      id: 'confirm',
      level: 'warn',
      title: 'Needs to be confirmed or made public',
      detail: 'Someone has to judge whether a confirmation or announcement is good enough.',
      quote: sentenceAt(text, confirm.index),
    })
  }
  if (text.length >= LONG_RULES) {
    score += 1
    findings.push({
      id: 'long',
      level: 'warn',
      title: 'The rules are long',
      detail: 'Long rules usually mean the outcome needed many conditions and clarifications.',
    })
  }

  const order: Record<FindingLevel, number> = { risk: 0, warn: 1, info: 2, good: 3 }
  findings.sort((a, b) => order[a.level] - order[b.level])

  return {
    clarity: score >= HIGH_AT ? 'high' : score >= SOME_AT ? 'some' : 'clear',
    score,
    findings,
    highlights: mergeHighlights(highlights),
    sourceUrls,
    defaultOutcome,
    text,
  }
}

function mergeHighlights(list: Highlight[]): Highlight[] {
  const order: Record<FindingLevel, number> = { risk: 0, warn: 1, info: 2, good: 3 }
  const sorted = [...list].sort((a, b) => a.start - b.start || order[a.level] - order[b.level])
  const out: Highlight[] = []
  for (const h of sorted) {
    const last = out[out.length - 1]
    if (last && h.start < last.end) {
      // Overlap: keep the more serious level and extend.
      if (order[h.level] < order[last.level]) last.level = h.level
      last.end = Math.max(last.end, h.end)
    } else out.push({ ...h })
  }
  return out
}
