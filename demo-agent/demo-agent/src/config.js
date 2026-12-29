import { Networks, StrKey } from '@stellar/stellar-sdk'
import { ACCOUNT_WASM_HASH_V0_8_0 } from './signer.js'

const need = (env, keys) => {
  const missing = keys.filter((k) => !env[k])
  if (missing.length) throw new Error(`Missing env: ${missing.join(', ')} (see .env.example)`)
}
const check = (ok, msg) => {
  if (!ok) throw new Error(msg)
}

/** Agent-side config. */
export function loadAgentConfig(env = process.env) {
  need(env, ['SMART_ACCOUNT_ID', 'AGENT_SECRET', 'ED25519_VERIFIER', 'SELLER_URL'])
  check(StrKey.isValidContract(env.SMART_ACCOUNT_ID), 'SMART_ACCOUNT_ID must be a contract address (C…)')
  check(StrKey.isValidContract(env.ED25519_VERIFIER), 'ED25519_VERIFIER must be a contract address (C…)')
  check(StrKey.isValidEd25519SecretSeed(env.AGENT_SECRET), 'AGENT_SECRET must be a Stellar secret seed (S…)')
  // Rule 0 is normally the account's own default (owner) rule, so the agent's
  // rule is usually 1 — but use whatever id the dashboard's Setup tab printed.
  const ruleId = Number(env.AGENT_RULE_ID ?? 1)
  check(Number.isInteger(ruleId) && ruleId >= 0, 'AGENT_RULE_ID must be a non-negative integer')
  check(/^https?:\/\//.test(env.SELLER_URL), 'SELLER_URL must be an http(s) URL')

  return {
    accountId: env.SMART_ACCOUNT_ID,
    agentSecret: env.AGENT_SECRET,
    verifierAddress: env.ED25519_VERIFIER,
    ruleId,
    accountWasmHash: env.ACCOUNT_WASM_HASH || ACCOUNT_WASM_HASH_V0_8_0,
    rpcUrl: env.RPC_URL || 'https://soroban-testnet.stellar.org',
    networkPassphrase: Networks.TESTNET,
    sellerUrl: env.SELLER_URL.replace(/\/$/, ''),
    logPath: env.AGENT_LOG || 'agent-log.jsonl',
  }
}

/** Seller-side config. */
export function loadSellerConfig(env = process.env) {
  need(env, ['SELLER_PAY_TO', 'ROGUE_PAY_TO', 'FACILITATOR_URL'])
  for (const k of ['SELLER_PAY_TO', 'ROGUE_PAY_TO']) {
    check(
      StrKey.isValidEd25519PublicKey(env[k]) || StrKey.isValidContract(env[k]),
      `${k} must be a Stellar address`
    )
  }
  check(env.SELLER_PAY_TO !== env.ROGUE_PAY_TO, 'ROGUE_PAY_TO must differ from SELLER_PAY_TO (it is the NOT-allow-listed seller)')
  return {
    port: Number(env.PORT || 4021),
    network: 'stellar:testnet',
    facilitatorUrl: env.FACILITATOR_URL,
    facilitatorApiKey: env.FACILITATOR_API_KEY || '',
    payTo: env.SELLER_PAY_TO,
    roguePayTo: env.ROGUE_PAY_TO,
    price: env.PRICE || '$0.001',
    premiumPrice: env.PREMIUM_PRICE || '$5',
  }
}
