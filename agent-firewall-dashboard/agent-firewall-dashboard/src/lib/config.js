// Central place that reads import.meta.env so the rest of the app
// never touches raw env vars. If something required is missing, fail
// loudly at startup instead of silently breaking a screen later.

function required(name) {
  const value = import.meta.env[name]
  if (!value) {
    throw new Error(
      `Missing ${name}. Copy .env.example to .env and fill it in.`
    )
  }
  return value
}

export const config = {
  networkPassphrase:
    (import.meta.env.VITE_STELLAR_NETWORK || 'testnet') === 'mainnet'
      ? 'Public Global Stellar Network ; September 2015'
      : 'Test SDF Network ; September 2015',
  network: import.meta.env.VITE_STELLAR_NETWORK || 'testnet',
  rpcUrl: required('VITE_SOROBAN_RPC_URL'),
  smartAccountContractId: import.meta.env.VITE_SMART_ACCOUNT_CONTRACT_ID || '',
  policyContractId: import.meta.env.VITE_POLICY_CONTRACT_ID || '',
  tokenContractId: import.meta.env.VITE_TOKEN_CONTRACT_ID || '',
  agentRuleId: Number(import.meta.env.VITE_AGENT_RULE_ID ?? 1),
  // Smart Account Kit (only needed to submit policy changes)
  kit: {
    accountWasmHash:
      import.meta.env.VITE_ACCOUNT_WASM_HASH ||
      'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1', // stellar-accounts v0.8.0
    webauthnVerifierAddress: import.meta.env.VITE_WEBAUTHN_VERIFIER_ADDRESS || '',
    // The agent is an External Ed25519 signer, checked by this deployed verifier.
    ed25519VerifierAddress: import.meta.env.VITE_ED25519_VERIFIER_ADDRESS || '',
    relayerUrl: import.meta.env.VITE_RELAYER_URL || '',
    // A dedicated, funded testnet deployer secret. When set, submissions go
    // direct to RPC (forceMethod: 'rpc') instead of through relayerUrl — this
    // sidesteps CORS entirely, since the shared SDF relayer proxy does not
    // allow arbitrary localhost origins in its preflight response (confirmed
    // via browser devtools: OPTIONS -> 403, actual request -> CORS error).
    // Costs real (testnet) XLM from this key instead of being fee-sponsored.
    deployerSecret: import.meta.env.VITE_DEPLOYER_SECRET || '',
  },
  pollIntervalMs: Number(import.meta.env.VITE_POLL_INTERVAL_MS) || 4000,
}

export const isConfigured = Boolean(
  config.smartAccountContractId && config.policyContractId && config.tokenContractId
)
