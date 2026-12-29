import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Keypair, Networks, StrKey, xdr } from '@stellar/stellar-sdk'
import { InsufficientBalanceError, SimulationFailedError, TrustlineMissingError } from '@x402/stellar'
import { ExactStellarScheme } from '@x402/stellar/exact/client'
import golden from './__golden__/policy-golden.json'
import { createSmartAccountSigner, ACCOUNT_WASM_HASH_V0_8_0 } from '../src/signer.js'
import { classifyPaymentError } from '../src/classify.js'
import { FIREWALL_ERRORS } from '../src/policyErrors.js'
import { runScenario, SCENARIOS } from '../src/agent.js'
import { createLogger } from '../src/log.js'
import { loadAgentConfig, loadSellerConfig } from '../src/config.js'
import { buildRoutes } from '../src/seller.js'
import { createPayer, inspectRequirements, PaymentNotAcceptedError } from '../src/pay.js'
import { signFixtureEntry } from '../scripts/make-fixture.mjs'

const A = golden.addresses
const F = golden.fixture
const agentSecret = Keypair.fromRawEd25519Seed(Buffer.from(F.agentSeedHex, 'hex')).secret()

const signerArgs = {
  accountId: A.account,
  agentSecret,
  verifierAddress: A.verifier,
  ruleId: 0,
  accountWasmHash: ACCOUNT_WASM_HASH_V0_8_0,
}

describe('signer', () => {
  it('produces exactly the bytes the real Rust contracts accepted', async () => {
    // test/__golden__/js-signed-transfer-entry.b64 is the copy of the fixture
    // that firewall-policy's integration test verifies against OpenZeppelin's
    // real __check_auth + the policy. If signing ever changes, this fails.
    const pinned = readFileSync(new URL('./__golden__/js-signed-transfer-entry.b64', import.meta.url), 'utf8').trim()
    expect(await signFixtureEntry()).toBe(pinned)
  })

  it('is an x402 contract-account signer: address is the account, signAuthEntry is unused', async () => {
    const s = createSmartAccountSigner(signerArgs)
    expect(s.address).toBe(A.account)
    expect(StrKey.isValidContract(s.address)).toBe(true)
    await expect(s.signAuthEntry()).rejects.toThrow(/not used/)
    expect(() => new ExactStellarScheme(s)).not.toThrow()
  })

  it('sets the requested expiration and keeps the account as the credential address', async () => {
    const s = createSmartAccountSigner(signerArgs)
    const unsigned = xdr.SorobanAuthorizationEntry.fromXDR(golden.unsignedTransferEntry, 'base64')
    const signed = await s.authorizeEntry(unsigned, null, 123_456, Networks.TESTNET)
    expect(signed.credentials.address.signatureExpirationLedger).toBe(123_456)
  })

  it('refuses an account build whose digest scheme is unknown', () => {
    expect(() => createSmartAccountSigner({ ...signerArgs, accountWasmHash: 'ab'.repeat(32) })).toThrow(/Unknown account WASM hash/)
  })
})

describe('classifying what the x402 client throws', () => {
  const sim = (raw) => new SimulationFailedError(raw)

  it('a policy denial inside the client re-simulation', () => {
    expect(classifyPaymentError(sim('HostError: Error(Contract, #4101)'))).toMatchObject({ outcome: 'denied', code: 4101, reason: 'not_allowed' })
    expect(classifyPaymentError(sim('HostError: Error(Contract, #4103)'))).toMatchObject({ outcome: 'denied', reason: 'rate_spike' })
    expect(classifyPaymentError(sim('HostError: Error(Contract, #4102)'))).toMatchObject({ outcome: 'denied', reason: 'over_limit' })
  })

  it('prefers the policy code in the event log over the generic auth error', () => {
    const raw = 'HostError: Error(Context, InvalidAction)\n\nEvent log (newest first):\n 0: [Diagnostic Event] topics:[error, Error(Contract, #4102)]'
    expect(classifyPaymentError(sim(raw))).toMatchObject({ outcome: 'denied', code: 4102 })
  })

  it('a bare auth rejection is a denial without an invented reason', () => {
    expect(classifyPaymentError(sim('HostError: Error(Context, InvalidAction)'))).toMatchObject({ outcome: 'denied', reason: 'auth_rejected', code: null })
  })

  it('does not call setup mistakes denials', () => {
    expect(classifyPaymentError(sim('HostError: Error(Contract, #4100)'))).toMatchObject({ outcome: 'error', reason: 'not_installed' })
    expect(classifyPaymentError(new InsufficientBalanceError('CACC', 'CASSET', 'raw'))).toMatchObject({ outcome: 'error', reason: 'insufficient_balance' })
    expect(classifyPaymentError(new TrustlineMissingError('CACC', 'CASSET', 'raw'))).toMatchObject({ outcome: 'error', reason: 'trustline_missing' })
    expect(classifyPaymentError(new Error('Stellar simulation result has type "RESTORE"'))).toMatchObject({ reason: 'restore_needed' })
    expect(classifyPaymentError(new PaymentNotAcceptedError('bad'))).toMatchObject({ outcome: 'error', reason: 'payment_not_accepted' })
    expect(classifyPaymentError('boom')).toMatchObject({ outcome: 'error', reason: 'unexpected' })
  })
})

describe('error table stays in sync with the contract', () => {
  it('maps exactly the codes the Rust contract can return', () => {
    expect(Object.keys(FIREWALL_ERRORS).map(Number).sort()).toEqual([...golden.errorCodes].sort())
  })
})

describe('runScenario', () => {
  const logTo = () => {
    const path = join(mkdtempSync(join(tmpdir(), 'agent-')), 'log.jsonl')
    return { path, log: createLogger(path) }
  }
  const lines = (path) => readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l))

  it('records paid, denied and errored attempts, in order, with a summary', async () => {
    const { path, log } = logTo()
    const outcomes = [
      async () => ({ status: 200, txHash: 'tx1' }),
      async () => { throw new SimulationFailedError('HostError: Error(Contract, #4103)') },
      async () => { throw new InsufficientBalanceError('CACC', 'CASSET', 'raw') },
    ]
    let i = 0
    const summary = await runScenario('burst', { pay: () => outcomes[i++](), log, sellerUrl: 'http://s', count: 3 })

    expect(summary).toMatchObject({ paid: 1, denied: 1, errored: 1 })
    const rows = lines(path)
    expect(rows.map((r) => r.outcome)).toEqual(['paid', 'denied', 'error'])
    expect(rows[0]).toMatchObject({ scenario: 'burst', attempt: 1, url: 'http://s/api/data', txHash: 'tx1' })
    expect(rows[1]).toMatchObject({ code: 4103, reason: 'rate_spike' })
    expect(rows.every((r) => typeof r.ts === 'string')).toBe(true)
  })

  it('each scenario targets the endpoint that triggers its policy outcome', async () => {
    const hit = []
    const { log } = logTo()
    for (const name of Object.keys(SCENARIOS)) {
      await runScenario(name, { pay: async (u) => { hit.push(u); return { status: 200 } }, log, sellerUrl: 'http://s', count: 1 })
    }
    expect(hit).toEqual(['http://s/api/data', 'http://s/api/data', 'http://s/api/rogue', 'http://s/api/premium'])
  })

  it('rejects unknown scenarios and bad counts before paying anything', async () => {
    const { log } = logTo()
    let paid = 0
    const pay = async () => { paid++; return { status: 200 } }
    await expect(runScenario('nope', { pay, log, sellerUrl: 'http://s' })).rejects.toThrow(/Unknown scenario/)
    await expect(runScenario('pay', { pay, log, sellerUrl: 'http://s', count: 0 })).rejects.toThrow(/positive integer/)
    expect(paid).toBe(0)
  })
})

describe('payer', () => {
  const header = (o) => Buffer.from(JSON.stringify(o)).toString('base64')

  it('returns the settlement tx hash from PAYMENT-RESPONSE', async () => {
    const paidFetch = async () =>
      new Response('{"ok":true}', { status: 200, headers: { 'PAYMENT-RESPONSE': header({ success: true, transaction: 'abc123' }) } })
    expect(await createPayer({ paidFetch })('http://s/api/data')).toMatchObject({ status: 200, txHash: 'abc123' })
  })

  it('a 402 after payment is a failure, not a success', async () => {
    const paidFetch = async () => new Response('verification failed', { status: 402 })
    await expect(createPayer({ paidFetch })('http://s/api/data')).rejects.toBeInstanceOf(PaymentNotAcceptedError)
  })

  it('inspect reads what an endpoint charges, from header or body', async () => {
    const accepts = [{ scheme: 'exact', network: 'stellar:testnet', asset: A.token, payTo: A.merchant, amount: '10000' }]
    const viaHeader = async () => new Response('', { status: 402, headers: { 'PAYMENT-REQUIRED': header({ accepts }) } })
    const viaBody = async () => new Response(JSON.stringify({ accepts }), { status: 402 })
    const expected = [{ scheme: 'exact', network: 'stellar:testnet', asset: A.token, payTo: A.merchant, amount: '10000' }]
    expect(await inspectRequirements('http://s', viaHeader)).toEqual(expected)
    expect(await inspectRequirements('http://s', viaBody)).toEqual(expected)
    await expect(inspectRequirements('http://s', async () => new Response('x', { status: 200 }))).rejects.toThrow(/Expected 402/)
  })
})

describe('config and seller routes', () => {
  const good = { SMART_ACCOUNT_ID: A.account, AGENT_SECRET: agentSecret, ED25519_VERIFIER: A.verifier, SELLER_URL: 'http://localhost:4021/' }

  it('loads a valid agent config and strips the trailing slash', () => {
    expect(loadAgentConfig(good)).toMatchObject({ accountId: A.account, ruleId: 1, sellerUrl: 'http://localhost:4021', networkPassphrase: Networks.TESTNET })
  })
  it.each([
    ['missing variables', { ...good, AGENT_SECRET: '' }, /Missing env: AGENT_SECRET/],
    ['a G-address as the account', { ...good, SMART_ACCOUNT_ID: A.merchant }, /contract address/],
    ['a public key as the secret', { ...good, AGENT_SECRET: A.merchant }, /secret seed/],
    ['a bad rule id', { ...good, AGENT_RULE_ID: '-1' }, /non-negative integer/],
  ])('rejects %s', (_n, env, re) => {
    expect(() => loadAgentConfig(env)).toThrow(re)
  })

  it('seller needs two DIFFERENT payees (one is the not-allow-listed seller)', () => {
    const env = { SELLER_PAY_TO: A.merchant, ROGUE_PAY_TO: A.attacker, FACILITATOR_URL: 'http://f' }
    expect(loadSellerConfig(env)).toMatchObject({ payTo: A.merchant, roguePayTo: A.attacker, price: '$0.001' })
    expect(() => loadSellerConfig({ ...env, ROGUE_PAY_TO: A.merchant })).toThrow(/must differ/)
  })

  it('routes charge the right payee at the right price', () => {
    const r = buildRoutes({ network: 'stellar:testnet', payTo: A.merchant, roguePayTo: A.attacker, price: '$0.001', premiumPrice: '$50' })
    expect(r['GET /api/data'].accepts[0]).toMatchObject({ payTo: A.merchant, price: '$0.001' })
    expect(r['GET /api/rogue'].accepts[0].payTo).toBe(A.attacker)
    expect(r['GET /api/premium'].accepts[0]).toMatchObject({ payTo: A.merchant, price: '$50' })
  })
})
