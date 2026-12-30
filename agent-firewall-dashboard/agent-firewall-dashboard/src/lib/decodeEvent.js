import { scValToNative } from '@stellar/stellar-sdk'

// The firewall policy emits NO contract events (x402 facilitators reject any
// simulated event that is not a SEP-41 transfer), so allowed payments are read
// from the TOKEN contract's own `transfer` events instead.
//
// On-chain shape (SEP-41 / Stellar Asset Contract), see docs/EVENT_SCHEMA.md:
//
//   topics: [ "transfer", from (Address), to (Address), "USDC:G..." (string, SAC only) ]
//   data:   i128 amount        (or Map { amount: i128, to_muxed_id } for muxed recipients)
//
// A transfer FROM the monitored smart account is shown as an allowed payment.
// Denied payments revert and leave no event; they come from dry-runs and the
// imported agent log.

/**
 * @typedef {Object} PolicyDecision
 * @property {string} id            unique React key (ledger-txHash-eventId)
 * @property {number} ledger
 * @property {string} txHash
 * @property {string} smartAccount  the payer (transfer `from`)
 * @property {number|null} ruleId   unknown for transfer events (they don't carry it)
 * @property {'allow' | 'deny'} decision   'deny' only for client-side probes
 * @property {string} destination
 * @property {string} amount        stringified: i128 can exceed Number precision
 * @property {string} asset         "USDC:G..." for Stellar Asset Contracts, else ''
 * @property {string} reason        'settled' for on-chain transfers
 * @property {string} limitRemaining  '' (not carried by transfer events)
 * @property {number|null} callsInWindow
 * @property {Date} timestamp
 */

/**
 * @param {object} rawEvent  an event from rpc getEvents
 * @param {{ smartAccount?: string }} [opts]  when set, ignore transfers from other senders
 * @returns {PolicyDecision | null} null for unrelated/malformed events
 */
export function decodeTransferEvent(rawEvent, { smartAccount } = {}) {
  try {
    const [label, from, to, asset] = rawEvent.topic.map((t) => scValToNative(t))
    if (label !== 'transfer') return null
    if (smartAccount && String(from) !== smartAccount) return null

    const value = scValToNative(rawEvent.value)
    const amount = value !== null && typeof value === 'object' ? value.amount : value
    if (amount === undefined || amount === null) return null

    return {
      id: `${rawEvent.ledger}-${rawEvent.txHash}-${rawEvent.id ?? ''}`,
      ledger: rawEvent.ledger,
      txHash: rawEvent.txHash,
      smartAccount: String(from),
      ruleId: null,
      decision: 'allow',
      destination: String(to ?? ''),
      amount: String(amount),
      asset: typeof asset === 'string' ? asset : '',
      reason: 'settled',
      limitRemaining: '',
      callsInWindow: null,
      timestamp: rawEvent.ledgerClosedAt ? new Date(rawEvent.ledgerClosedAt) : new Date(),
    }
  } catch (err) {
    console.warn('Skipped undecodable event', err)
    return null
  }
}
