import { describeSimulationFailure } from './policyErrors.js'

/**
 * Turns whatever the x402 client threw into a loggable outcome.
 * Shapes (from @x402/stellar 2.34): SimulationFailedError carries the raw RPC
 * error in `.cause`; TrustlineMissingError / InsufficientBalanceError extend it.
 *
 * @returns {{outcome: 'denied'|'error', code: number|null, reason: string, label: string}}
 */
export function classifyPaymentError(err) {
  switch (err?.name) {
    case 'InsufficientBalanceError':
      return {
        outcome: 'error',
        code: null,
        reason: 'insufficient_balance',
        label: `${err.account} has too little of the token — fund the smart account`,
      }
    case 'TrustlineMissingError':
      return {
        outcome: 'error',
        code: null,
        reason: 'trustline_missing',
        label: `${err.account} has no trustline/balance entry for the asset`,
      }
    case 'PaymentNotAcceptedError':
      return { outcome: 'error', code: null, reason: 'payment_not_accepted', label: err.message }
    case 'SimulationFailedError': {
      // The policy refuses inside the account's __check_auth during the
      // client's own re-simulation, so a denial arrives as this error.
      const f = describeSimulationFailure(err.cause)
      return {
        outcome: f.kind === 'deny' ? 'denied' : 'error',
        code: f.code,
        reason: f.reason,
        label: f.label,
      }
    }
    default: {
      const msg = String(err?.message ?? err)
      if (/Stellar simulation failed/.test(msg)) {
        const f = describeSimulationFailure(msg)
        return {
          outcome: f.kind === 'deny' ? 'denied' : 'error',
          code: f.code,
          reason: f.reason,
          label: f.label,
        }
      }
      return {
        outcome: 'error',
        code: null,
        reason: /RESTORE/.test(msg) ? 'restore_needed' : 'unexpected',
        label: msg.split('\n')[0].slice(0, 200),
      }
    }
  }
}
