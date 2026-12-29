// Signs the Rust-produced unsigned transfer entry with the SAME signer the
// agent uses, and writes it where the firewall-policy Rust tests read it. The
// Rust test then runs it through OpenZeppelin's real __check_auth + the policy.
//
//   npm run make-fixture
//
// Inputs (golden vectors) come from firewall-policy's `export_golden_vectors`.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Keypair, Networks, xdr } from '@stellar/stellar-sdk'
import { createSmartAccountSigner, ACCOUNT_WASM_HASH_V0_8_0 } from '../src/signer.js'

const here = dirname(fileURLToPath(import.meta.url))
const golden = JSON.parse(readFileSync(resolve(here, '../test/__golden__/policy-golden.json'), 'utf8'))
const A = golden.addresses
const F = golden.fixture

export const FIXTURE_RULE_ID = 0

export async function signFixtureEntry() {
  const secret = Keypair.fromRawEd25519Seed(Buffer.from(F.agentSeedHex, 'hex')).secret()
  const signer = createSmartAccountSigner({
    accountId: A.account,
    agentSecret: secret,
    verifierAddress: A.verifier,
    ruleId: FIXTURE_RULE_ID,
    accountWasmHash: ACCOUNT_WASM_HASH_V0_8_0,
  })
  const unsigned = xdr.SorobanAuthorizationEntry.fromXDR(golden.unsignedTransferEntry, 'base64')
  // Exactly how the x402 client calls the override.
  const signed = await signer.authorizeEntry(unsigned, null, F.expiration, Networks.TESTNET)
  return signed.toXDR('base64')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const signed = (await signFixtureEntry()) + '\n'
  // One copy for the Rust tests (which verify it with the real contracts), one
  // pinned here so a signer change that alters the bytes fails a test.
  for (const out of [
    resolve(here, '../../firewall-policy/test_fixtures/js-signed-transfer-entry.b64'),
    resolve(here, '../test/__golden__/js-signed-transfer-entry.b64'),
  ]) {
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, signed)
    console.log('wrote', out)
  }
}
