# Firewall policy: events and errors

Contract between the Soroban policy contract (`firewall-policy`), the token it
guards, and this dashboard. `src/lib/decodeEvent.js` is the only dashboard file
that depends on the on-chain event shape.

## The policy emits no events, by design

- A denial panics inside `__check_auth`, which reverts the transaction
  **including any event emitted before the panic** (the contract's test
  `event_emitted_before_a_panic_is_discarded`). So there can be no deny event.
- x402 facilitators simulate a payment and reject any contract event that is
  not a plain SEP-41 `transfer` (`invalid_exact_stellar_payload_event_not_transfer`).
  An earlier version emitted `firewall_decision` on every allowed payment and
  could not settle through a real facilitator. The contract's tests now assert
  zero events so this cannot regress.

## Allowed payments: the token's `transfer` event

Allowed payments appear as the token's own transfer events, where the sender is
the monitored smart account.

```
topics: [ Symbol("transfer"), from: Address, to: Address, asset: String ]   // 4 topics: Stellar Asset Contract
topics: [ Symbol("transfer"), from: Address, to: Address ]                  // 3 topics: plain SEP-41 token
data:   i128 amount                                                         // or Map { amount: i128, to_muxed_id: ... }
```

`fetchTransferEvents` (`src/lib/sorobanClient.js`) filters on contract = the
token, topic 0 = `transfer`, topic 1 = the smart account, using both topic
shapes. `decodeTransferEvent` turns each into a feed row.

Limits of this source:

- A transfer event does **not** carry the context rule, the remaining budget or
  the call count. The feed shows `-` for the rule. Current budget and call counts
  come from the policy's `get_data` (Policy tab and dry-run panel).
- It lists every outgoing transfer from the account. A transfer the owner signs
  directly with the passkey also appears, since the event does not say which
  rule authorized it.

## Denied payments

A denial produces a **distinct contract error code**:

| Code | Meaning |
|------|---------|
| 4101 | NotAllowed: destination not on the allow-list |
| 4102 | OverLimit: would exceed the spend limit for the window |
| 4103 | RateSpike: too many payments in the rate window |
| 4104 | NoAuthenticatedSigner |
| 4105 | UnsupportedContext: not a SEP-41 `transfer` |
| 4106 | InvalidAmount |
| 4110 | HistoryCapacityExceeded |

Check order is allow-list, then rate, then spend, so when several would fail the
first in that order is reported.

**The caller does not see these codes directly.** The account's `__check_auth`
fails, and the RPC error text is only `HostError: Error(Auth, InvalidAction)`.
The policy's own code appears only in the **diagnostic events** of the
simulation response (`Error(Contract, #41xx)`). `policyErrors.js` prefers an
inner `Error(Contract, #N)` found anywhere in the text and otherwise reports a
bare auth error as "rejected" without inventing a reason. A direct dry-run of
`enforce` returns the code at top level.

Because x402 facilitators simulate before submitting, a denied agent payment
usually never reaches the chain. The dashboard gets its "Denied" rows from the
**Dry-run** tab (it simulates `enforce` and decodes the code) and from importing
the agent's log. Those rows are tagged "dry-run" or "agent" in the feed.

- A dry-run reads live state but commits nothing, so it never consumes budget.
- A rate spike appears in a dry-run only if real payments have already filled
  the window.
- Imported agent logs contain denials only. Paid attempts already come from the
  chain, and setup errors are not payment decisions.
