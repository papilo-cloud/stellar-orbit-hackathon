import {
  Account,
  Contract,
  Keypair,
  TransactionBuilder,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk'
import {
  PROBE_SIGNER,
  addressScVal,
  contextRuleScVal,
  signersScVal,
  transferContextScVal,
  u32ScVal,
} from './policyArgs'
import { describeSimulationFailure } from './policyErrors'
import { normalizePolicyData } from './policyData'

/**
 * Read-only access to the policy contract, via simulateTransaction.
 * Nothing here ever submits a transaction or needs a funded account.
 * `server` is injected so tests can substitute a fake RPC.
 *
 * @param {object} o
 * @param {{ simulateTransaction: Function }} o.server
 * @param {string} o.networkPassphrase
 * @param {string} o.policyContractId
 * @param {string} o.accountId   the smart account the policy guards
 * @param {string} o.tokenId     the token the agent's rule is scoped to
 * @param {number} o.ruleId      the agent's context rule id
 */
export function createPolicyClient({
  server,
  networkPassphrase,
  policyContractId,
  accountId,
  tokenId,
  ruleId,
}) {
  const policy = new Contract(policyContractId)

  function buildTx(method, args) {
    // Simulation doesn't require the source account to exist on-chain.
    const source = new Account(Keypair.random().publicKey(), '0')
    return new TransactionBuilder(source, { fee: '100', networkPassphrase })
      .addOperation(policy.call(method, ...args))
      .setTimeout(30)
      .build()
  }

  /** @returns {Promise<{ok:true, sim:any} | {ok:false, failure:any, sim:any}>} */
  async function simulate(method, args) {
    const sim = await server.simulateTransaction(buildTx(method, args))
    if (rpc.Api.isSimulationError(sim)) {
      return { ok: false, failure: describeSimulationFailure(sim.error), sim }
    }
    if (sim.restorePreamble?.transactionData) {
      return {
        ok: false,
        sim,
        failure: {
          code: null,
          reason: 'restore_needed',
          kind: 'error',
          label: 'Policy state has been archived and must be restored first',
        },
      }
    }
    return { ok: true, sim }
  }

  return {
    /**
     * Dry-run the policy's `enforce` for a payment the agent might attempt.
     * Reads live on-chain state but commits nothing, so it never consumes
     * budget or rate allowance: a rate spike only shows if real payments
     * already filled the window.
     *
     * NOT a test of the full auth path (signature validity, rule selection) —
     * only of the policy's own decision.
     *
     * @returns {Promise<{decision:'allow'|'deny'|'error', code:number|null, reason:string, label:string}>}
     */
    async probePayment({ destination, amount }) {
      const r = await simulate('enforce', [
        transferContextScVal({ token: tokenId, from: accountId, to: destination, amount }),
        signersScVal([PROBE_SIGNER]),
        contextRuleScVal({ id: ruleId, token: tokenId }),
        addressScVal(accountId),
      ])
      if (r.ok) {
        return { decision: 'allow', code: null, reason: 'ok', label: 'Allowed by policy' }
      }
      const { kind, ...rest } = r.failure
      return { decision: kind === 'deny' ? 'deny' : 'error', ...rest }
    },

    /** Current policy parameters and histories, plus the ledger they were read at. */
    async fetchPolicyData() {
      const r = await simulate('get_data', [u32ScVal(ruleId), addressScVal(accountId)])
      if (!r.ok) {
        const err = new Error(r.failure.label)
        err.failure = r.failure
        throw err
      }
      const native = scValToNative(r.sim.result.retval)
      return { data: normalizePolicyData(native), latestLedger: r.sim.latestLedger }
    },

    /** Simulate an admin call (see adminCalls) to validate it before anyone signs. */
    async previewAdmin({ method, args }) {
      const r = await simulate(method, args)
      return r.ok ? { ok: true } : { ok: false, failure: r.failure }
    },
  }
}
