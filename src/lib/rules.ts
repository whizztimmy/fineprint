// Reads a market's resolution rules and flags the wording that tends to end in
// disputes. This is pattern matching, not legal analysis: it points at phrases
// worth reading twice. It cannot tell you how a market will resolve.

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
    weight: 3,
    title: 'Decided by a judgment call on news reports',
    detail:
      'No single official figure settles this. Someone has to decide which reports count, and that is where most public disputes have started.',
  },
  {
    id: 'discretion',
    re: /sole discretion|reserves? the right|at (its|their|the) (own )?discretion|will be (determined|decided) by (polymarket|kalshi|jupiter|the (team|platform|exchange))|additional clarification|may (issue|provide) (a )?clarification/gi,
    level: 'risk',
    weight: 3,
    title: 'The platform can decide or clarify later',
    detail:
      'The rules leave room for the operator to interpret the outcome or add clarifications after you have bought.',
  },
  {
    id: 'fallback',
    re: /another credible (source|resolution source)|other credible sources?|alternative (source|resolution source)|may (also )?be used|a different source/gi,
    level: 'warn',
    weight: 2,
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
      // An official source comes first and reporting only fills in: a real but smaller risk.
      for (const h of highlights.slice(-matches.length)) h.level = 'warn'
      score += 2
      findings.push({
        id: p.id,
        level: 'warn',
        title: 'News reports are the backup source',
        detail:
          'An official source comes first, but if it is silent or unclear the outcome falls back on someone judging which reports are credible.',
        quote,
      })
      continue
    }
    // The backup wording is already covered by the finding above when it is the same sentence.
    if (p.id === 'fallback' && findings.some((f) => f.id === 'consensus' && f.quote === quote)) continue

    // Repeated soft wording adds up, but only a little.
    score += p.weight * (p.id === 'subjective' ? Math.min(matches.length, 2) : 1)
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
    score += 2
    findings.push({
      id: 'no-source',
      level: 'warn',
      title: 'No resolution source is named',
      detail: 'The rules do not say whose data or announcement settles the outcome.',
    })
  }

  const hasDate = DATE_RE.test(text)
  const hasTz = TZ_RE.test(text)
  if (hasDate && !hasTz) {
    score += 1
    findings.push({
      id: 'no-tz',
      level: 'warn',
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
    score += 2
    findings.push({
      id: 'thin',
      level: 'warn',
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

  const order: Record<FindingLevel, number> = { risk: 0, warn: 1, info: 2, good: 3 }
  findings.sort((a, b) => order[a.level] - order[b.level])

  return {
    clarity: score >= 5 ? 'high' : score >= 2 ? 'some' : 'clear',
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
