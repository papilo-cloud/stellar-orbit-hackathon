// Normalizes the native value of `get_data` (scValToNative output) into plain
// strings/numbers the UI can render without bigint surprises.

/**
 * @param {any} native scValToNative(get_data return value)
 */
export function normalizePolicyData(native) {
  const p = native.params
  return {
    allowList: p.allow_list.map(String),
    spendingLimit: String(p.spending_limit),
    spendWindowLedgers: Number(p.spend_window_ledgers),
    maxCallsPerWindow: Number(p.max_calls_per_window),
    rateWindowLedgers: Number(p.rate_window_ledgers),
    spendHistory: native.spend_history.map((s) => ({
      ledger: Number(s.ledger),
      amount: String(s.amount),
    })),
    callHistory: native.call_history.map(Number),
  }
}

/**
 * Budget/rate position at `nowLedger`, using the SAME window rule as the
 * contract: an entry recorded at ledger L is live while now - L < window.
 */
export function windowStatus(data, nowLedger) {
  const live = (ledger, window) => Math.max(nowLedger - ledger, 0) < window
  let spent = 0n
  for (const s of data.spendHistory) {
    if (live(s.ledger, data.spendWindowLedgers)) spent += BigInt(s.amount)
  }
  const limit = BigInt(data.spendingLimit)
  const callsInWindow = data.callHistory.filter((l) => live(l, data.rateWindowLedgers)).length
  return {
    spent: spent.toString(),
    remaining: (limit > spent ? limit - spent : 0n).toString(),
    callsInWindow,
    callsRemaining: Math.max(data.maxCallsPerWindow - callsInWindow, 0),
  }
}
