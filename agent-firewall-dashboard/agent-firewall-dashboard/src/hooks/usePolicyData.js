import { useQuery } from '@tanstack/react-query'
import { getPolicyClient } from '@/lib/policyClientInstance'
import { config, isConfigured } from '@/lib/config'

/** Current policy parameters + histories, read via simulation (no wallet needed). */
export function usePolicyData() {
  return useQuery({
    queryKey: ['policy-data'],
    queryFn: () => getPolicyClient().fetchPolicyData(),
    enabled: isConfigured,
    refetchInterval: config.pollIntervalMs * 2,
    retry: 0,
  })
}
