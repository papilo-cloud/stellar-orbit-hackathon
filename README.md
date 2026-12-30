# Agent Payment Firewall

**Spend-limited, allow-listed, rate-limited payment authority for AI agents that pay over x402, enforced on-chain by a Soroban policy contract.**

Built for **Stellar Hacks: Full Orbit**. Testnet only. **Not audited.**

---

![Live feed: settled payments, agent denials and dry-runs](docs/screenshots/live-feed.jpg)

## What it does

An AI agent that buys API access over [x402](https://developers.stellar.org/docs/build/agentic-payments/x402) needs authority to move money. Giving it an ordinary key means one prompt injection or bug can drain the account.

This project gives the agent a key that is only **one signer on a smart account**, and attaches a **policy contract** to that signer's rule. Every payment the agent authorizes is checked on-chain, inside the account's own authorization check, against:

| Check | Meaning |
|---|---|
| **Allow-list** | The destination must be explicitly permitted. An empty list denies everything (instant "emergency stop"). |
| **Spending limit** | Cumulative spend in a rolling ledger window may not exceed a cap. |
| **Rate limit** | Number of payments in a rolling window may not exceed a cap. This catches a runaway agent making many small payments that each pass the spend check. |

A compromised agent's worst case is bounded: at most the limit per window, to payees you already trust, and it **cannot change its own limits**, because its rule only covers calls to the token and not to the account or the policy.

A **dashboard** lets the owner (passkey-signed) inspect the policy, dry-run "what would the policy decide?", and change limits.

## Who it is for

Developers and teams running autonomous agents that pay for APIs, data or compute with x402 on Stellar, and who want a hard, verifiable spending boundary instead of trusting the agent's own code or prompt.

## What is new

- A **policy contract for OpenZeppelin's Stellar smart accounts** (`stellar-accounts` 0.8) that enforces spend, rate and allow-list rules at `__check_auth` time, which an off-chain wrapper cannot bypass.
- It works with the **real x402 Stellar `exact` flow**: the agent is an *External Ed25519* signer, so x402's single signed auth entry carries the signature (a Delegated signer would need a second entry that the x402 client rejects).
- Findings that cost real debugging time and are documented in [ARCHITECTURE.md](./ARCHITECTURE.md):
  - **x402 facilitators reject any simulated contract event that is not a SEP-41 `transfer`** (`invalid_exact_stellar_payload_event_not_transfer`). So the policy deliberately emits **no events**.
  - A **denied** payment reaches the caller only as a generic `Error(Auth, InvalidAction)`. The policy's own code (`#4101`, `#4102`, `#4103`) is recoverable from the **diagnostic events** of the simulation, and the tooling here decodes it.
  - History is **refused at capacity rather than evicted**, because evicting lets an agent push a large in-window spend out of the window and reset its budget.

---

## Verify on Stellar testnet

All on **Stellar testnet**. Explorer: `https://stellar.expert/explorer/testnet/...`

| Item | ID |
|---|---|
| Smart account | `CBBYGK537YIQTK2XU5E2FOS7MFONLPME5E3DMCP5TYRMCWUF6M5RDJ6V` |
| Token (testnet USDC) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Firewall policy (current) | `CBSKGK46KY5FW6XYLTNW762PYEFHIP7D6FHOSO7AUW6U6CSUTRQQ5C2Q` |
| Agent context rule | `2` |
| Ed25519 verifier | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |
| WebAuthn verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| Agent public key | `GAGDBTUHIVLOEQOK6IXEM5XBVJYNVKFXEX3JAGV3QE6C5RQPUPFE4JHB` |

Transactions:

| What | Hash |
|---|---|
| **x402 payment, settled via a real facilitator, policy enforced** | `6a00d76960503429ff45e5fab500f8c80a17740f396abcef79efbf6e966e714b` |
| x402 payment (first of a burst) | `e3d6073000f37ef13819924aff8d44f737d7e21c0c291daa4479702b1c4197c9` |
| Policy limit changed from the dashboard (passkey-signed admin call) | `d67462c6ef82ccb30ee6ccea4fd8df9f6d297b4ba2625e8c29661036aa44214a` |
| Direct (non-x402) allowed payment, *earlier policy build* | `3edc96601824c00bc9c923919f88bdab5c510487c64397e125a7ac5516318daa` |

Denied payments are refused during simulation, so **nothing is submitted and the chain has no record**. That is by design (a failed transaction reverts its events too). Denials are shown through the agent log and the direct-transfer script's decoded codes.

---

## Status: what is verified, what is not

**Verified live on testnet**

- Allowed payment through the smart account with the policy enforcing (direct and through x402 + facilitator).
- Denials: `4101 NotAllowed`, `4102 OverLimit`, `4103 RateSpike`, with codes recovered from diagnostic events (`scripts/direct-transfer.mjs`).
- x402 scenarios `burst`, `rogue`, `overspend` are denied.
- Admin change of the spending limit from the dashboard with a passkey.

**Tested offline** (`cargo test`, `npm test`): every allow/deny path, window roll-forward, overflow safety, per-account and per-rule state isolation, history-capacity behavior, the real OpenZeppelin `do_check_auth` flow with a real Ed25519 verifier, and cross-language "golden vectors" exported by the contract's own tests.

**Known limitations (honest list)**

- **Unaudited**, including `smart-account-kit`, whose authors also flag it unaudited. Testnet only. Do not use with real funds.
- On the **x402 path**, a denial is reported as `auth_rejected` because the x402 client does not expose the diagnostic events. The exact code (`rate_spike`, `not_allowed`, `over_limit`) is shown by `scripts/direct-transfer.mjs`.
- One monitored rule per dashboard deployment. One token per rule.
- History is capped at 815 entries per window; a full window refuses further payments until entries age out.
- Idle policy storage can be archived after about 30 days and needs a restore.
- Denials leave no on-chain trace by nature; they are surfaced off-chain (dry-run and agent log import).

---

## How to run

### Prerequisites

Rust >= 1.91, Node >= 20, the [Stellar CLI](https://developers.stellar.org/docs/tools/cli), and a funded testnet identity (`stellar keys generate deployer --network testnet --fund`).

### 1. Run the tests (no network, no keys)

```bash
cd firewall-policy && cargo test          # contract + integration tests
cd ../demo-agent && npm install && npm test
cd ../agent-firewall-dashboard && npm install && npm test
```

### 2. Read the verified deployment

Open the transactions above on stellar.expert. The paid x402 transaction shows the smart account's `__check_auth` calling the Ed25519 verifier and the policy's `enforce`, with only a token `transfer` event.

### 3. Try it without deploying anything (fastest path)

The contracts in the table above are already live on Stellar testnet. You can
inspect them with the dashboard in read-only mode: no Rust, Stellar CLI,
funds or keys needed.

```bash
cd agent-firewall-dashboard
npm install
cat > .env <<'EOF'
VITE_STELLAR_NETWORK=testnet
VITE_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
VITE_SMART_ACCOUNT_CONTRACT_ID=CBBYGK537YIQTK2XU5E2FOS7MFONLPME5E3DMCP5TYRMCWUF6M5RDJ6V
VITE_POLICY_CONTRACT_ID=CBSKGK46KY5FW6XYLTNW762PYEFHIP7D6FHOSO7AUW6U6CSUTRQQ5C2Q
VITE_TOKEN_CONTRACT_ID=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
VITE_AGENT_RULE_ID=2
EOF
npm run dev
```

Open the printed local URL. Without connecting a wallet you can:

- **Live feed**: recent payments the smart account settled, read from the
  token's `transfer` events. *(Testnet RPC keeps events for a limited time, so
  older payments may drop off the feed. The transaction hashes above stay
  verifiable on stellar.expert.)*
- **Policy**: the live spending limit, rate limit, allow-list, and how much of
  each is used right now.
- **Dry-run**: ask "what would the policy decide?" for any destination and
  amount. It simulates the real on-chain policy and shows the reason for a
  denial (not allow-listed, over the limit, rate spike) without spending
  anything. Results are stored in your browser only.
- **Import agent log**: load `src/lib/__golden__/agent-log-sample.jsonl` to see
  how the agent's refused payments appear next to on-chain ones.

What needs your own deployment: sending payments (the agent's key is private)
and changing the policy (needs the account owner's passkey). For that, follow
**Full live demo** below.

### 4. Full live demo (your own deployment)

1. **Deploy the policy:** `cd firewall-policy && scripts/deploy-policy.sh <identity> testnet`. Note the printed contract ID.
2. **Dashboard:** `cd agent-firewall-dashboard && cp .env.example .env`, fill the variables below, then `npm run dev`. In **Setup**: create or connect the smart account (passkey), then install the agent rule (agent public key, token, policy, limits, allow-list). Put the printed rule ID in both env files.
3. **Fund** the smart account with XLM and testnet USDC.
4. **Facilitator API key:** generate one at `https://channels.openzeppelin.com/testnet/gen`.
5. **Agent and seller** (`cd demo-agent && cp .env.example .env`, fill it in):

```bash
npm run seller                # terminal 1: x402 seller
npm run inspect               # terminal 2: shows asset / payee / amount the seller asks for
npm run agent -- pay          # paid
npm run agent -- burst --count 4   # first N paid, the rest denied (rate limit)
npm run agent -- rogue        # denied (payee not allow-listed)
npm run agent -- overspend    # denied (price above the spending limit)
```

To see the **exact** denial code without x402:

```bash
TOKEN_CONTRACT_ID=C... FEE_SOURCE_SECRET=S... \
  node --env-file=.env scripts/direct-transfer.mjs <to-address> <amount>
```

Suggested demo values: `PRICE=$0.000001` (10 base units; USDC has 7 decimals), `PREMIUM_PRICE=$1`, spending limit `1000000`, max payments `3`.

If Node's fetch times out on your network, run with `--no-network-family-autoselection --dns-result-order=ipv4first`.

### Environment variables (no secrets in the repo)

**Dashboard `.env`**

| Variable | Purpose |
|---|---|
| `VITE_STELLAR_NETWORK` | `testnet` |
| `VITE_SOROBAN_RPC_URL` | Soroban RPC endpoint |
| `VITE_SMART_ACCOUNT_CONTRACT_ID` | The account being monitored |
| `VITE_POLICY_CONTRACT_ID` | The deployed policy |
| `VITE_TOKEN_CONTRACT_ID` | The token the agent's rule is scoped to |
| `VITE_AGENT_RULE_ID` | The agent's context rule ID |
| `VITE_WEBAUTHN_VERIFIER_ADDRESS` | Needed to submit changes with a passkey |
| `VITE_ED25519_VERIFIER_ADDRESS` | Verifier the agent's key is checked by |
| `VITE_DEPLOYER_SECRET` | Optional: testnet fee payer for admin submissions. **Throwaway key only, it ends up in the browser bundle.** |

**Agent `.env`**

| Variable | Purpose |
|---|---|
| `SMART_ACCOUNT_ID`, `AGENT_SECRET`, `AGENT_RULE_ID`, `ED25519_VERIFIER`, `SELLER_URL` | Required for the agent |
| `FACILITATOR_URL`, `FACILITATOR_API_KEY` | `https://channels.openzeppelin.com/x402/testnet` plus your key |
| `SELLER_PAY_TO`, `ROGUE_PAY_TO`, `PRICE`, `PREMIUM_PRICE`, `PORT` | Seller routes |
| `RPC_URL`, `ACCOUNT_WASM_HASH`, `AGENT_LOG` | Optional overrides |

---

## Repository layout

```text
firewall-policy/            Rust / Soroban: the policy contract (the product) + tests
agent-firewall-dashboard/   React + Vite + Tailwind, no backend
demo-agent/                 Node: x402 agent, demo seller, direct-transfer script
ARCHITECTURE.md             Full design, security model, decisions, verification
```

Full design, enforcement pipeline, error-code table and security model: **[ARCHITECTURE.md](./ARCHITECTURE.md)**.

## Security notes

- The agent key can only sign `token.transfer` under its rule, to allow-listed payees, within the limits. It cannot call the account or the policy's admin functions.
- The facilitator only submits the signed transaction and pays the fee. The signature is bound to the exact invocation, so it cannot redirect funds or change the amount.
- The owner's passkey can change or remove the policy. Protect it.
- Everything here is **unaudited** and for **testnet** use.

## License
MIT, see [LICENSE](./LICENSE)