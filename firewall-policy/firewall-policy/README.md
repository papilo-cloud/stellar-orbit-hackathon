# firewall-policy

Agent payment firewall: a Soroban **Policy** for OpenZeppelin Stellar Smart
Accounts (`stellar-accounts` 0.8.0, `soroban-sdk` 28). Attach it to a
`CallContract(<token>)` context rule and every SEP-41 `transfer` an agent
authorizes through that rule must pass, in order:

1. an authenticated signer is present
2. destination is on the allow-list
3. payment count is within the rate window (anomaly check)
4. cumulative spend is within the spend window

Failure panics with a distinct error code (4100-4110, see `src/error.rs`).
Allowed payments emit `firewall_decision` (see the dashboard's
`docs/EVENT_SCHEMA.md`). Denials leave no event: they revert.

## Run the tests

```bash
cargo test      # 41 tests; needs Rust >= 1.91 (soroban-sdk MSRV)
```

## Deploy

```bash
scripts/deploy-policy.sh <stellar-cli-identity> [testnet]
```
Runs the tests, builds, deploys, and prints `VITE_POLICY_CONTRACT_ID=...` for
the dashboard. The rule that attaches the policy to a smart account is then
installed from the dashboard's **Setup** tab.

## Status

Verified (`cargo test`, 41 tests):
- Unit tests of every allow/deny path, window roll-forward, per-account and
  per-rule storage isolation, overflow, and refuse-don't-evict at capacity;
  mutation-checked.
- **Integration against OpenZeppelin's real smart account** (`src/integration.rs`):
  the policy installs through the real `add_context_rule`; payments authorized
  through the real `__check_auth` are allowed/blocked and funds move (or don't)
  accordingly; an admin can change the policy via the account's `execute`; and
  **the agent cannot loosen its own policy** (its rule doesn't cover calls to
  the account), nor can anyone call the admin functions without the account's
  authorization.
- A denied payment reaches the caller only as a generic
  `Error(Context, InvalidAction)`; the policy's code (e.g. 4101) is in the
  diagnostic events. Consumers must read those.

NOT verified: the WASM build and deployment (`scripts/deploy-policy.sh` is
untested: no Stellar CLI here), and an end-to-end run with a real x402
facilitator. In particular confirm x402 on Stellar reaches the policy as a
plain SEP-41 `transfer(from, to, amount)` — `parse_transfer` denies anything
else (error 4105), including a muxed destination.

## Golden vectors and fixtures

`src/golden.rs` exports real XDR (probe arguments, `get_data` value, the
`firewall_decision` event, the install payload, the unsigned transfer entry, and
the contract's error codes) for the dashboard's and agent's tests:

```bash
GOLDEN_OUT=../agent-firewall-dashboard/src/lib/__golden__/policy-golden.json:../demo-agent/test/__golden__/policy-golden.json \
  cargo test export_golden_vectors      # ':'-separated list of output paths
```

`test_fixtures/js-signed-transfer-entry.b64` is an auth entry signed by the JS
agent's signer (`demo-agent/scripts/make-fixture.mjs`). The integration tests run it
through OpenZeppelin's real `__check_auth`, a real Ed25519 verifier contract and this
policy — so the agent's signing is checked by the contracts, not by an assumption.
Regenerate after changing the contract's types or anything that affects the entry:

```bash
cargo test export_golden_vectors   # (with GOLDEN_OUT as above)
cd ../demo-agent && npm run make-fixture && cd ../firewall-policy && cargo test
```

The agent must be an **External Ed25519** signer (not Delegated) to work with x402;
see `demo-agent/README.md`.
