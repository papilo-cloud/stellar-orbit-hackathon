// Submits ONE token.transfer(from=smartAccount, to, amount) directly via RPC,
// signed by the agent's Ed25519 key through the exact same signing code our
// x402 signer (src/signer.js) uses — but with no x402, seller, or facilitator
// involved. This isolates and proves the firewall policy's own enforcement
// (install -> __check_auth -> policy.enforce) before tackling x402 separately.
//
// Usage:
//   TOKEN_CONTRACT_ID=C... FEE_SOURCE_SECRET=S... \
//     node scripts/direct-transfer.mjs <to-address> <amount>
//
// TOKEN_CONTRACT_ID: the SEP-41 token the firewall rule is scoped to.
// FEE_SOURCE_SECRET: a FUNDED CLASSIC keypair's secret that pays the network
//   fee. This account is NOT the payer -- the smart account always is, via
//   the transfer's `from` argument. Your `deployer` identity's secret works:
//   `stellar keys show deployer`.
//
// Reads SMART_ACCOUNT_ID, AGENT_SECRET, AGENT_RULE_ID, ED25519_VERIFIER,
// RPC_URL (optional) from demo-agent/.env (via `node --env-file=.env`).
//
// Exit 0 = transaction succeeded (payment ALLOWED by the firewall).
// Exit 1 = it failed -- could be the firewall correctly DENYING it (useful
//          signal!) or an unrelated setup problem. Read the printed reason.

import {
  Address,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
} from '@stellar/stellar-sdk'
import { loadAgentConfig } from '../src/config.js'
import { createSmartAccountSigner, ACCOUNT_WASM_HASH_V0_8_0 } from '../src/signer.js'
import { classifyPaymentError } from '../src/classify.js'
import { withSignedAuth } from '../src/rebuild.js'

// Pull contract error codes out of diagnostic events and render them in the
// text form the classifier already understands.
function eventsToErrorText(events = []) {
  const found = []
  for (const ev of events) {
    const buf = Buffer.from(ev.toXDR('base64'), 'base64')
    for (let i = 0; i + 12 <= buf.length; i += 4) {
      if (buf.readUInt32BE(i) === 2 && buf.readUInt32BE(i + 4) === 0) {
        const code = buf.readUInt32BE(i + 8)
        if (code >= 4100 && code <= 4110) found.push(`Error(Contract, #${code})`)
      }
    }
  }
  return found.join('\n')
}

const [, , toArg, amountArg] = process.argv
if (!toArg || !amountArg) {
  console.error('usage: node scripts/direct-transfer.mjs <to-address> <amount>')
  process.exit(2)
}

const tokenId = process.env.TOKEN_CONTRACT_ID
const feeSourceSecret = process.env.FEE_SOURCE_SECRET
if (!tokenId) {
  console.error('Set TOKEN_CONTRACT_ID to the SEP-41 token the firewall rule is scoped to.')
  process.exit(2)
}
if (!feeSourceSecret) {
  console.error(
    "Set FEE_SOURCE_SECRET to a funded classic testnet keypair's secret (S...) " +
      "to pay the network fee -- e.g. `stellar keys show deployer`'s output. " +
      'This account only pays the fee; the smart account is always the payer.'
  )
  process.exit(2)
}

const cfg = loadAgentConfig()
const server = new rpc.Server(cfg.rpcUrl, { allowHttp: cfg.rpcUrl.startsWith('http://') })
const feeSource = Keypair.fromSecret(feeSourceSecret)

const signer = createSmartAccountSigner({
  accountId: cfg.accountId,
  agentSecret: cfg.agentSecret,
  verifierAddress: cfg.verifierAddress,
  ruleId: cfg.ruleId,
  accountWasmHash: cfg.accountWasmHash || ACCOUNT_WASM_HASH_V0_8_0,
  networkPassphrase: cfg.networkPassphrase,
})

async function main() {
  const feeSourceAccount = await server.getAccount(feeSource.publicKey())
  const token = new Contract(tokenId)

  const transferArgs = [
    Address.fromString(cfg.accountId).toScVal(),
    Address.fromString(toArg).toScVal(),
    nativeToScVal(BigInt(amountArg), { type: 'i128' }),
  ]

  const unsignedTx = new TransactionBuilder(feeSourceAccount, {
    fee: '10000000', // generous; unused Soroban resource fee is refunded
    networkPassphrase: cfg.networkPassphrase,
  })
    .addOperation(token.call('transfer', ...transferArgs))
    .setTimeout(180)
    .build()

  console.log(`Simulating transfer: ${cfg.accountId} -> ${toArg}, amount ${amountArg}`)
  const sim = await server.simulateTransaction(unsignedTx)

  if (rpc.Api.isSimulationError(sim)) {
    const outcome = classifyPaymentError({ name: 'SimulationFailedError', cause: sim.error })
    console.log(`DENIED/ERROR at simulation: [${outcome.code ?? '?'}] ${outcome.reason} -- ${outcome.label}`)
    console.log('(This is the expected shape of a firewall denial: it fails here, before anything is submitted.)')
    process.exit(1)
  }

  // The first simulation (recording mode) returns the still-UNSIGNED auth entry
  // for the smart account. It does NOT execute __check_auth, so its footprint
  // and resource fee are incomplete and it can't show a policy denial.
  const unsignedEntries = sim.result?.auth ?? []
  if (unsignedEntries.length !== 1) {
    console.error(
      `Expected exactly one Soroban auth entry (the smart account's), got ${unsignedEntries.length}.`
    )
    process.exit(2)
  }

  // Sign it through our own signer -- the exact code path the x402 signer
  // (src/signer.js) uses -- and attach it to the pre-simulation transaction.
  const signedEntry = await signer.authorizeEntry(
    unsignedEntries[0],
    null, // unused by our signer (see signer.js's doc comment)
    sim.latestLedger + 100,
    cfg.networkPassphrase
  )
  const signedTx = withSignedAuth(unsignedTx, [signedEntry], cfg.networkPassphrase)

  // Simulate AGAIN, now with the signed entry: this runs __check_auth and the
  // firewall policy. This is where a denial appears -- exactly as it does for
  // the x402 client, which re-simulates after signing.
  console.log('Re-simulating with the signed entry (runs the account + firewall policy)…')
  const sim2 = await server.simulateTransaction(signedTx)
  // if (rpc.Api.isSimulationError(sim2)) {
  //   const outcome = classifyPaymentError({ name: 'SimulationFailedError', cause: sim2.error })
  //   console.log(`DENIED/ERROR: [${outcome.code ?? '?'}] ${outcome.reason} -- ${outcome.label}`)
  //   if (process.env.DEBUG_XDR) console.log('raw simulation error:\n' + sim2.error)
  //   process.exit(1)
  // }
      if (rpc.Api.isSimulationError(sim2)) {
    if (process.env.DEBUG_XDR) {
      console.log('events on error response:', sim2.events?.length ?? 'undefined')
      for (const ev of sim2.events ?? []) console.log(ev.toXDR('base64'))
    }
    const evText = eventsToErrorText(sim2.events)
    const outcome = classifyPaymentError({
      name: 'SimulationFailedError',
      cause: `${sim2.error}\n${evText}`,
    })
    console.log(`DENIED/ERROR: [${outcome.code ?? '?'}] ${outcome.reason} -- ${outcome.label}`)
    if (process.env.DEBUG_XDR) console.log('raw simulation error:\n' + sim2.error)
    process.exit(1)
  }

  // assembleTransaction keeps OUR signed entries (existing auth wins over the
  // simulation's) and applies the second simulation's Soroban data and fee.
  const finalTx = rpc.assembleTransaction(signedTx, sim2).build()
  finalTx.sign(feeSource)

  if (process.env.DEBUG_XDR) {
    console.log('--- finalTx envelope XDR (base64) ---')
    console.log(finalTx.toEnvelope().toXDR('base64'))
    console.log('--- finalTx operations[0].auth[0] XDR (base64) ---')
    console.log(finalTx.operations[0].auth?.[0]?.toXDR('base64') ?? '(no auth entry present!)')
    console.log('--- source account / sequence used ---')
    console.log('source:', finalTx.source, 'sequence:', finalTx.sequence)
    console.log('--- fee ---')
    console.log(finalTx.fee)
  }

  console.log('Submitting…')
  const sendResult = await server.sendTransaction(finalTx)

  if (sendResult.status !== 'PENDING') {
    console.log('Submission rejected immediately:')
    console.log(JSON.stringify(sendResult, null, 2))
    process.exit(1)
  }

  console.log(`Submitted: ${sendResult.hash} -- polling for result…`)
  const deadline = Date.now() + 30_000
  let result = await server.getTransaction(sendResult.hash)
  while (result.status === 'NOT_FOUND' && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000))
    result = await server.getTransaction(sendResult.hash)
  }

  if (result.status === 'SUCCESS') {
    console.log(`ALLOWED. https://stellar.expert/explorer/testnet/tx/${sendResult.hash}`)
    process.exit(0)
  }

  console.log(`FAILED (status: ${result.status}).`)
  console.log(`See: https://stellar.expert/explorer/testnet/tx/${sendResult.hash}`)
  console.log(
    'If this was meant to be denied (e.g. an unlisted destination or over the ' +
      "limit), that's the firewall working -- check the tx on stellar.expert; " +
      "its 'Result XDR' / diagnostic events will show a Contract error code " +
      '(e.g. #4101 not_allowed, #4102 over_limit, #4103 rate_spike).'
  )
  process.exit(1)
}

main().catch((err) => {
  console.error('Script error:', err.message)
  process.exit(1)
})
