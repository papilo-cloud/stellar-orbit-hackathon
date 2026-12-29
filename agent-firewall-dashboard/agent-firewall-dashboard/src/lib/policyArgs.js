import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk'

// Encoders for the arguments of the policy contract's functions. Pure (no
// network, no config) so they can be checked byte-for-byte against the XDR the
// Rust side exports (src/lib/__golden__/policy-golden.json).
//
// Encoding rules these follow (Soroban `#[contracttype]`):
//   struct            -> ScMap with Symbol keys, sorted by key
//   enum variant      -> ScVec [Symbol(variant), ...payload]
//   Option::None      -> ScVoid

/** Placeholder authenticated signer for dry-runs. The policy only checks that
 *  the signer list is non-empty; it does not verify who the signer is. */
export const PROBE_SIGNER = 'GDFJHLAXAUMHA4OWPOB4P7YO72AQR2HMIUYFOXLXE2DZGM633K7HZDQP'

const sym = (s) => xdr.ScVal.scvSymbol(s)
const variant = (name, ...payload) => xdr.ScVal.scvVec([sym(name), ...payload])

export function structMap(fields) {
  const sorted = Object.keys(fields).sort()
  return xdr.ScVal.scvMap(
    sorted.map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] }))
  )
}

export const addressScVal = (a) => new Address(a).toScVal()
export const u32ScVal = (n) => xdr.ScVal.scvU32(Number(n))
export const i128ScVal = (n) => nativeToScVal(BigInt(n), { type: 'i128' })
const vecOf = (items) => xdr.ScVal.scvVec(items)

/** soroban_sdk::auth::Context::Contract for a SEP-41 transfer(from, to, amount). */
export function transferContextScVal({ token, from, to, amount }) {
  return variant(
    'Contract',
    structMap({
      args: vecOf([addressScVal(from), addressScVal(to), i128ScVal(amount)]),
      contract: addressScVal(token),
      fn_name: sym('transfer'),
    })
  )
}

/** Vec<Signer> of Delegated(G-address) signers. */
export function signersScVal(addresses) {
  return vecOf(addresses.map((a) => variant('Delegated', addressScVal(a))))
}

/** ContextRule for a CallContract(token) rule.
 *  The policy only reads `id` from it, so the signer/policy lists are sent
 *  empty — enough for dry-runs and admin calls, NOT a faithful copy of the
 *  on-chain rule. */
export function contextRuleScVal({ id, token, name = 'agent' }) {
  return structMap({
    context_type: variant('CallContract', addressScVal(token)),
    id: u32ScVal(id),
    name: xdr.ScVal.scvString(name),
    policies: vecOf([]),
    policy_ids: vecOf([]),
    signer_ids: vecOf([]),
    signers: vecOf([]),
    valid_until: xdr.ScVal.scvVoid(),
  })
}

export const addressVecScVal = (addresses) => vecOf(addresses.map(addressScVal))

// ---- admin calls (all end with (context_rule, smart_account)) --------------

/** @typedef {{ruleId:number, token:string, account:string}} Target */

const tail = ({ ruleId, token, account }) => [
  contextRuleScVal({ id: ruleId, token }),
  addressScVal(account),
]

export const adminCalls = {
  setAllowList: (allowList, t) => ({
    method: 'set_allow_list',
    args: [addressVecScVal(allowList), ...tail(t)],
  }),
  setSpendingLimit: (limit, windowLedgers, t) => ({
    method: 'set_spending_limit',
    args: [i128ScVal(limit), u32ScVal(windowLedgers), ...tail(t)],
  }),
  setRateLimit: (maxCalls, windowLedgers, t) => ({
    method: 'set_rate_limit',
    args: [u32ScVal(maxCalls), u32ScVal(windowLedgers), ...tail(t)],
  }),
}
