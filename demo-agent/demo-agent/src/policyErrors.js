// Contract error codes from firewall-policy/src/error.rs. A denied payment
// reverts, so these codes (surfaced by simulation) are the only record of why.

export const FIREWALL_ERRORS = {
  4100: { reason: 'not_installed', kind: 'error', label: 'Policy is not installed for this account/rule' },
  4101: { reason: 'not_allowed', kind: 'deny', label: 'Destination is not on the allow-list' },
  4102: { reason: 'over_limit', kind: 'deny', label: 'Would exceed the spending limit for the window' },
  4103: { reason: 'rate_spike', kind: 'deny', label: 'Too many payments in the rate window' },
  4104: { reason: 'no_signer', kind: 'deny', label: 'No authenticated signer' },
  4105: { reason: 'unsupported_context', kind: 'deny', label: 'Not a SEP-41 transfer call' },
  4106: { reason: 'invalid_amount', kind: 'deny', label: 'Invalid amount' },
  4107: { reason: 'already_installed', kind: 'error', label: 'Policy already installed' },
  4108: { reason: 'invalid_params', kind: 'error', label: 'Invalid parameters (limits and windows must be positive; rate cap ≤ 815)' },
  4109: { reason: 'only_call_contract', kind: 'error', label: 'Policy only attaches to CallContract rules' },
  4110: { reason: 'history_full', kind: 'deny', label: 'History is full — payment refused rather than evicting' },
}

// First match wins: when a refusal is wrapped in a generic auth error, the
// inner policy code (in the event log) is the useful one.
const CONTRACT_ERROR = /Error\(Contract,\s*#(\d+)\)/

/**
 * Turns a simulateTransaction `error` string into a structured failure.
 * kind: 'deny'  — the policy rejected the payment
 *       'error' — misconfiguration / not a payment decision
 * @param {string} raw
 */
export function describeSimulationFailure(raw) {
  const text = String(raw ?? '')
  const match = CONTRACT_ERROR.exec(text)
  if (match) {
    const code = Number(match[1])
    const known = FIREWALL_ERRORS[code]
    if (known) return { code, ...known }
    // A contract error, but not ours (e.g. an OZ policy attached to the same rule).
    return {
      code,
      reason: 'other_contract_error',
      kind: 'error',
      label: `Contract error #${code} (not from the firewall policy)`,
    }
  }
  // In the real payment flow a refusal inside the account's __check_auth reaches
  // the caller only as a generic auth error; the policy's own code lives in the
  // diagnostic events (see the integration test in firewall-policy). If the
  // error text carries no inner code we can still say it was refused.
  if (/Error\((?:Context|Auth),\s*InvalidAction\)/.test(text)) {
    return {
      code: null,
      reason: 'auth_rejected',
      kind: 'deny',
      label: 'Authorization was rejected (the specific policy reason was not in the error text)',
    }
  }
  return {
    code: null,
    reason: 'unknown',
    kind: 'error',
    label: text.split('\n')[0].slice(0, 200) || 'Simulation failed',
  }
}
