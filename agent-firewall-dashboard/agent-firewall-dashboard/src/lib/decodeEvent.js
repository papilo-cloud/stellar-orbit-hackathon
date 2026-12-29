import { scValToNative } from '@stellar/stellar-sdk'

// On-chain shape, as emitted by the policy contract's #[contractevent]
// (see docs/EVENT_SCHEMA.md — keep the two in sync):
//
//   topics: [ "firewall_decision", smart_account (Address), context_rule_id (u32) ]
//   data:   Map { destination, amount, asset, reason, limit_remaining, calls_in_window }
//
// IMPORTANT: this event is emitted on ALLOWED payments only. A denied payment
// panics inside the policy, which reverts the transaction and discards its
// events, so denials never appear in getEvents(). See EVENT_SCHEMA.md.

/**
 * @typedef {Object} PolicyDecision
 * @property {string} id            unique React key (ledger-txHash-index)
 * @property {number} ledger
 * @property {string} txHash
 * @property {string} smartAccount
 * @property {number} ruleId        the context rule == the agent's rule
 * @property {'allow' | 'deny'} decision   'deny' only for client-side probes
 * @property {string} destination
 * @property {string} amount        stringified: i128 can exceed Number precision
 * @property {string} asset
 * @property {string} reason
 * @property {string} limitRemaining
 * @property {number} callsInWindow
 * @property {Date} timestamp
 */

/** @returns {PolicyDecision | null} null for unrelated/malformed events */
export function decodePolicyEvent(rawEvent) {
  try {
    const [label, smartAccount, ruleId] = rawEvent.topic.map(scValToNative)
    if (label !== 'firewall_decision') return null

    const data = scValToNative(rawEvent.value)

    return {
      id: `${rawEvent.ledger}-${rawEvent.txHash}-${rawEvent.id ?? ''}`,
      ledger: rawEvent.ledger,
      txHash: rawEvent.txHash,
      smartAccount: String(smartAccount),
      ruleId: Number(ruleId),
      decision: 'allow',
      destination: String(data.destination ?? ''),
      amount: String(data.amount ?? '0'),
      asset: String(data.asset ?? ''),
      reason: String(data.reason ?? 'ok'),
      limitRemaining: String(data.limit_remaining ?? '0'),
      callsInWindow: Number(data.calls_in_window ?? 0),
      timestamp: rawEvent.ledgerClosedAt
        ? new Date(rawEvent.ledgerClosedAt)
        : new Date(),
    }
  } catch (err) {
    console.warn('Skipped undecodable event', err)
    return null
  }
}
