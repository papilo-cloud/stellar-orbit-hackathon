import { describe, expect, it } from 'vitest'
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk'
import { decodeTransferEvent } from './decodeEvent'
import golden from './__golden__/policy-golden.json'
import {
  adminCalls,
  contextRuleScVal,
  structMap,
  signersScVal,
  transferContextScVal,
  addressScVal,
  PROBE_SIGNER,
} from './policyArgs'
import { describeSimulationFailure } from './policyErrors'
import { normalizePolicyData, windowStatus } from './policyData'
import { decodePolicyEvent } from './decodeEvent'
import { createPolicyClient } from './policyClient'
import { firewallParamsScVal, validateFirewallParams, MAX_CALLS_CAP } from './policyParams'

// The cap the dashboard validates against must be the contract's own.
const CONTRACT_CAP = golden.maxHistoryEntries

const A = golden.addresses
const b64 = (v) => v.toXDR('base64')
const fromB64 = (s) => xdr.ScVal.fromXDR(s, 'base64')

// ---------------------------------------------------------------------------
// Everything in `golden` was produced by the Rust contract's own test run.
// ---------------------------------------------------------------------------

describe('argument encoders match the encodings the contract uses', () => {
  it('Context::Contract(transfer)', () => {
    const v = transferContextScVal({ token: A.token, from: A.account, to: A.merchant, amount: 250n })
    expect(b64(v)).toBe(golden.transfer250Context)
  })
  it('Vec<Signer>', () => {
    expect(b64(signersScVal([A.signer]))).toBe(golden.signers)
    expect(PROBE_SIGNER).toBe(A.signer)
  })
  it('ContextRule (CallContract)', () => {
    expect(b64(contextRuleScVal({ id: 1, token: A.token }))).toBe(golden.rule)
  })
  it('Address', () => {
    expect(b64(addressScVal(A.account))).toBe(golden.account)
  })
  it('allow-list Vec<Address>', () => {
    const [list] = adminCalls.setAllowList([A.merchant, A.attacker], { ruleId: 1, token: A.token, account: A.account }).args
    expect(b64(list)).toBe(golden.allowListMerchantAttacker)
  })
})

describe('struct encoding', () => {
  it('orders map keys regardless of the order fields are written in', () => {
    // Soroban rejects unsorted maps; the sort protects against someone adding
    // a field out of order later. (Current call sites happen to be sorted, so
    // only a direct test exercises this.)
    const v = structMap({ zebra: xdr.ScVal.scvU32(1), apple: xdr.ScVal.scvU32(2), mango: xdr.ScVal.scvU32(3) })
    expect(Object.keys(scValToNative(v))).toEqual(['apple', 'mango', 'zebra'])
  })
})

describe('install payload (FirewallParams)', () => {
  const good = {
    allowList: [A.merchant],
    spendingLimit: '1000',
    spendWindowLedgers: 100,
    maxCallsPerWindow: 3,
    rateWindowLedgers: 20,
  }

  it('encodes exactly as the contract does', () => {
    expect(b64(firewallParamsScVal(good))).toBe(golden.firewallParams)
  })

  it('uses the same payment cap as the contract', () => {
    expect(MAX_CALLS_CAP).toBe(CONTRACT_CAP)
  })

  it('accepts the parameters the contract accepts', () => {
    expect(validateFirewallParams(good)).toEqual([])
    expect(validateFirewallParams({ ...good, maxCallsPerWindow: CONTRACT_CAP })).toEqual([])
    expect(validateFirewallParams({ ...good, allowList: [] })).toEqual([]) // empty = deny all; contract allows it
  })

  it.each([
    ['zero limit', { spendingLimit: '0' }],
    ['negative-looking limit', { spendingLimit: '-5' }],
    ['non-numeric limit', { spendingLimit: '1e3' }],
    ['limit above i128', { spendingLimit: (2n ** 127n).toString() }],
    ['zero spend window', { spendWindowLedgers: 0 }],
    ['zero rate window', { rateWindowLedgers: 0 }],
    ['window above u32', { spendWindowLedgers: '4294967296' }],
    ['zero max payments', { maxCallsPerWindow: 0 }],
    ['max payments over the contract cap', { maxCallsPerWindow: CONTRACT_CAP + 1 }],
    ['malformed address', { allowList: ['not-an-address'] }],
    ['duplicate address', { allowList: [A.merchant, A.merchant] }],
  ])('rejects %s', (_name, patch) => {
    expect(validateFirewallParams({ ...good, ...patch }).length).toBeGreaterThan(0)
  })
})

// describe('dashboard decodes the real contract output', () => {
//   it('decodes the actual firewall_decision event', () => {
//     const raw = {
//       id: '0000000001-0000000001',
//       ledger: 1,
//       txHash: 'abc',
//       ledgerClosedAt: '2026-12-15T00:00:00Z',
//       topic: golden.event.topics.map(fromB64),
//       value: fromB64(golden.event.data),
//     }
//     expect(decodePolicyEvent(raw)).toMatchObject({
//       decision: 'allow',
//       smartAccount: A.account,
//       ruleId: 1,
//       destination: A.merchant,
//       amount: '250',
//       asset: A.token,
//       reason: 'ok',
//       limitRemaining: '750',
//       callsInWindow: 1,
//     })
//   })

//   it('ignores events with a different topic', () => {
//     const raw = { topic: [xdr.ScVal.scvSymbol('something_else')], value: xdr.ScVal.scvVoid() }
//     expect(decodePolicyEvent(raw)).toBeNull()
//   })

//   it('normalizes the real get_data return value', () => {
//     const data = normalizePolicyData(scValToNative(fromB64(golden.getDataAfter250Payment)))
//     expect(data).toEqual({
//       allowList: [A.merchant],
//       spendingLimit: '1000',
//       spendWindowLedgers: 100,
//       maxCallsPerWindow: 3,
//       rateWindowLedgers: 20,
//       spendHistory: [{ ledger: expect.any(Number), amount: '250' }],
//       callHistory: [expect.any(Number)],
//     })
//   })
// })
describe('dashboard decodes token transfer events', () => {
  const asset = 'USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
  const addr = (a) => new Address(a).toScVal()
  const amt = (n) => nativeToScVal(n, { type: 'i128' })
  const ev = (topic, value) => ({
    id: '1', ledger: 1, txHash: 'abc', ledgerClosedAt: '2026-12-15T00:00:00Z', topic, value,
  })
  const sym = (s) => xdr.ScVal.scvSymbol(s)

  it('decodes a Stellar Asset Contract transfer (4 topics)', () => {
    const out = decodeTransferEvent(
      ev([sym('transfer'), addr(A.account), addr(A.merchant), xdr.ScVal.scvString(asset)], amt(250n))
    )
    expect(out).toMatchObject({
      decision: 'allow', smartAccount: A.account, destination: A.merchant,
      amount: '250', asset, reason: 'settled',
    })
  })

  it('decodes a plain SEP-41 transfer (3 topics)', () => {
    const out = decodeTransferEvent(ev([sym('transfer'), addr(A.account), addr(A.merchant)], amt(7n)))
    expect(out).toMatchObject({ amount: '7', asset: '' })
  })

  it('reads the amount from a muxed-recipient map', () => {
    const data = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: sym('amount'), val: amt(250n) }),
    ])
    const out = decodeTransferEvent(ev([sym('transfer'), addr(A.account), addr(A.merchant)], data))
    expect(out.amount).toBe('250')
  })

  it('ignores transfers from other senders when a smart account is given', () => {
    const raw = ev([sym('transfer'), addr(A.attacker), addr(A.merchant)], amt(1n))
    expect(decodeTransferEvent(raw, { smartAccount: A.account })).toBeNull()
  })

  it('ignores events with a different topic', () => {
    expect(decodeTransferEvent({ topic: [sym('mint')], value: xdr.ScVal.scvVoid() })).toBeNull()
  })
})

describe('windowStatus uses the contract window rule (live while now - L < window)', () => {
  const data = {
    spendingLimit: '1000',
    spendWindowLedgers: 100,
    maxCallsPerWindow: 3,
    rateWindowLedgers: 20,
    spendHistory: [{ ledger: 10, amount: '250' }],
    callHistory: [10],
  }
  it('inside the window', () => {
    // ledger 25: entry from ledger 10 is 15 old — inside both the 100- and 20-ledger windows
    expect(windowStatus(data, 25)).toEqual({ spent: '250', remaining: '750', callsInWindow: 1, callsRemaining: 2 })
  })
  it('rate entry expires at exactly now - L == window, spend entry still live', () => {
    expect(windowStatus(data, 30)).toMatchObject({ callsInWindow: 0, spent: '250' })
    expect(windowStatus(data, 29)).toMatchObject({ callsInWindow: 1 })
  })
  it('spend entry expires at exactly now - L == window', () => {
    expect(windowStatus(data, 110)).toMatchObject({ spent: '0', remaining: '1000' })
    expect(windowStatus(data, 109)).toMatchObject({ spent: '250' })
  })
  it('remaining never goes negative if the limit was lowered below spend', () => {
    expect(windowStatus({ ...data, spendingLimit: '100' }, 50).remaining).toBe('0')
  })
})

describe('simulation error decoding', () => {
  const real = (n) => `HostError: Error(Contract, #${n})\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error, Error(Contract, #${n})]`
  it.each([
    [4101, 'not_allowed', 'deny'],
    [4102, 'over_limit', 'deny'],
    [4103, 'rate_spike', 'deny'],
    [4110, 'history_full', 'deny'],
    [4100, 'not_installed', 'error'],
    [4108, 'invalid_params', 'error'],
  ])('#%i -> %s (%s)', (code, reason, kind) => {
    expect(describeSimulationFailure(real(code))).toMatchObject({ code, reason, kind })
  })
  it('flags a non-firewall contract error as such', () => {
    expect(describeSimulationFailure(real(3221))).toMatchObject({ code: 3221, reason: 'other_contract_error', kind: 'error' })
  })
  it('real-flow denial: prefers the policy code found in the event log over the generic auth error', () => {
    const wrapped = 'HostError: Error(Context, InvalidAction)\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error, Error(Contract, #4103)]'
    expect(describeSimulationFailure(wrapped)).toMatchObject({ code: 4103, reason: 'rate_spike', kind: 'deny' })
  })
  it('a bare generic auth rejection is still reported as a denial, without inventing a reason', () => {
    expect(describeSimulationFailure('HostError: Error(Context, InvalidAction)')).toMatchObject({ code: null, reason: 'auth_rejected', kind: 'deny' })
    expect(describeSimulationFailure('HostError: Error(Auth, InvalidAction)')).toMatchObject({ reason: 'auth_rejected' })
  })
  it('falls back gracefully on unrecognized text', () => {
    expect(describeSimulationFailure('transaction simulation failed: boom\nmore')).toMatchObject({ code: null, reason: 'unknown', label: expect.stringContaining('boom') })
    expect(describeSimulationFailure(undefined)).toMatchObject({ reason: 'unknown' })
  })
})

// ---------------------------------------------------------------------------
// The client against a fake RPC that records exactly what it was asked to run.
// ---------------------------------------------------------------------------

function fakeServer(respond) {
  const calls = []
  return {
    calls,
    async simulateTransaction(tx) {
      // SDK v17 shape: func.invokeContract is a property holding typed objects.
      const ic = tx.operations[0].func.invokeContract
      calls.push({
        contract: Address.fromScAddress(ic.contractAddress).toString(),
        fn: ic.functionName.toString(),
        args: ic.args.map(b64),
      })
      return respond(calls.at(-1))
    },
  }
}
const simError = (text) => ({ id: '1', latestLedger: 9, events: [], _parsed: true, error: text })
const simOk = (retval) => ({ id: '1', latestLedger: 9, events: [], _parsed: true, result: { retval, auth: [] } })

function clientFor(server) {
  return createPolicyClient({
    server,
    networkPassphrase: 'Test SDF Network ; September 2015',
    policyContractId: A.policy,
    accountId: A.account,
    tokenId: A.token,
    ruleId: 1,
  })
}

describe('probePayment', () => {
  it('invokes policy.enforce with exactly the arguments the contract expects', async () => {
    const server = fakeServer(() => simOk(xdr.ScVal.scvVoid()))
    await clientFor(server).probePayment({ destination: A.merchant, amount: 250n })
    expect(server.calls).toEqual([
      {
        contract: A.policy,
        fn: 'enforce',
        args: [golden.transfer250Context, golden.signers, golden.rule, golden.account],
      },
    ])
  })

  it('reports an allowed payment', async () => {
    const c = clientFor(fakeServer(() => simOk(xdr.ScVal.scvVoid())))
    expect(await c.probePayment({ destination: A.merchant, amount: 1 })).toMatchObject({ decision: 'allow', reason: 'ok' })
  })

  it('reports a policy denial with its reason', async () => {
    const c = clientFor(fakeServer(() => simError('HostError: Error(Contract, #4101)')))
    expect(await c.probePayment({ destination: A.attacker, amount: 1 })).toMatchObject({ decision: 'deny', code: 4101, reason: 'not_allowed' })
  })

  it('does NOT call a misconfiguration a denial', async () => {
    const c = clientFor(fakeServer(() => simError('HostError: Error(Contract, #4100)')))
    expect(await c.probePayment({ destination: A.merchant, amount: 1 })).toMatchObject({ decision: 'error', code: 4100 })
  })

  it('surfaces an archived-state response instead of a false verdict', async () => {
    const c = clientFor(fakeServer(() => ({ ...simOk(xdr.ScVal.scvVoid()), restorePreamble: { transactionData: {}, minResourceFee: '1' } })))
    expect(await c.probePayment({ destination: A.merchant, amount: 1 })).toMatchObject({ decision: 'error', reason: 'restore_needed' })
  })
})

describe('fetchPolicyData / previewAdmin', () => {
  it('reads get_data(rule_id, account) and normalizes it', async () => {
    const server = fakeServer(() => simOk(fromB64(golden.getDataAfter250Payment)))
    const { data, latestLedger } = await clientFor(server).fetchPolicyData()
    expect(server.calls[0]).toMatchObject({ fn: 'get_data', contract: A.policy })
    expect(server.calls[0].args[1]).toBe(golden.account)
    expect(latestLedger).toBe(9)
    expect(data.allowList).toEqual([A.merchant])
    expect(data.spendingLimit).toBe('1000')
  })

  it('throws a typed failure when the policy is not installed', async () => {
    const c = clientFor(fakeServer(() => simError('Error(Contract, #4100)')))
    await expect(c.fetchPolicyData()).rejects.toMatchObject({ failure: { code: 4100 } })
  })

  it('previews an admin call with the encoded arguments and reports rejection', async () => {
    const server = fakeServer(() => simError('Error(Contract, #4108)'))
    const call = adminCalls.setAllowList([A.merchant, A.attacker], { ruleId: 1, token: A.token, account: A.account })
    const res = await clientFor(server).previewAdmin(call)
    expect(server.calls[0]).toEqual({
      contract: A.policy,
      fn: 'set_allow_list',
      args: [golden.allowListMerchantAttacker, golden.rule, golden.account],
    })
    expect(res).toMatchObject({ ok: false, failure: { code: 4108, reason: 'invalid_params' } })
  })
})
