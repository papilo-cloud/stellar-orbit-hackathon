import { Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES, signAuthEntryWithSigners } from 'smart-account-kit'

/**
 * An x402 `ClientStellarSigner` for a SMART ACCOUNT payer.
 *
 * x402 on Stellar pays by invoking `token.transfer(from = signer.address, ...)`
 * and asking the signer to authorize that one auth entry. For a contract (C…)
 * account the SDK's default authorizer can't sign, so the x402 client accepts an
 * `authorizeEntry` override. Ours signs the entry with the agent's Ed25519 key
 * as an External signer of the account — the signature lives inside the
 * account's own entry, so nothing else needs signing (a Delegated G-address
 * signer would need a second, nested entry that x402 can't carry).
 *
 * The account then runs its context rule's policies — including the firewall —
 * when the entry is checked, during the client's own re-simulation and again at
 * settlement.
 *
 * @param {object} o
 * @param {string} o.accountId        the smart account (C…) paying
 * @param {string} o.agentSecret      the agent's Ed25519 secret (S…), registered on the rule
 * @param {string} o.verifierAddress  deployed Ed25519 verifier the rule's signer points at
 * @param {number} o.ruleId           the context rule the agent's key belongs to
 * @param {string} o.accountWasmHash  the account's code hash (selects the auth-digest scheme)
 * @param {string} [o.networkPassphrase]  fallback if the caller doesn't pass one
 */
export function createSmartAccountSigner({
  accountId,
  agentSecret,
  verifierAddress,
  ruleId,
  accountWasmHash,
  networkPassphrase,
}) {
  const scheme = KNOWN_AUTH_DIGEST_SCHEMES[accountWasmHash]
  if (!scheme) {
    // A wrong digest scheme yields signatures that fail on-chain, so refuse to
    // guess: the account build must be one the kit knows how to sign for.
    throw new Error(
      `Unknown account WASM hash ${accountWasmHash}: its auth-digest scheme isn't known to smart-account-kit.`
    )
  }
  const keySigner = Ed25519Signer.fromSecret(agentSecret, verifierAddress)

  return {
    address: accountId,

    // Required by the type, never used: x402 only calls it through the SDK's
    // default authorizer, which we override for this contract account.
    signAuthEntry: async () => {
      throw new Error('signAuthEntry is not used for smart accounts; authorizeEntry signs instead')
    },

    // (entry, signerCallback, validUntilLedgerSeq, networkPassphrase)
    authorizeEntry: (entry, _signerCallback, validUntilLedgerSeq, passphrase) =>
      signAuthEntryWithSigners(entry, [keySigner], {
        networkPassphrase: passphrase ?? networkPassphrase,
        authDigestScheme: scheme,
        contextRuleIds: [ruleId],
        expiration: validUntilLedgerSeq,
      }),
  }
}

// The account build the Setup flow deploys (stellar-accounts v0.8.0).
export const ACCOUNT_WASM_HASH_V0_8_0 =
  'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1'
