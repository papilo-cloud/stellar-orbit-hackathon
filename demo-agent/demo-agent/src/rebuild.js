import { Operation, TransactionBuilder } from '@stellar/stellar-sdk'

/**
 * Puts signed Soroban auth entries onto the PRE-SIMULATION transaction.
 *
 * Flow for a custom (smart) account — the same one the x402 client follows:
 *   1. simulate            -> recording mode; returns the UNSIGNED entry
 *   2. sign it, attach it  -> this function
 *   3. simulate AGAIN      -> now enforcing: runs __check_auth and the policy,
 *                             so a denial surfaces here, and the footprint and
 *                             resource fee finally include the verifier, the
 *                             policy's storage, etc. (the first simulation
 *                             never executes __check_auth, so it can't)
 *   4. rpc.assembleTransaction(signedTx, secondSim) -> keeps OUR signed
 *                             entries (when an operation already has auth,
 *                             assembleTransaction disregards the simulation's)
 *                             and applies the second simulation's Soroban data.
 *
 * `tx` must be the transaction BEFORE any simulation data was applied. Do not
 * pass an already-assembled transaction: TransactionBuilder.cloneFrom drops the
 * Soroban data, and a Soroban operation without it is rejected as
 * `tx_malformed`. (Assigning `op.auth = [...]` on a built transaction doesn't
 * work either: serialization reads a cached envelope, not that array.)
 *
 * @param {import('@stellar/stellar-sdk').Transaction} tx pre-simulation transaction
 * @param {import('@stellar/stellar-sdk').xdr.SorobanAuthorizationEntry[]} signedEntries
 * @param {string} networkPassphrase
 */
export function withSignedAuth(tx, signedEntries, networkPassphrase) {
  const builder = TransactionBuilder.cloneFrom(tx, { networkPassphrase })
  builder.clearOperations()
  builder.addOperation(Operation.invokeHostFunction({ func: tx.operations[0].func, auth: signedEntries }))
  return builder.build()
}
