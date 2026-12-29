# Agent payment firewall — dashboard

Visibility and control for an x402/MPP agent-payment firewall built on
Stellar's Smart Account framework. Part of a Stellar Hacks: Full Orbit
submission.

## What this is

AI agents pay for things over x402 using a Soroban Smart Account instead
of a raw key. Every payment is routed through a custom policy contract
that enforces spend limits, an allow-list, and rate/anomaly checks
before the Smart Account approves it. This dashboard is the human-facing
window onto that firewall:

- **Live feed** — every payment attempt, allowed or denied, as it happens
- **Policy** — edit spend limits and the destination allow-list by
  signing a transaction from the browser
- **Near misses** — denies, and allows that nearly hit a limit, surfaced
  separately from the plain allow/deny feed

## Architecture

No backend service. The dashboard talks directly to Soroban RPC for
reading contract events, and to a browser wallet (Varial/Freighter) for
signing policy changes. See the full system architecture in the
project's design notes for how this fits with the Smart Account, the
policy contract, and the x402 facilitator.

```
src/
  lib/            RPC client, event decoding, config, wallet wrapper
  hooks/          usePolicyFeed (polling + client-side cache), useWallet
  components/     NavBar, DecisionBadge
  pages/          LiveFeed, PolicyEditor, NearMisses
docs/
  EVENT_SCHEMA.md the on-chain <-> dashboard event contract
```

## Setup

```bash
npm install
cp .env.example .env
# fill in VITE_SMART_ACCOUNT_CONTRACT_ID and VITE_POLICY_CONTRACT_ID
# after deploying the contracts
npm run dev
```

## Tabs

- **Live feed** — allowed payments from on-chain `firewall_decision` events, plus
  denials from dry-runs and from the demo agent's log (**Import agent log**) —
  denied payments revert, so those are the only places they exist
- **Dry-run** — ask the policy what it would decide for a payment
- **Policy** — read current limits/allow-list; change them (validated by
  simulation, then signed by the smart account's passkey)
- **Near misses** — denials and allowed payments that left <10% of the limit
- **Setup** — checklist and form to create/connect the smart account and install
  the agent's firewall rule (a `CallContract(token)` rule with the policy attached and
  the agent as an **External Ed25519 signer** — the only kind that works with x402)

## Tests

```bash
npm test      # 59 tests: encoders vs real contract XDR, event/state decoding,
              # probe wiring against a fake RPC, and render smoke tests
```

## What is and isn't verified

Verified offline: every argument encoding matches the bytes the Rust contract
uses; the real `firewall_decision` event and `get_data` value decode correctly;
a dry-run invokes `enforce`/`get_data`/`set_*` with exactly the expected
arguments; every page renders against real contract data.

NOT verified (needs a live network):
- `simulateTransaction` behaviour against a real RPC — in particular that
  recording-mode simulation of `enforce` doesn't reject `smart_account.require_auth()`,
  and the exact text of real error strings (the decoder matches
  `Error(Contract, #N)`).
- `src/lib/adminSigner.js` — the Smart Account Kit integration (passkey
  connect, `executeAndSubmit`). Written from the kit's documented API; first
  testnet run is its test. The kit's authors describe it as unaudited.
- The Setup tab's `createSmartAccount` / `installFirewallRule` (same kit adapter;
  the install *call shape* is proven against the real OZ account in
  firewall-policy's integration tests, the kit wrapper around it is not).
- Deploying the policy (`firewall-policy/scripts/deploy-policy.sh`, no Stellar CLI here).
- That the first real denial's error text contains the policy's code. The
  contract tests show it is only in diagnostic events; if the RPC omits those
  from the error string, denials fall back to "authorization rejected".

Set `VITE_TOKEN_CONTRACT_ID`, `VITE_AGENT_RULE_ID` and, to submit changes,
`VITE_WEBAUTHN_VERIFIER_ADDRESS` / `VITE_ED25519_VERIFIER_ADDRESS` (see `.env.example`;
the testnet verifier defaults come from the kit's demo env — confirm them).

## Design notes

Dense, data-first, SOC-console aesthetic rather than a generic SaaS
look — this tool's job is to make an ops person trust what it's
reporting, not sell itself. Signal colors (allow/deny) are kept
separate from the UI's neutral palette so they stay unambiguous.
