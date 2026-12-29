/**
 * Parses the demo agent's JSON-lines log (demo-agent/src/log.js) into feed rows.
 *
 * Only DENIALS become rows. A denied payment reverts, so the chain has no
 * record of it and this log is the only place it exists. 'paid' attempts are
 * already shown from on-chain events (importing them would list each twice),
 * and 'error' attempts (unfunded account, setup mistakes) aren't payment
 * decisions — both are counted, not shown.
 *
 * @param {string} text
 * @returns {{rows: object[], paid: number, errors: number, skipped: number}}
 */
export function parseAgentLog(text) {
  const rows = []
  let paid = 0
  let errors = 0
  let skipped = 0

  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue
    let r
    try {
      r = JSON.parse(line)
    } catch {
      skipped++
      continue
    }
    if (!r || typeof r.outcome !== 'string' || !r.ts) {
      skipped++
      continue
    }
    if (r.outcome === 'paid') paid++
    else if (r.outcome === 'error') errors++
    else if (r.outcome === 'denied') {
      let endpoint = r.url ?? ''
      try {
        endpoint = new URL(r.url).pathname
      } catch {
        /* keep the raw value */
      }
      rows.push({
        id: `agent-${r.ts}-${r.scenario}-${r.attempt}`,
        decision: 'deny',
        source: 'agent',
        endpoint,
        destination: '',
        amount: '',
        asset: '',
        reason: r.reason,
        label: r.label,
        code: r.code ?? null,
        limitRemaining: '',
        timestamp: new Date(r.ts),
      })
    } else skipped++
  }
  return { rows, paid, errors, skipped }
}
