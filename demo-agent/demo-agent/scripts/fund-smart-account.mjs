// Moves testnet USDC from a classic (G...) account into the smart account's
// (C...) contract-held balance, via the SAC's own `transfer` Soroban function.
//
// This is NOT a classic payment/path-payment operation -- those cannot target
// a contract address at all (StrKey C... addresses aren't valid muxed-account
// destinations). Moving an asset into a contract-held balance always means
// invoking the token contract's `transfer`, authorized by the classic
// account's normal (non-smart-account) signature -- much simpler than our
// agent's signer, since no Soroban auth-entry dance is needed here.
//
// Usage:
//   TOKEN_CONTRACT_ID=C... FUNDER_SECRET=S... TO=C... AMOUNT=<base-units> \
//     node scripts/fund-smart-account.mjs
//
// AMOUNT is in the token's base units (USDC has 7 decimal places on Stellar,
// so 1 USDC = 10000000 base units -- confirm with `stellar contract invoke
// ... -- decimals` if unsure).

import {
  Account,
  Address,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
} from '@stellar/stellar-sdk'

const tokenId = process.env.TOKEN_CONTRACT_ID
const funderSecret = process.env.FUNDER_SECRET
const to = process.env.TO
const amount = process.env.AMOUNT
const rpcUrl = process.env.RPC_URL || 'https://soroban-testnet.stellar.org'
const networkPassphrase = process.env.NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015'

for (const [name, v] of Object.entries({ TOKEN_CONTRACT_ID: tokenId, FUNDER_SECRET: funderSecret, TO: to, AMOUNT: amount })) {
  if (!v) {
    console.error(`Set ${name}.`)
    process.exit(2)
  }
}

const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith('http://') })
const funder = Keypair.fromSecret(funderSecret)

async function main() {
  const source = await server.getAccount(funder.publicKey())
  const token = new Contract(tokenId)

  const tx = new TransactionBuilder(source, { fee: '1000000', networkPassphrase })
    .addOperation(
      token.call(
        'transfer',
        Address.fromString(funder.publicKey()).toScVal(),
        Address.fromString(to).toScVal(),
        nativeToScVal(BigInt(amount), { type: 'i128' })
      )
    )
    .setTimeout(60)
    .build()

  console.log(`Simulating: ${funder.publicKey()} -> ${to}, ${amount} base units of ${tokenId}`)
  const sim = await server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim)) {
    console.error('Simulation failed:', sim.error)
    process.exit(1)
  }

  const prepared = rpc.assembleTransaction(tx, sim).build()
  // The funder is a classic account, not a smart account -- a normal keypair
  // signature on the envelope is all the authorization this needs. No
  // Soroban auth-entry signing step, unlike our agent's smart-account flow.
  prepared.sign(funder)

  console.log('Submitting…')
  const sendResult = await server.sendTransaction(prepared)
  if (sendResult.status !== 'PENDING') {
    console.log('Rejected immediately:', JSON.stringify(sendResult, null, 2))
    process.exit(1)
  }

  console.log(`Submitted: ${sendResult.hash} -- polling…`)
  const deadline = Date.now() + 30_000
  let result = await server.getTransaction(sendResult.hash)
  while (result.status === 'NOT_FOUND' && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000))
    result = await server.getTransaction(sendResult.hash)
  }

  if (result.status === 'SUCCESS') {
    console.log(`SUCCESS. https://stellar.expert/explorer/testnet/tx/${sendResult.hash}`)
    process.exit(0)
  }
  console.log(`FAILED (${result.status}). https://stellar.expert/explorer/testnet/tx/${sendResult.hash}`)
  process.exit(1)
}

main().catch((err) => {
  console.error('Script error:', err.message)
  process.exit(1)
})
