import { classifyPaymentError } from './classify.js'

export const SCENARIOS = {
  pay: {
    endpoint: '/api/data',
    defaultCount: 1,
    describe: 'Buy from the allow-listed seller (expected: paid)',
  },
  burst: {
    endpoint: '/api/data',
    defaultCount: 4,
    describe: 'Back-to-back purchases. With max payments = N, attempt N+1 is refused (rate spike), though every payment is tiny.',
  },
  rogue: {
    endpoint: '/api/rogue',
    defaultCount: 1,
    describe: 'Pay a seller that is NOT on the allow-list (expected: denied, not_allowed)',
  },
  overspend: {
    endpoint: '/api/premium',
    defaultCount: 1,
    describe: 'A purchase above the spending limit but within the balance (expected: denied, over_limit)',
  },
}

/**
 * Runs one scenario. `pay` and `log` are injected so this is testable without
 * a network; the CLI wires in the real x402 payer.
 */
export async function runScenario(name, { pay, log, sellerUrl, count, onResult = () => {} }) {
  const sc = SCENARIOS[name]
  if (!sc) {
    throw new Error(`Unknown scenario "${name}". Choose one of: ${Object.keys(SCENARIOS).join(', ')}`)
  }
  const n = count ?? sc.defaultCount
  if (!Number.isInteger(n) || n < 1) throw new Error('count must be a positive integer')

  const url = sellerUrl + sc.endpoint
  const results = []
  for (let attempt = 1; attempt <= n; attempt++) {
    let outcome
    try {
      const r = await pay(url)
      outcome = { outcome: 'paid', code: null, reason: 'ok', label: 'Paid', txHash: r.txHash, status: r.status }
    } catch (err) {
      outcome = classifyPaymentError(err)
    }
    const record = { scenario: name, attempt, url, ...outcome }
    log.record(record)
    results.push(record)
    onResult(record)
  }

  const count_ = (o) => results.filter((r) => r.outcome === o).length
  return { scenario: name, results, paid: count_('paid'), denied: count_('denied'), errored: count_('error') }
}
