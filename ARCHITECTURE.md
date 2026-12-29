# Agent Payment Firewall: Architecture & Documentation

> **Stellar Hacks: Full Orbit entry.** Spend-limited, allow-listed, rate-limited payment authority for AI agents that pay over x402, enforced **on-chain** by a Soroban policy contract.
>
> Status as of December 2026: contract, dashboard and agent are built and tested offline, **and the core flow has been run on Stellar testnet**: an x402 payment settled through a real facilitator with the policy enforcing inside the smart account, and denials confirmed on-chain. See [§8 Verification](#8-verification) for exactly what is and is not proven, and [§11](#11-limitations-and-roadmap) for open items.

---

## Contents

1. [The problem and the idea](#1-the-problem-and-the-idea)
2. [Goals and non-goals](#2-goals-and-non-goals)
3. [System overview](#3-system-overview)
4. [Components](#4-components)
5. [Key flows](#5-key-flows)
6. [Security model](#6-security-model)
7. [Design decisions](#7-design-decisions)
8. [Verification](#8-verification)
9. [Repository layout and commands](#9-repository-layout-and-commands)
10. [Configuration reference](#10-configuration-reference)
11. [Limitations and roadmap](#11-limitations-and-roadmap)
12. [Glossary](#12-glossary)

---

## 1. The problem and the idea

An AI agent that buys API access over **x402** needs authority to move money. Handing it an ordinary key means one prompt-injection or bug can drain the account.

**The idea:** give the agent a key that is only *one signer on a smart account*, and attach a **policy contract** to that signer's rule. Every payment the agent authorizes is checked on-chain, at the moment the account verifies the signature, against:

| Check | Meaning |
|---|---|
| Allow-list | The destination must be explicitly permitted. Empty list = deny everything. |
| Spending limit | Cumulative spend inside a rolling ledger window may not exceed a cap. |
| Rate limit | Number of payments inside a rolling window may not exceed a cap (catches a runaway agent making many small payments that each pass the spend check). |

A **compromised agent's worst case is bounded**: it can spend at most the limit per window, to payees you already trust, and it **cannot change its own limits**.

A **dashboard** lets the owner see what the agent did, dry-run "what would the policy decide?", and change the limits.

---

## 2. Goals and non-goals

**Goals**

- Enforce spend controls where the agent cannot bypass them (on-chain, inside the account's auth check).
- Work with the real x402 payment flow on Stellar, not a bespoke one, including a real facilitator.
- Make denials *visible*, even though a denied payment leaves no on-chain trace.
- Keep every cross-language assumption (encodings, error codes, signatures) tested against the contract, not asserted.

**Non-goals**

- Not a general-purpose wallet or custodian.
- No backend service: the dashboard talks to Soroban RPC and the owner's passkey only.
- **Not audited** (neither this contract nor `smart-account-kit`, whose authors describe it as unaudited). Testnet only.

---

## 3. System overview

```mermaid
flowchart LR
  subgraph Offchain["Off-chain"]
    Agent["demo-agent<br/>x402 client + Ed25519 signer"]
    Seller["x402 seller<br/>Express"]
    Fac["x402 facilitator<br/>OpenZeppelin Channels (testnet)"]
    Dash["Dashboard<br/>React + Vite, no backend"]
    Direct["direct-transfer script<br/>no x402, shows exact denial codes"]
  end

  subgraph Chain["Stellar testnet"]
    RPC["Soroban RPC"]
    Acct["Smart account<br/>OpenZeppelin stellar-accounts 0.8"]
    Pol["firewall-policy<br/>Soroban contract"]
    Ver["Ed25519 verifier<br/>contract"]
    Tok["SEP-41 token<br/>testnet USDC"]
  end

  Agent -->|"1 GET"| Seller
  Seller -->|"2 402 + requirements"| Agent
  Agent -->|"3 simulate, sign, re-simulate"| RPC
  Agent -->|"4 GET + payment"| Seller
  Seller -->|"5 verify and settle"| Fac
  Fac -->|"6 simulate, check events, submit"| RPC

  Direct -->|"simulate, sign, re-simulate, submit"| RPC

  RPC --- Tok
  Tok -->|"transfer needs from.require_auth"| Acct
  Acct -->|"verify agent signature"| Ver
  Acct -->|"enforce"| Pol

  Dash -->|"read state and token events, simulate reads and dry-runs"| RPC
  Dash -->|"admin calls, passkey-signed"| Acct
```

**Three projects, one contract between them.** The Rust contract is the source of truth; the dashboard and agent consume *golden vectors* the contract's own tests export (see [§8](#8-verification)).

| Project | Language | Role |
|---|---|---|
| `firewall-policy` | Rust / Soroban | The policy contract (the product) |
| `demo-agent` | Node (ESM) | An x402 agent + demo seller + a direct-transfer script that exercise the policy for real |
| `agent-firewall-dashboard` | React / Vite | Observe, dry-run, configure, set up |

---

## 4. Components

### 4.1 The smart account and its rules

An OpenZeppelin `stellar-accounts` **smart account** holds the funds. Authorization is organized into **context rules**; each rule says *which calls* it covers, *which signers* may authorize them, and *which policies* must also pass.

| Rule | Covers | Signers | Policies | Purpose |
|---|---|---|---|---|
| **agent** | `CallContract(token)` | The agent's key as an **External Ed25519** signer (checked by an Ed25519 verifier contract) | `firewall-policy` | The agent's payment authority |
| **admin** | Default (any call) | The owner's passkey (created with the account by `smart-account-kit`) | none | Install and change policy |

Because the agent's rule covers only calls **to the token**, a call to the account itself (for example `execute`, used to change the policy) is not covered. This is why the agent cannot loosen its own limits.

### 4.2 `firewall-policy` (Soroban contract)

Implements OZ's `Policy` trait (`install`, `enforce`, `uninstall`) plus admin and read functions.

| Function | Who can call | What it does |
|---|---|---|
| `install(params, rule, account)` | The account (via `add_context_rule`) | Validates params, stores state. Only on `CallContract` rules. |
| `enforce(context, signers, rule, account)` | The account (via `__check_auth`) | Runs the checks; panics with a distinct error on the first failure. |
| `uninstall(rule, account)` | The account | Removes state. |
| `set_allow_list`, `set_spending_limit`, `set_rate_limit` | The account (as invoker, via `execute`) | Updates one parameter group, re-validates. |
| `get_data(rule_id, account)` | Anyone (read-only) | Returns params and histories. |

#### Enforcement pipeline

```mermaid
flowchart TD
  S["enforce called from the account's __check_auth"] --> A{"authenticated signer present?"}
  A -- no --> E1["4104 NoAuthenticatedSigner"]
  A -- yes --> B{"context is a SEP-41 transfer<br/>with decodable arguments?"}
  B -- no --> E2["4105 UnsupportedContext<br/>or 4106 InvalidAmount"]
  B -- yes --> C{"destination on allow-list?"}
  C -- no --> E3["4101 NotAllowed"]
  C -- yes --> Z{"amount is zero?"}
  Z -- yes --> OK0["return, no state change"]
  Z -- no --> D{"payments in rate window<br/>below the maximum?"}
  D -- no --> E4["4103 RateSpike"]
  D -- yes --> F{"amount within limit minus spent?"}
  F -- no --> E5["4102 OverLimit"]
  F -- yes --> G{"history below capacity?"}
  G -- no --> E6["4110 HistoryCapacityExceeded"]
  G -- yes --> OK["record spend and call<br/>(no event emitted)"]
```

Also: `4100 NotInstalled` if no state exists for the `(account, rule)`; negative amounts are `4106`.

Note the order: **allow-list, then rate, then spend.** When several checks would fail, the first one in this order is the one reported. For example, a too-large payment during a full rate window is reported as `4103`, not `4102`.

#### State

One persistent entry per **(smart account, context rule id)**, so one policy contract can serve many accounts and agents without leaking state between them:

```text
FirewallData {
  params:        FirewallParams
  spend_history: [ { ledger, amount } ]   oldest first
  call_history:  [ ledger ]               oldest first
}
```

| Parameter | Type | Rule |
|---|---|---|
| `allow_list` | `Vec<Address>` | Empty denies everything |
| `spending_limit` | `i128` | Token base units, must be > 0 |
| `spend_window_ledgers` | `u32` | Must be ≥ 1 |
| `max_calls_per_window` | `u32` | 1 … 815 |
| `rate_window_ledgers` | `u32` | Must be ≥ 1 |

- **Base units:** USDC on Stellar has 7 decimals, so `$0.000001` is 10 base units and `$0.001` is 10,000.
- **Windows are in ledgers** (~5 s each: 720 ≈ 1 hour, 17,280 ≈ 1 day). An entry recorded at ledger `L` counts while `now − L < window`.
- **Overflow-safe:** the spend check is `amount > limit − spent`, never `spent + amount`.
- **Storage TTL:** extended by 30 days on every read and write. An idle policy can still be archived and needs a restore.

#### Events: none, by design

The policy emits **no contract events**, neither for allowed nor for denied payments.

- **No deny event:** a panic reverts the transaction *including events emitted before it* (`event_emitted_before_a_panic_is_discarded`).
- **No allow event either:** x402 facilitators simulate the payment and reject any contract event that is not a plain SEP-41 `transfer` (`invalid_exact_stellar_payload_event_not_transfer`). An earlier version of this contract emitted a `firewall_decision` event on every allowed payment; a live x402 run was rejected until it was removed. `allows_listed_payment_records_state_and_emits_no_event` and the integration test pin this, so the event cannot come back unnoticed.

Allowed payments are therefore observable through the **token's own `transfer` events** (sender = the smart account) and the policy's **state** (`get_data`).

#### Error codes

| Code | Name | Meaning |
|---|---|---|
| 4100 | NotInstalled | No policy state for this account/rule |
| 4101 | NotAllowed | Destination not on the allow-list |
| 4102 | OverLimit | Would exceed the spending limit for the window |
| 4103 | RateSpike | Too many payments in the rate window |
| 4104 | NoAuthenticatedSigner | No signer accompanied the authorization |
| 4105 | UnsupportedContext | Not a SEP-41 `transfer` call |
| 4106 | InvalidAmount | Negative amount, or arguments that don't decode |
| 4107 | AlreadyInstalled | `install` called twice for the same account/rule |
| 4108 | InvalidParams | Limits/windows not positive, or rate cap > 815 |
| 4109 | OnlyCallContractAllowed | Policy only attaches to `CallContract` rules |
| 4110 | HistoryCapacityExceeded | History full: refused rather than evicted |

#### How a denial reaches the caller (important)

The RPC's error text for a denied payment is only:

```text
HostError: Error(Auth, InvalidAction)
```

The policy's own code travels in the **diagnostic events** of the simulation response (the failing `enforce` call logs `Error(Contract, #41xx)`). Everything that reports a reason must read the events, not the error string. `eventsToErrorText` in `demo-agent/src/policyErrors.js` does this by scanning each event's XDR for a contract-type error value in the 4100-4110 range; the classifier then maps the code to a reason. Where no events are available the tools report `auth_rejected` and do not invent a reason.

### 4.3 `demo-agent` (Node)

A stand-in for an AI agent, plus a demo x402 seller, so the policy meets real payment traffic.

| Module | Responsibility |
|---|---|
| `signer.js` | An x402 `ClientStellarSigner` for a **contract account**. Wraps `smart-account-kit`'s headless Ed25519 signer inside the client's `authorizeEntry` hook. Refuses account builds whose auth-digest scheme is unknown. |
| `pay.js` | `pay(url)`: GET, handle 402, create/sign the payment, retry. `inspectRequirements(url)` reads the asset/payee/amount a 402 advertises without paying. |
| `agent.js` | Scenarios: `pay`, `burst` (rate spike), `rogue` (unlisted payee), `overspend` (above limit). Pure orchestration; `pay` and `log` are injected. |
| `classify.js` | Maps what the x402 client throws to `paid / denied / error`. Treats the client's wrapped "Stellar simulation failed" message as a policy denial. |
| `log.js` | Append-only JSON-lines log of every attempt. |
| `seller.js` | Express + `@x402/express`: three routes with different payees/prices. Authenticates to the facilitator with a bearer API key. |
| `config.js`, `cli.js` | Env validation and the `seller` / `inspect` / `agent` / `whoami` commands. |
| `policyErrors.js` | Error table, plus `eventsToErrorText` (recovers codes from diagnostic events). Kept in sync with the contract by a test. |
| `rebuild.js` | `withSignedAuth`: attaches signed auth entries to a transaction (used by the direct-transfer script). |
| `scripts/direct-transfer.mjs` | Submits one `token.transfer` through the account with the agent's key and no x402, printing the exact denial code. Proves enforcement independent of x402. |

### 4.4 Dashboard (React + Vite + Tailwind)

No backend. Reads via Soroban RPC; admin writes are signed by the owner's passkey through `smart-account-kit`.

| Tab | Shows / does | Data source |
|---|---|---|
| **Live feed** | Allowed payments, plus denials from dry-runs and imported agent logs | Token `transfer` events from the smart account (**pending, see §11**), local dry-run store, agent-log import |
| **Dry-run** | "What would the policy decide for this payment?" with one-click scenarios | Simulates the policy's `enforce` against live state |
| **Policy** | Current limits and allow-list; change them | `get_data` via simulation; `set_*` via the account |
| **Near misses** | Denials, and allowed payments that left < 10% of the limit | Feed + policy data |
| **Setup** | Checklist: deploy policy, token, account, install the agent's rule | `smart-account-kit` |

Wallet state (the connected passkey account) lives in a **single shared store** (`hooks/useWallet.js`) so the nav bar, Policy tab and Setup tab all see the same connection.

Key modules: `policyArgs.js` (encoders), `policyClient.js` (simulation client, RPC injectable for tests), `policyErrors.js` (error decoding), `policyParams.js` (encoding and pre-flight validation that mirrors the contract), `decodeEvent.js`, `agentLog.js`, `adminSigner.js` (**the only file that touches the kit**).

### 4.5 External dependencies

| Dependency | Version | Used for |
|---|---|---|
| `stellar-accounts` (OpenZeppelin) | 0.8.0 | Smart account, context rules, `Policy` trait, Ed25519 verifier logic |
| `soroban-sdk` | 28 | Contract SDK |
| `smart-account-kit` | 0.11.1 | Passkey account creation, rule management, headless agent signing |
| `@x402/core`, `fetch`, `stellar`, `express` | 2.34.0 | x402 client/server and the Stellar `exact` scheme |
| `@stellar/stellar-sdk` | 17.5 | Shared by the kit and x402 (a single deduplicated copy matters: they exchange typed auth-entry objects) |
| x402 facilitator | OpenZeppelin Channels, testnet | Verifies and settles x402 payments, pays the fee (API key from `channels.openzeppelin.com/testnet/gen`) |
| React 19, Vite 8, React Query, Tailwind 4, Vitest | n/a | Dashboard and tests |

---

## 5. Key flows

### 5.1 Setup: install the agent's rule

```mermaid
sequenceDiagram
  actor Owner
  participant Dash as Dashboard
  participant Kit as smart-account-kit
  participant Acct as Smart account
  participant Pol as firewall-policy

  Owner->>Pol: scripts/deploy-policy.sh (Stellar CLI)
  Owner->>Dash: Setup: create or connect the account (passkey)
  Dash->>Kit: createWallet / connectWallet
  Owner->>Dash: agent public key, limits, allow-list
  Dash->>Kit: rules.add(CallContract(token), External Ed25519 signer, policies)
  Kit->>Acct: add_context_rule (passkey-signed)
  Acct->>Pol: install(params, rule, account)
  Pol-->>Acct: state stored for (account, rule id)
  Dash-->>Owner: rule id, to put in the env files
```

### 5.2 An allowed payment

```mermaid
sequenceDiagram
  participant Agent
  participant Seller
  participant RPC as Soroban RPC
  participant Fac as Facilitator
  participant Acct as Smart account
  participant Ver as Ed25519 verifier
  participant Pol as firewall-policy

  Agent->>Seller: GET /api/data
  Seller-->>Agent: 402 with asset, payee, amount
  Agent->>RPC: simulate token.transfer(account, payee, amount)
  RPC-->>Agent: UNSIGNED auth entry (recording mode, __check_auth not run)
  Agent->>Agent: sign the auth digest with the Ed25519 key
  Agent->>RPC: RE-SIMULATE with the signed entry
  RPC->>Acct: __check_auth
  Acct->>Ver: verify signature
  Acct->>Pol: enforce
  Pol-->>Acct: ok, state updated
  RPC-->>Agent: simulation succeeds
  Agent->>Seller: GET with the payment payload
  Seller->>Fac: verify and settle
  Fac->>RPC: simulate; require only SEP-41 transfer events
  Fac->>RPC: submit transaction, facilitator pays the fee
  Seller-->>Agent: 200 with the settlement tx hash
```

Two properties of Soroban simulation matter here:

- The **first** simulation runs in recording mode and returns an unsigned entry; it does **not** run `__check_auth`, so it can neither show a policy denial nor give correct resource estimates. A denial only appears on the **re-simulation with the signed entry**, which is also what the x402 client does.
- The facilitator's verification rejects any simulated contract event that is not a `transfer`. This is why the policy emits none (see §4.2).

### 5.3 A denied payment

```mermaid
sequenceDiagram
  participant Agent
  participant RPC as Soroban RPC
  participant Acct as Smart account
  participant Pol as firewall-policy

  Agent->>RPC: re-simulate with the signed entry
  RPC->>Acct: __check_auth
  Acct->>Pol: enforce
  Pol--xAcct: panic with 4101 NotAllowed
  Acct--xRPC: authorization failed
  RPC-->>Agent: error "Error(Auth, InvalidAction)" plus diagnostic events
  Agent->>Agent: classify, append to agent-log.jsonl
  Note over Agent,RPC: Nothing is submitted. The chain has no record.
```

The caller sees only the generic `Error(Auth, InvalidAction)`; the policy's code is in the **diagnostic events** (§4.2). `direct-transfer.mjs` reads them and prints the exact reason (`[4101] not_allowed`, `[4102] over_limit`, `[4103] rate_spike`). On the x402 path the client exposes only the error string, so denials there are logged as `auth_rejected` without a specific code.

### 5.4 Changing the policy

```mermaid
sequenceDiagram
  actor Owner
  participant Dash as Dashboard
  participant RPC as Soroban RPC
  participant Kit as smart-account-kit
  participant Acct as Smart account
  participant Pol as firewall-policy

  Owner->>Dash: change a limit or the allow-list
  Dash->>RPC: simulate set_* on the policy (preview)
  RPC-->>Dash: ok, or an error such as 4108 InvalidParams
  Dash->>Kit: executeAndSubmit(policy, set_*, args)
  Kit->>Acct: execute (passkey-signed, admin rule)
  Acct->>Pol: set_* with the account as invoker
  Pol->>Pol: smart_account.require_auth satisfied by the invoker
```

An **emergency stop** needs no new feature: set the allow-list to empty and every payment is denied.

### 5.5 How each signal reaches the dashboard

| Signal | Source | Caveat |
|---|---|---|
| Allowed payments | Token `transfer` events where the sender is the smart account (**pending**, §11) | On-chain, authoritative; shows amount and destination |
| Policy position (spent / remaining / calls) | `get_data` via simulation | Computed with the contract's own window rule |
| "What if" denials | Dry-run: simulate `enforce` | Commits nothing, so it never consumes budget; a rate spike appears only if real payments already filled the window |
| Real denials | Import the agent's log | Only the agent knows; imports **denials only** (paid attempts come from chain data, errors aren't payment decisions) |

---

## 6. Security model

### 6.1 Who can do what

| Actor | Can | Cannot |
|---|---|---|
| **Agent key** | Sign `token.transfer` under the agent rule, to allow-listed payees, within limits | Call any other token function (4105); call the account (not covered by its rule); change the policy; spend outside the allow-list |
| **Compromised agent** | Spend up to `spending_limit` per window, at most `max_calls_per_window` payments, to allow-listed payees | Anything beyond that |
| **Facilitator** | Submit the signed transaction and pay its fee | Redirect funds or change the amount: the signature is bound to the exact invocation |
| **Seller** | Charge up to the limit, to its (allow-listed) payee | Be paid at all unless its address is on the allow-list |
| **Owner passkey** | Everything, including changing or removing the policy | n/a (protect it) |

### 6.2 Invariants and the tests that pin them

| # | Invariant | Test |
|---|---|---|
| 1 | No payment without a signature from a key registered on the agent rule | `payment_signed_by_a_key_the_rule_does_not_know_is_rejected` |
| 2 | Destination must be on the allow-list (also for zero-amount transfers) | allow-list unit + integration tests |
| 3 | Σ spend in the window ≤ limit; exactly-at-limit allowed; no overflow | `over_limit…`, `allows_spend_exactly_at_limit`, `huge_amount_is_denied_not_overflowed` |
| 4 | ≤ `max_calls_per_window` payments, even when each is tiny | `denies_rate_spike_even_when_far_under_spend_limit` |
| 5 | History is **never evicted** to make room | `never_evicts_history_to_make_room` |
| 6 | State is isolated per account and per rule | `state_is_isolated_per_account_and_rule` / `…per_context_rule` |
| 7 | The agent cannot loosen its own policy; nobody can call `set_*` without the account | `agent_cannot_loosen_its_own_policy`, `nobody_can_call_the_policys_admin_functions_directly` |
| 8 | A signature does not carry to a different invocation | `the_js_signature_is_bound_to_the_exact_invocation` |
| 9 | The policy emits **no** contract events (x402 facilitator compatibility) | `allows_listed_payment_records_state_and_emits_no_event`, integration `allowed_payment_moves_funds_and_is_recorded` |

**Fail-closed behaviour:** anything that is not a decodable `transfer(from, to, amount)` is refused; an uninstalled policy refuses; an unknown account build is refused by the agent's signer rather than guessed at.

### 6.3 Trust assumptions

- OpenZeppelin `stellar-accounts` 0.8.0 behaves as documented.
- `smart-account-kit` is used for passkey flows and headless signing; its authors flag it **unaudited**.
- Soroban RPC returns honest reads (the dashboard displays what it is told).
- The x402 facilitator needs only to be *live*; it is not trusted with funds.
- A key used by the dashboard for fee payment (`VITE_DEPLOYER_SECRET`, optional) is bundled into the browser build and must be a throwaway testnet key.

---

## 7. Design decisions

| Decision | Why | Evidence |
|---|---|---|
| **Agent is an External Ed25519 signer, not Delegated** | x402 carries exactly one signed entry (the payer's). A Delegated G-address signer needs a second, nested entry, which the client rejects ("unexpected signer(s) required"). An External signer's signature lives inside the account's own entry. | x402 client source; integration tests use the External design; live x402 payment settled |
| **No contract events at all** | A panic reverts events emitted before it (so no deny event is possible), and x402 facilitators reject any simulated event that is not a SEP-41 `transfer` (so an allow event breaks settlement). | `event_emitted_before_a_panic_is_discarded`; live `invalid_exact_stellar_payload_event_not_transfer` before removal, successful settlement after |
| **Denials are surfaced off-chain** (dry-run + agent log + decoded diagnostic events) | They are the only places a denial exists | §5.5 |
| **Read denial codes from diagnostic events, not the error text** | The RPC error is only `Error(Auth, InvalidAction)`; the code is in the events | Live captures of `#4101`, `#4102`, `#4103` events; `direct-transfer.mjs` |
| **Always re-simulate after signing** | The first (recording-mode) simulation does not run `__check_auth`: it gives no denial and incomplete resources | Live run: submission without re-simulation trapped in `__check_auth`; with it, success |
| **Splice/attach signed entries, don't mutate in place** | Mutating a built `Transaction`'s parsed operation does not change the XDR that is submitted (the unsigned entry went on-chain and trapped) | Live failure and fix; `rebuild.js` |
| **Refuse at history capacity instead of evicting** | An early draft evicted the oldest entry; an agent could spam tiny payments to push a large in-window spend out and reset its budget | Mutation check; `never_evicts_history_to_make_room` |
| **Policy attaches only to `CallContract` rules** | An allow-list needs a fixed token, and it guarantees all summed amounts share units | `install_rejects_default_rule` |
| **One storage entry per (account, rule); extend TTL on access** | Isolation, one read/write per call, no silent archival of a live policy | Isolation mutation check |
| **Checks ordered cheap → expensive** | Fail fast; allow-list before history scans | Pipeline in §4.2 |
| **Admin changes go through the account's `execute`** | The account becomes the invoker, so the policy's `require_auth` is satisfied by the account's own context-rule authorization; the agent's rule doesn't cover it | `admin_can_tighten_the_policy_through_execute`; live limit change via dashboard |
| **Contract is the source of truth; JS tests consume golden vectors** | Encodings, error codes and state shapes can't drift silently between Rust and JS | `export_golden_vectors`; drift checks |
| **Dry-run simulates `enforce` directly** | Evaluates the policy against live state without needing a signature or funds | `policyClient.probePayment` + fake-RPC tests |
| **Shared wallet store in the dashboard** | Per-component state meant connecting in the nav bar did not unlock submission in the Policy tab | Live bug and fix |
| **No backend** | Fewer moving parts to keep alive during judging | n/a |

---

## 8. Verification

### 8.1 Verified offline

| Layer | Method |
|---|---|
| Contract logic | Unit tests: every allow/deny path, window roll-forward, isolation, overflow, no-event guarantee |
| Contract in the real flow | Integration tests against OpenZeppelin's actual `do_check_auth`, `add_context_rule`, `execute`, a real Ed25519 verifier contract and real signatures |
| Rust ↔ JS contract | `export_golden_vectors` writes real XDR (probe arguments, `get_data`, install payload, unsigned entry, error codes, the history cap) that the JS tests consume |
| Agent signing | The JS signer signs an entry; the **real Rust contracts accept it**; signing with the wrong digest scheme is rejected |
| Dashboard | Encoders vs golden bytes, state decoding, probe wiring against a fake RPC, render smoke tests seeded with real contract data, agent-log import |
| Agent | Signer vs pinned fixture, error classification with the real x402 exception classes, scenarios, config, seller routes, payer, error-table sync |

Run `cargo test` and `npm test` in each project for current counts.

**Mutation checks** (deliberately break the code, confirm a test fails): removing the allow-list check; evicting instead of refusing; ignoring the rule id in storage keys; signing with the wrong digest scheme; wrong rule id in the signature; classifying every refusal as an error; swapping a scenario's endpoint; raising the rate cap past the contract's. Two of these *initially survived* because the test derived its expectation from the code under test; both were fixed.

### 8.2 Verified live on Stellar testnet

| What | Evidence |
|---|---|
| Allowed payment through the smart account, policy enforcing inside `__check_auth`, ledger state updated | tx `3edc96601824c00bc9c923919f88bdab5c510487c64397e125a7ac5516318daa` (earlier policy build) |
| **x402 payment settled through a real facilitator** | tx `6a00d76960503429ff45e5fab500f8c80a17740f396abcef79efbf6e966e714b` |
| Second x402 payment (first of a burst) | tx `e3d6073000f37ef13819924aff8d44f737d7e21c0c291daa4479702b1c4197c9` |
| Denial `4101 NotAllowed`, `4102 OverLimit`, `4103 RateSpike` with codes recovered from diagnostic events | `scripts/direct-transfer.mjs` runs |
| x402 `burst`, `rogue`, `overspend` scenarios denied | agent runs (logged as `auth_rejected`) |
| Admin change of the spending limit from the dashboard, passkey-signed | tx `d67462c6ef82ccb30ee6ccea4fd8df9f6d297b4ba2625e8c29661036aa44214a` |
| RPC error text carries no policy code; code is in diagnostic events | captured raw simulation error and events |

### 8.3 Not verified

- **Dashboard Live feed** against the current no-event policy: it is being moved to token `transfer` events (§11) and has not been run against live data.
- **Dashboard Setup flow** (`createWallet`, `rules.add`): written from the kit's documented API; the shape of the install call is proven against the real OZ account, and the rule was installed on testnet, but the Setup tab's end-to-end behaviour should be confirmed before relying on it.
- **Specific denial codes on the x402 path:** the x402 client does not expose diagnostic events, so denials there show as `auth_rejected`.
- Behaviour on **mainnet** or with other facilitators.

### 8.4 Deployment

| Item | ID |
|---|---|
| Smart account | `CBBYGK537YIQTK2XU5E2FOS7MFONLPME5E3DMCP5TYRMCWUF6M5RDJ6V` |
| Token (testnet USDC) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Firewall policy (current, emits no events) | `TODO_NEW_POLICY_CONTRACT_ID` |
| Agent context rule | `TODO_NEW_RULE_ID` |
| Ed25519 verifier | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |
| WebAuthn verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| Agent public key | `GAGDBTUHIVLOEQOK6IXEM5XBVJYNVKFXEX3JAGV3QE6C5RQPUPFE4JHB` |

An earlier policy build (`CBPHSBWVVSHAJXP6SDUML7ERKO5VT2ZNNFPSL2ZSWERP3HYJIXPKCGAG`) emitted a `firewall_decision` event; it is superseded and cannot settle through an x402 facilitator.

---

## 9. Repository layout and commands

```text
firewall-policy/                 Rust, Soroban
  src/lib.rs                     Policy impl, admin fns, enforcement
  src/storage.rs  error.rs       state and error codes
  src/events.rs                  retained only to document why no event is emitted
  src/test.rs                    unit tests
  src/integration.rs             real OZ account integration tests
  src/golden.rs                  exports golden vectors
  test_fixtures/                 JS-signed auth entry, verified by the Rust tests
  scripts/deploy-policy.sh       test, build, deploy, print env line

agent-firewall-dashboard/        React + Vite + Tailwind
  src/pages/                     LiveFeed, ProbePanel, PolicyEditor, NearMisses, SetupPanel
  src/hooks/useWallet.js         shared wallet connection state
  src/lib/                       encoders, clients, decoders, validation, kit adapter
  src/lib/__golden__/            vectors from the contract; sample agent log
  docs/EVENT_SCHEMA.md           error contract (update: policy emits no events)

demo-agent/                      Node (ESM)
  src/                           signer, pay, agent, classify, rebuild, log, seller, cli, config
  scripts/direct-transfer.mjs    one payment through the account, no x402, exact denial codes
  scripts/make-fixture.mjs       signs the entry the Rust tests verify
  scripts/make-sample-log.mjs    produces the dashboard's sample log from the agent's own code
```

| Task | Command |
|---|---|
| Contract tests | `cd firewall-policy && cargo test` (needs Rust ≥ 1.91) |
| Deploy the policy | `firewall-policy/scripts/deploy-policy.sh <identity> testnet` |
| Regenerate vectors | `GOLDEN_OUT=<dash>/src/lib/__golden__/policy-golden.json:<agent>/test/__golden__/policy-golden.json cargo test export_golden_vectors` |
| Regenerate the signed fixture | `cd demo-agent && npm run make-fixture`, then re-run `cargo test` |
| Dashboard | `cd agent-firewall-dashboard && npm install && cp .env.example .env && npm run dev` (`npm test`) |
| Seller / agent | `cd demo-agent && npm run seller` · `npm run inspect` · `npm run agent -- <scenario>` |
| Exact denial code, no x402 | `TOKEN_CONTRACT_ID=C... FEE_SOURCE_SECRET=S... node --env-file=.env scripts/direct-transfer.mjs <to> <amount>` (add `DEBUG_XDR=1` for raw events) |

**End-to-end runbook (condensed):** deploy the policy → in the dashboard's Setup tab create the account and install the agent's rule (limit `1000000`, max payments 3, allow-list = the seller's payee) → fund the account with XLM and USDC → get a facilitator API key → `npm run seller`, `npm run inspect` to confirm asset/payee/amount → `agent pay`, `agent burst --count 4`, `agent rogue`, `agent overspend` → import `agent-log.jsonl` into the Live feed.

| Scenario | Expected |
|---|---|
| `pay` | paid |
| `burst --count 4` | payments up to the rate cap are paid; the rest are denied (`auth_rejected` on the x402 path) |
| `rogue` | denied (payee not allow-listed) |
| `overspend` | denied (price above the spending limit **but not above the balance**, otherwise the x402 client's pre-sign simulation fails first as `insufficient_balance`) |

Order matters: the rate window (about an hour) and the spend window (about a day) are shared by every payment, including ones from `direct-transfer.mjs`, so earlier runs consume allowance for later ones. For a clean demo start with an empty window.

---

## 10. Configuration reference

### Dashboard (`.env`)

| Variable | Purpose |
|---|---|
| `VITE_STELLAR_NETWORK` | `testnet` (default) or `mainnet` |
| `VITE_SOROBAN_RPC_URL` | Soroban RPC endpoint |
| `VITE_SMART_ACCOUNT_CONTRACT_ID` | The account being monitored |
| `VITE_POLICY_CONTRACT_ID` | The deployed firewall policy |
| `VITE_TOKEN_CONTRACT_ID` | The token the agent's rule is scoped to |
| `VITE_AGENT_RULE_ID` | The agent's context rule id (use the id Setup prints) |
| `VITE_POLL_INTERVAL_MS` | Event polling interval (default 4000) |
| `VITE_WEBAUTHN_VERIFIER_ADDRESS` | Needed to submit changes (kit passkey flows) |
| `VITE_ED25519_VERIFIER_ADDRESS` | Verifier the agent's key is checked by |
| `VITE_DEPLOYER_SECRET` | Optional testnet fee payer for admin submissions. Bundled into the browser build: throwaway key only |
| `VITE_ACCOUNT_WASM_HASH`, `VITE_RELAYER_URL` | Optional (defaults to the v0.8.0 account build / no relayer) |

### Agent (`demo-agent/.env`)

| Variable | Purpose |
|---|---|
| `SMART_ACCOUNT_ID`, `AGENT_SECRET`, `AGENT_RULE_ID`, `ED25519_VERIFIER`, `SELLER_URL` | Required for the agent |
| `RPC_URL`, `ACCOUNT_WASM_HASH`, `AGENT_LOG` | Optional overrides |
| `FACILITATOR_URL`, `FACILITATOR_API_KEY` | Seller: facilitator endpoint and bearer key |
| `SELLER_PAY_TO`, `ROGUE_PAY_TO`, `PRICE`, `PREMIUM_PRICE`, `PORT` | Seller routes and prices |

### `direct-transfer.mjs` (extra variables)

| Variable | Purpose |
|---|---|
| `TOKEN_CONTRACT_ID` | The token the rule is scoped to |
| `FEE_SOURCE_SECRET` | A funded classic testnet secret that pays the network fee (the smart account is always the payer) |
| `DEBUG_XDR` | Print raw simulation error and diagnostic events |

---

## 11. Limitations and roadmap

**Known limitations**

- **Unaudited**, testnet only.
- **Dashboard Live feed is not yet on the no-event design.** It was built around an on-chain `firewall_decision` event that no longer exists. It must read the token's `transfer` events (sender = the smart account) instead; the related JS decode tests and golden vector need updating.
- **Denial reasons on the x402 path** are logged as `auth_rejected`: the x402 client does not expose the diagnostic events. Exact codes are available through `direct-transfer.mjs`.
- **Code recovery scans event bytes** for a contract-error value in the 4100-4110 range. It works against real captured events but is a pragmatic decode, not a full XDR parse.
- **Dry-runs don't consume budget**, so a rate-spike demo needs real payments.
- **One monitored rule per dashboard deployment** (selected by env).
- **One token per rule**: by design, but multi-token agents need one rule per token.
- **History cap of 815** per window: an agent that fills it is refused until entries age out.
- **Idle policies can be archived** (~30 days) and need a restore.
- **Shared windows:** every payment under a rule, from any path, counts against the same rate and spend windows.

**Roadmap**

1. Move the Live feed to token `transfer` events and update its tests and the golden vector.
2. Surface the agent's denials live (agent reporting to a small service) instead of file import, and recover specific codes on the x402 path.
3. Multi-agent view (several rules, one dashboard).
4. Per-destination caps (allow-list as a map to limits), time-of-day windows.
5. One-click "pause agent" and alerting on near-misses.
6. Independent review of the policy before any mainnet use.

---

## 12. Glossary

| Term | Meaning |
|---|---|
| **x402** | HTTP 402-based payment protocol; here, the Stellar `exact` scheme where the client signs a token transfer and a facilitator settles it |
| **Facilitator** | Service that verifies and submits x402 payments and pays the fee. It rejects simulated events other than a SEP-41 `transfer` |
| **SEP-41** | Stellar's fungible-token contract interface (`transfer(from, to, amount)`) |
| **Smart account** | A contract account whose authorization logic is code (here, OpenZeppelin's) |
| **Context rule** | Part of a smart account: which calls it covers, which signers may authorize, which policies must pass |
| **Policy** | A contract attached to a rule that can refuse an authorization |
| **External signer** | A signer verified by a separate verifier contract (here Ed25519); its signature is carried inside the account's own auth entry |
| **Delegated signer** | A signer that is another address which must authorize separately (needs its own entry) |
| **Auth entry** | A Soroban authorization record: who authorized which invocation, with a signature |
| **`__check_auth`** | The account's hook the host calls to validate an authorization |
| **Recording-mode simulation** | The first simulation of a transaction: it returns unsigned auth entries and does not run `__check_auth` |
| **Diagnostic events** | Debug-level events returned by simulation, including inner error codes such as `Error(Contract, #4102)` |
| **Golden vectors** | Real encodings exported by the contract's tests and consumed by the JS tests |
| **Ledger** | Stellar's block; ~5 seconds. Policy windows are measured in ledgers |
| **Base units** | Smallest token unit; USDC on Stellar has 7 decimals |
