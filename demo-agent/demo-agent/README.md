# demo-agent

A small AI-agent stand-in that **pays x402 endpoints from a firewalled Stellar
smart account**. It exists to exercise `firewall-policy` for real: payments that
the policy allows settle on testnet; payments it refuses are denied, logged, and
visible in the dashboard.

```
agent ──GET──▶ seller ──402──▶ agent
agent builds token.transfer(account → payee, amount), signs the account's auth
entry with its Ed25519 key (External signer), re-simulates ──▶ the account runs
its rule's policies here: firewall-policy allows or refuses
agent ──GET + payment──▶ seller ──verify/settle──▶ facilitator ──▶ chain
```

## Why the agent is an External Ed25519 signer

x402 on Stellar invokes `token.transfer(from = <payer>, to, amount)` and asks the
payer to sign **one** auth entry; a facilitator then rebuilds and submits the
transaction. A Delegated (G-address) signer on a smart account needs a second,
nested auth entry, which the x402 client rejects ("unexpected signer(s)
required"). An External Ed25519 signer carries its signature inside the
account's own entry, so it works. `src/signer.js` wires `smart-account-kit`'s
headless signer into the x402 client's `authorizeEntry` hook for contract accounts.

## Run it (testnet)

1. `npm install && cp .env.example .env`
2. Make a throwaway agent key (any Ed25519 secret, e.g. `stellar keys generate agent`
   then `stellar keys show agent`) → `AGENT_SECRET`. `npm run whoami` prints the
   public key to register.
3. Fill the seller section of `.env` (`FACILITATOR_URL`, `SELLER_PAY_TO`,
   `ROGUE_PAY_TO`) and start it: `npm run seller`. In another shell
   `npm run inspect` prints the **asset and payee** the 402 advertises — that asset
   is the token for the policy's rule, that payee goes on the allow-list.
4. In the dashboard's **Setup** tab: deploy the policy, create the smart account,
   set the token, and install the rule with the agent public key from step 2.
   Suggested demo limits: max payments **3**, spending limit just under
   `PREMIUM_PRICE`'s base units, allow-list = `SELLER_PAY_TO` only.
   Put the printed rule id in `AGENT_RULE_ID` and the account in `SMART_ACCOUNT_ID`.
5. **Fund the smart account** with the seller's token (it pays; the facilitator
   pays fees). One way: from a funded G account, call the token's `transfer` to the
   account's C-address.
6. Run scenarios:

| command | expected |
|---|---|
| `npm run agent -- pay` | paid |
| `npm run agent -- burst --count 4` | first 3 paid, 4th **denied: rate_spike** (with max payments = 3) |
| `npm run agent -- rogue` | **denied: not_allowed** |
| `npm run agent -- overspend` | **denied: over_limit** |

   `overspend` needs the premium price to exceed the spending limit **but not the
   account's balance**: the x402 client simulates the transfer before signing, so a
   price above the balance fails there as `insufficient_balance` and never reaches
   the policy.
7. Every attempt is appended to `agent-log.jsonl`. In the dashboard's **Live feed**,
   use **Import agent log** to see the denials (they revert, so the chain has no
   record of them).

## Tests

```bash
npm test     # 22 tests
```

Verified offline:
- **The signer's output is accepted by OpenZeppelin's real contracts.**
  `scripts/make-fixture.mjs` signs an entry with exactly the code path x402 calls;
  `firewall-policy`'s `entry_signed_by_the_js_agent_signer_passes_the_real_check_auth_and_the_policy`
  runs it through the real `__check_auth`, the real Ed25519 verifier contract and the
  policy. (Signing with the wrong digest scheme makes that test fail.) The same bytes
  are pinned here in `test/__golden__/`.
- Error classification uses the x402 package's real exception classes; the error-code
  table is checked against the codes the Rust contract exports.
- Scenario logic, config validation, seller routes and response handling.

**Not verified** (needs a live network, a facilitator, and funds):
- An actual end-to-end payment — `pay.js`'s real x402 round-trip, the seller behind a
  real facilitator, and settlement.
- That the client's re-simulation surfaces the policy's code in the RPC error text.
  The contract tests show it is only in diagnostic events; if the text omits them, a
  denial is logged as `auth_rejected` without a specific reason.
- The Ed25519 verifier address default is copied from the kit's demo env; confirm it.
- If the policy sits idle for ~30 days its storage can be archived; the client then
  reports a RESTORE simulation (classified `restore_needed`) and the entry must be
  restored before payments work again.

Regenerating fixtures after a contract change: see `firewall-policy/README.md`.
