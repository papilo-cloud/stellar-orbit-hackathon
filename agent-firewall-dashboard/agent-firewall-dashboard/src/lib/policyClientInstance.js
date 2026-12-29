import { config } from './config'
import { server } from './sorobanClient'
import { createPolicyClient } from './policyClient'

// Built lazily: constructing a Contract from an empty ID throws, and the app
// must still render its "contract IDs aren't set" banner before .env is filled.
let instance = null

export function getPolicyClient() {
  if (!instance) {
    instance = createPolicyClient({
      server,
      networkPassphrase: config.networkPassphrase,
      policyContractId: config.policyContractId,
      accountId: config.smartAccountContractId,
      tokenId: config.tokenContractId,
      ruleId: config.agentRuleId,
    })
  }
  return instance
}

export const adminTarget = () => ({
  ruleId: config.agentRuleId,
  token: config.tokenContractId,
  account: config.smartAccountContractId,
})
