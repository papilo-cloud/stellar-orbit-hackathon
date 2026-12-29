import { useMemo } from 'react'
import { usePolicyFeed } from './usePolicyFeed'
import { useProbeLog } from '@/lib/probeLog'

/** On-chain allowed payments + locally recorded dry-runs (which include denials). */
export function useCombinedFeed() {
  const chain = usePolicyFeed()
  const probes = useProbeLog()
  const rows = useMemo(
    () => [...probes.map((p) => ({ ...p, isProbe: true })), ...(chain.data ?? [])],
    [probes, chain.data]
  )
  return { rows, isLoading: chain.isLoading, isError: chain.isError, error: chain.error }
}
