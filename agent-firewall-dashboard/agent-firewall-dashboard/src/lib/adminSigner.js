import { config } from './config'

// The ONLY file that touches smart-account-kit. It is loaded lazily (the kit
// is large) and is the one part of the dashboard NOT exercised by the offline
// tests: it needs a live RPC, a passkey, and deployed verifier contracts.
// Written against smart-account-kit 0.11.1's documented API; treat the first
// real run on testnet as its test. The kit is documented by its authors as
// unaudited — keep to testnet and small balances.

let kitPromise = null

function getKit() {
  if (!kitPromise) {
    kitPromise = (async () => {
      const { webauthnVerifierAddress, accountWasmHash, relayerUrl, deployerSecret } = config.kit
      if (!webauthnVerifierAddress) {
        throw new Error(
          'Set VITE_WEBAUTHN_VERIFIER_ADDRESS in .env to submit policy changes (see .env.example).'
        )
      }
      const { SmartAccountKit, IndexedDBStorage } = await import('smart-account-kit')
      // The kit submits via Relayer if configured, otherwise directly via RPC
      // (its own documented default). The shared SDF relayer proxy rejects
      // browser CORS preflights from arbitrary localhost origins (confirmed:
      // OPTIONS -> 403, then a CORS error on the real request), so when a
      // funded deployerSecret is available we omit relayerUrl entirely and
      // let RPC submission take over — paid for by that key instead of being
      // fee-sponsored. Passing both would still prefer the (broken) relayer.
      const useRpc = Boolean(deployerSecret)
      return new SmartAccountKit({
        rpcUrl: config.rpcUrl,
        networkPassphrase: config.networkPassphrase,
        accountWasmHash,
        webauthnVerifierAddress,
        ...(!useRpc && relayerUrl ? { relayerUrl } : {}),
        // Note: a custom deployer changes derived contract addresses vs. the
        // shared default deployer — accounts created with one cannot be
        // re-derived with the other.
        ...(deployerSecret ? { deployerSecret } : {}),
        storage: new IndexedDBStorage(),
      })
    })().catch((err) => {
      kitPromise = null // allow a retry after fixing config
      throw err
    })
  }
  return kitPromise
}

/** Prompts for a passkey and connects its smart account. @returns {{contractId: string}} */
export async function connectSmartAccount() {
  const kit = await getKit()
  const res = await kit.connectWallet({ prompt: true })
  if (!res) throw new Error('No smart account was selected.')
  return { contractId: res.contractId }
}

/**
 * Submits a policy admin call THROUGH the connected smart account, so the
 * account is the invoker and `smart_account.require_auth()` in the policy is
 * satisfied by the account's own context-rule authorization.
 * @param {{method: string, args: import('@stellar/stellar-sdk').xdr.ScVal[]}} call
 */
export async function submitAdminCall({ method, args }) {
  const kit = await getKit()
  const result = await kit.executeAndSubmit(config.policyContractId, method, args)
  if (!result.success) {
    throw new Error(`[${result.error.code}] ${result.error.message}`)
  }
  return { hash: result.hash }
}

/**
 * Creates a new passkey-controlled smart account (browser only: WebAuthn).
 * Needs a way to pay for deployment (the kit's relayer or its default
 * submission path) — untested here, see README.
 * @returns {Promise<{contractId: string}>}
 */
export async function createSmartAccount() {
  const kit = await getKit()
  const res = await kit.createWallet('Agent Firewall', 'admin', { autoSubmit: true })
  // autoSubmit:true is documented to "connect only after a successful
  // deployment," but the result still carries submitResult explicitly —
  // check it rather than trust resolution alone, since res.contractId is a
  // deterministically-computed address that exists whether or not the
  // deployment transaction actually landed.
  if (res.submitResult && res.submitResult.success === false) {
    const err = res.submitResult.error
    throw new Error(
      `Smart account deployment failed: [${err?.code ?? '?'}] ${err?.message ?? 'unknown error'}`
    )
  }
  if (!res.submitResult) {
    throw new Error(
      'Smart account creation returned no submission result — deployment status is unknown. ' +
        'Verify the address on-chain before using it: ' +
        `stellar contract info interface --network testnet --id ${res.contractId}`
    )
  }
  return { contractId: res.contractId }
}

/**
 * Adds the agent's rule: CallContract(token), with the agent as an EXTERNAL
 * Ed25519 signer and the firewall policy attached and installed in the same
 * call. (The install runs inside add_context_rule — verified against the real
 * OZ account in firewall-policy's integration tests.)
 *
 * Why External and not Delegated: x402 settles through a facilitator that
 * rebuilds the transaction, and the x402 client accepts exactly one signed
 * entry — the payer's. A Delegated (G-address) signer needs its own nested
 * entry, so it can't pay over x402. An External signer's signature travels
 * inside the account's own entry.
 *
 * @param {object} o
 * @param {string} o.policyId     deployed firewall-policy contract
 * @param {string} o.token        SEP-41 token the agent may pay with
 * @param {string} o.agentAddress G-address of the agent's Ed25519 key
 * @param {import('./policyParams').FirewallParams} o.params
 * @returns {Promise<{hash: string, ruleId: number | undefined}>}
 */
export async function installFirewallRule({ policyId, token, agentAddress, params }) {
  if (!config.kit.ed25519VerifierAddress) {
    throw new Error('Set VITE_ED25519_VERIFIER_ADDRESS in .env (see .env.example).')
  }
  const kit = await getKit()
  const { createCallContractContext, createEd25519Signer } = await import('smart-account-kit')
  const { firewallParamsScVal, agentKeyBytes } = await import('./policyParams')

  const tx = await kit.rules.add(
    createCallContractContext(token),
    'agent',
    [createEd25519Signer(config.kit.ed25519VerifierAddress, agentKeyBytes(agentAddress))],
    new Map([[policyId, firewallParamsScVal(params)]])
  )

  // The simulated return value is the new ContextRule, so its id is known
  // before signing. (Reading it can throw if the SDK didn't keep a result.)
  let ruleId
  try {
    ruleId = tx.result?.id
  } catch {
    ruleId = undefined
  }

  const res = await kit.signAndSubmitAdmin(tx)
  if (!res.success) throw new Error(`[${res.error.code}] ${res.error.message}`)
  return { hash: res.hash, ruleId }
}
