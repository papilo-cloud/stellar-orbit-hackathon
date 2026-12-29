import { StrKey } from '@stellar/stellar-sdk'
import { addressVecScVal, i128ScVal, structMap, u32ScVal } from './policyArgs'

// The install payload for `add_context_rule(.., policies: Map<Address, Val>)`:
// the policy's `FirewallParams` struct. Encoding is pinned to the bytes the
// Rust contract produces (golden.firewallParams), validation to the
// contract's own `validate()` (firewall-policy/src/lib.rs).

/** Same cap the contract enforces (storage::MAX_HISTORY_ENTRIES). */
export const MAX_CALLS_CAP = 815
export const LEDGERS_PER_HOUR = 720
export const LEDGERS_PER_DAY = 17_280

const U32_MAX = 4_294_967_295n
const I128_MAX = 2n ** 127n - 1n

/**
 * @typedef {Object} FirewallParams
 * @property {string[]} allowList
 * @property {string|number|bigint} spendingLimit   token base units
 * @property {number|string} spendWindowLedgers
 * @property {number|string} maxCallsPerWindow
 * @property {number|string} rateWindowLedgers
 */

/** @param {FirewallParams} p */
export function firewallParamsScVal(p) {
  return structMap({
    allow_list: addressVecScVal(p.allowList),
    max_calls_per_window: u32ScVal(p.maxCallsPerWindow),
    rate_window_ledgers: u32ScVal(p.rateWindowLedgers),
    spend_window_ledgers: u32ScVal(p.spendWindowLedgers),
    spending_limit: i128ScVal(p.spendingLimit),
  })
}

const isUint = (v) => /^\d+$/.test(String(v ?? '').trim())

/**
 * Pre-flight checks mirroring the contract's InvalidParams (#4108), plus
 * address checks. Returns human-readable problems; empty means OK to submit.
 * @param {FirewallParams} p
 * @returns {string[]}
 */
export function validateFirewallParams(p) {
  const errors = []

  if (!isUint(p.spendingLimit) || BigInt(p.spendingLimit) <= 0n || BigInt(p.spendingLimit) > I128_MAX) {
    errors.push('Spending limit must be a whole number greater than 0.')
  }
  for (const [label, v] of [
    ['Spend window', p.spendWindowLedgers],
    ['Rate window', p.rateWindowLedgers],
  ]) {
    if (!isUint(v) || BigInt(v) < 1n || BigInt(v) > U32_MAX) {
      errors.push(`${label} must be at least 1 ledger.`)
    }
  }
  if (!isUint(p.maxCallsPerWindow) || BigInt(p.maxCallsPerWindow) < 1n || BigInt(p.maxCallsPerWindow) > BigInt(MAX_CALLS_CAP)) {
    errors.push(`Max payments must be between 1 and ${MAX_CALLS_CAP}.`)
  }

  const seen = new Set()
  for (const a of p.allowList) {
    if (!(StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a))) {
      errors.push(`Not a valid address: ${String(a).slice(0, 12)}…`)
    } else if (seen.has(a)) {
      errors.push(`Duplicate address: ${a.slice(0, 6)}…${a.slice(-4)}`)
    }
    seen.add(a)
  }
  return errors
}

/** The agent's public key as the raw 32 bytes an External Ed25519 signer stores. */
export function agentKeyBytes(address) {
  if (!StrKey.isValidEd25519PublicKey(address)) {
    throw new Error('The agent key must be a Stellar public key (G…) — run `npm run whoami` in demo-agent.')
  }
  return StrKey.decodeEd25519PublicKey(address)
}
