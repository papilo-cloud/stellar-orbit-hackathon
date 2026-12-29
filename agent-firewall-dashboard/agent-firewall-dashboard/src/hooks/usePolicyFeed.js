import { useQuery } from '@tanstack/react-query'
import { useRef } from 'react'
import { fetchPolicyEvents, getLatestLedger } from '@/lib/sorobanClient'
import { decodePolicyEvent } from '@/lib/decodeEvent'
import { config, isConfigured } from '@/lib/config'

const LEDGER_LOOKBACK = 100 // ~roughly a few minutes of history on first load

/**
 * Polls the policy contract for decision events and keeps a running,
 * deduplicated, newest-first list in memory. This client-side cache is
 * what lets the dashboard show history beyond Soroban RPC's retention
 * window — see lib/sorobanClient.js for why there's no backend indexer.
 */
export function usePolicyFeed() {
  const cacheRef = useRef(new Map()) // id -> PolicyDecision
  const lastLedgerRef = useRef(null)

  return useQuery({
    queryKey: ['policy-feed'],
    queryFn: async () => {
      if (lastLedgerRef.current === null) {
        const latest = await getLatestLedger()
        lastLedgerRef.current = Math.max(latest - LEDGER_LOOKBACK, 1)
      }

      const rawEvents = await fetchPolicyEvents({
        startLedger: lastLedgerRef.current,
        contractId: config.policyContractId,
      })

      for (const raw of rawEvents) {
        const decoded = decodePolicyEvent(raw)
        if (decoded) cacheRef.current.set(decoded.id, decoded)
        lastLedgerRef.current = Math.max(
          lastLedgerRef.current,
          raw.ledger + 1
        )
      }

      return Array.from(cacheRef.current.values()).sort(
        (a, b) => b.ledger - a.ledger
      )
    },
    enabled: isConfigured,
    refetchInterval: config.pollIntervalMs,
    // Keep showing the last good feed while a poll is in flight or fails,
    // rather than flashing a loading state every few seconds.
    placeholderData: (previous) => previous,
  })
}
