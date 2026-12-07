import { annualizedLabel, durationLabel, pct, signedPct, usd } from './format'
import type { Check, Lockup, Quote } from './quote'
import type { RulesReport } from './rules'

export const MIN_ORDER_USD = 5

export function buildChecks(q: Quote, lock: Lockup, rules: RulesReport, benchmarkRate: number): Check[] {
  const checks: Check[] = []

  // 1. Can the book take the order?
  const slipPct = q.spent > 0 ? q.slippageCost / q.spent : 0
  if (!q.filled) {
    checks.push({
      id: 'depth',
      label: 'Liquidity',
      status: 'fail',
      summary: `Only ${usd(q.spent)} of your ${usd(q.budget)} can be filled right now.`,
    })
  } else if (slipPct > 0.03) {
    checks.push({
      id: 'depth',
      label: 'Liquidity',
      status: 'fail',
      summary: `Your order moves the price ${pct(slipPct)} against you.`,
    })
  } else if (slipPct > 0.01) {
    checks.push({
      id: 'depth',
      label: 'Liquidity',
      status: 'warn',
      summary: `Your order moves the price ${pct(slipPct)} against you.`,
    })
  } else {
    checks.push({
      id: 'depth',
      label: 'Liquidity',
      status: 'pass',
      summary: q.levelsUsed === 1 ? 'Fills at the best price.' : `Fills across ${q.levelsUsed} price levels with little slippage.`,
    })
  }

  // 2. What it costs to get in.
  checks.push({
    id: 'entry',
    label: 'Cost to enter',
    status: q.frictionPct > 0.05 ? 'fail' : q.frictionPct > 0.02 ? 'warn' : 'pass',
    summary: `${pct(q.frictionPct)} of your money goes to fees, spread and slippage.`,
  })

  // 3. What it costs to change your mind.
  checks.push({
    id: 'exit',
    label: 'Cost to exit',
    status: !q.exitFilled || q.exitLossPct > 0.1 ? 'fail' : q.exitLossPct > 0.04 ? 'warn' : 'pass',
    summary: q.exitFilled
      ? `Selling straight away would return ${usd(q.exitValue)}, a ${pct(q.exitLossPct)} loss.`
      : 'There are not enough buyers to sell this position back today.',
  })

  // 4. How right you need to be.
  const edge = q.breakeven - q.mid
  checks.push({
    id: 'edge',
    label: 'Break-even',
    status: edge > 0.05 ? 'fail' : edge > 0.02 ? 'warn' : 'pass',
    summary: `You need this to happen more than ${pct(q.breakeven)} of the time. The market says ${pct(q.mid)}.`,
  })

  // 5. Is the reward worth the wait?
  if (lock.days === null) {
    checks.push({
      id: 'lockup',
      label: 'Lock-up',
      status: 'warn',
      summary: 'No close date is listed, so you cannot tell how long your money is tied up.',
    })
  } else if (lock.annualized === null) {
    checks.push({
      id: 'lockup',
      label: 'Lock-up',
      status: 'pass',
      summary: `Closes in ${durationLabel(lock.days)}.`,
    })
  } else {
    const a = lock.annualized
    checks.push({
      id: 'lockup',
      label: 'Lock-up',
      status: a < benchmarkRate ? 'fail' : a < benchmarkRate * 2 ? 'warn' : 'pass',
      summary:
        a < benchmarkRate
          ? `Even a win pays ${annualizedLabel(a)} a year, less than a ${pct(benchmarkRate, 0)} savings rate.`
          : a >= 10
            ? `A win pays ${signedPct(q.roi, q.roi >= 1 ? 0 : 1)} in ${durationLabel(lock.days)}.`
            : `A win pays ${annualizedLabel(a)} a year over ${durationLabel(lock.days)}.`,
    })
  }

  // 6. How clear are the rules?
  const riskCount = rules.findings.filter((f) => f.level === 'risk' || f.level === 'warn').length
  checks.push({
    id: 'rules',
    label: 'Rules',
    status: rules.clarity === 'clear' ? 'pass' : rules.clarity === 'some' ? 'warn' : 'fail',
    summary:
      rules.clarity === 'clear'
        ? 'No ambiguous wording found.'
        : rules.clarity === 'none'
          ? 'No rules were published.'
          : `${riskCount} ${riskCount === 1 ? 'phrase' : 'phrases'} could be read more than one way.`,
  })

  return checks
}
