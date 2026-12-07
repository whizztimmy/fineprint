// How the rules rating held up on markets the reader was never tuned on.
// Copied from research/rules-backtest-result.json ("fresh"). Re-run
// research/rules-backtest.mjs and update these if the reader's scoring changes.
export const RULES_EVIDENCE = {
  markets: 4301,
  high: { rated: 246, disputed: 27 },
  clear: { rated: 3712, disputed: 13 },
  url: 'https://github.com/whizztimmy/fineprint#how-the-rules-rating-was-tested',
}

export const disputeRate = (g: { rated: number; disputed: number }) => ((100 * g.disputed) / g.rated).toFixed(1) + '%'
