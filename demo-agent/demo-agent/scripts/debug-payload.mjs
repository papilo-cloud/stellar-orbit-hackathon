// Builds ONE x402 payment payload directly via ExactStellarScheme -- the same
// code path pay.js uses internally through wrapFetchWithPayment -- but without
// the HTTP round-trip, so we can inspect the signed transaction XDR before it
// is ever sent to the seller/facilitator.
//
// Usage:
//   TOKEN_CONTRACT_ID=C... node --env-file=.env scripts/debug-payload.mjs
//
// Reads the agent's usual env (SMART_ACCOUNT_ID, AGENT_SECRET, etc.) and
// hardcodes the known /api/data requirements from `npm run inspect`.

import { ExactStellarScheme } from '@x402/stellar/exact/client'
import { TransactionBuilder } from '@stellar/stellar-sdk'
import { loadAgentConfig } from '../src/config.js'
import { createSmartAccountSigner, ACCOUNT_WASM_HASH_V0_8_0 } from '../src/signer.js'

const cfg = loadAgentConfig()
const signer = createSmartAccountSigner({
  accountId: cfg.accountId,
  agentSecret: cfg.agentSecret,
  verifierAddress: cfg.verifierAddress,
  ruleId: cfg.ruleId,
  accountWasmHash: cfg.accountWasmHash || ACCOUNT_WASM_HASH_V0_8_0,
  networkPassphrase: cfg.networkPassphrase,
})

const scheme = new ExactStellarScheme(signer, { url: cfg.rpcUrl })

// From `npm run inspect` against /api/data.
const paymentRequirements = {
  scheme: 'exact',
  network: 'stellar:testnet',
  asset: process.env.TOKEN_CONTRACT_ID,
  payTo: 'GBC7AVJ6QONGBOYKZDI3PFCROJVFJHM5SAME3BW7LMK7IKURLNCJO46I',
  amount: '10000',
  extra: { areFeesSponsored: true },
  maxTimeoutSeconds: 60,
}

console.log('Building payment payload…')
const payload = await scheme.createPaymentPayload(1, paymentRequirements)

const txXdr = payload.payload.transaction
console.log('\n--- payload.payload.transaction (base64, first 200 chars) ---')
console.log(txXdr.slice(0, 200))

// NOTE: operations read back from a built Transaction expose PLAIN PROPERTIES
// (op.func, entry.credentials, creds.address.signature), not methods — unlike
// raw xdr.* class instances, which expose method calls. Mixing these up
// throws "is not a function"; this script uses the plain-property form
// throughout, confirmed against a local reproduction before being handed over.
const tx = TransactionBuilder.fromXDR(txXdr, cfg.networkPassphrase)
const op = tx.operations[0]
console.log('\n--- operation ---')
console.log('type:', op.type)
console.log('func.type:', op.func?.type)

console.log('\n--- auth entries ---')
for (const [i, entry] of (op.auth ?? []).entries()) {
  const creds = entry.credentials
  const kind = Object.keys(creds)[0]
  console.log(`entry ${i}: credentials kind = ${kind}`)
  if (kind === 'address') {
    const addrCreds = creds.address
    console.log(`  address: ${JSON.stringify(addrCreds.address)}`)
    console.log(`  nonce: ${addrCreds.nonce}`)
    console.log(`  signature_expiration_ledger: ${addrCreds.signature_expiration_ledger}`)
    const sig = addrCreds.signature
    const isVoid = sig === 'void' || sig?.type === 'void'
    console.log(`  signature is EMPTY/UNSIGNED: ${isVoid}  <- true here means the entry was never signed`)
    if (!isVoid) {
      console.log(`  signature value (truncated): ${JSON.stringify(sig).slice(0, 200)}`)
    }
  }
}