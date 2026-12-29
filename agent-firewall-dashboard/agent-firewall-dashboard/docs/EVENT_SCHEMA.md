# Firewall policy event schema

Contract between the Soroban policy contract (`firewall-policy`) and this
dashboard. `src/lib/decodeEvent.js` is the only dashboard file that depends
on it. The contract side is `src/events.rs`; both were checked against
stellar-accounts 0.8.0 / soroban-sdk 28.

## `firewall_decision` — emitted on every ALLOWED payment

```
topics: [ Symbol("firewall_decision"), smart_account: Address, context_rule_id: u32 ]
data:   Map {
  destination:      Address,   // who was paid
  amount:           i128,
  asset:            Address,   // SEP-41 token contract
  reason:           Symbol,    // "ok"
  limit_remaining:  i128,      // spend budget left AFTER this payment
  calls_in_window:  u32,       // payments in the rate window incl. this one
}
```

Topics carry the account and rule so RPC can filter by agent without decoding
every event. The data is a Map keyed by field name (the `#[contractevent]`
default), which `scValToNative` turns into a plain object.

## There is no on-chain "deny" event, by design

An earlier draft emitted a deny event and then panicked. A panic reverts the
whole transaction, including events published before it — the contract's test
`event_emitted_before_a_panic_is_discarded` demonstrates this. So denials never
show up in `getEvents`.

What a denial does produce is a **distinct contract error code**, visible when
the transaction is simulated (and in a failed-tx result):

| Code | Meaning |
|------|---------|
| 4101 | NotAllowed — destination not on the allow-list |
| 4102 | OverLimit — would exceed the spend limit for the window |
| 4103 | RateSpike — too many payments in the rate window |
| 4104 | NoAuthenticatedSigner |
| 4105 | UnsupportedContext — not a SEP-41 `transfer` |
| 4106 | InvalidAmount |
| 4110 | HistoryCapacityExceeded |

**In the real payment flow the caller does not see these codes directly.** The
account's `__check_auth` fails, and the caller gets a generic
`Error(Context, InvalidAction)`; the policy's own code appears only in the
diagnostic events (confirmed by the `denial_reaches_the_caller…` integration
test). `policyErrors.js` therefore prefers an inner `Error(Contract, #N)` found
anywhere in the error text, and reports a bare auth error as "rejected" without
inventing a reason. A direct dry-run of `enforce` returns the code at top level.

Because x402 facilitators simulate before submitting, a denied agent payment
typically never reaches the chain at all. The dashboard therefore gets its
"Denied" rows from the **Dry-run** tab: it simulates the policy's `enforce`
for a payment and decodes the error code (`src/lib/policyErrors.js`). Those
rows are tagged "dry-run" in the feed. Limits of this approach:

- A dry-run reads live state but commits nothing, so it never consumes budget.
  A rate spike only shows if real payments already filled the window.
- It tests the policy's decision, not signature validity or rule selection.
- Real denials by an agent in production are visible only to whoever
  simulates (the facilitator). Surfacing those would need the facilitator or
  agent client to report failed `/verify` calls to a service this dashboard reads.

## Golden vectors

`src/lib/__golden__/policy-golden.json` holds real XDR produced by the
contract's own test run (probe arguments, the `get_data` return value, and an
actual `firewall_decision` event). The JS tests encode/decode against it, so a
contract change that breaks the dashboard fails a test. Regenerate after any
change to the contract's types or events:

```bash
cd ../firewall-policy
GOLDEN_OUT=../agent-firewall-dashboard/src/lib/__golden__/policy-golden.json \
  cargo test export_golden_vectors
```
