import { useQuery } from '@tanstack/react-query'
import { useRef } from 'react'
import { fetchTransferEvents, getLatestLedger } from '@/lib/sorobanClient'
import { decodeTransferEvent } from '@/lib/decodeEvent'
import { config, isConfigured } from '@/lib/config'

const LEDGER_LOOKBACK = 17_280 // ~1 day of history on first load (720 ledgers is about an hour)

/**
 * Polls the token contract for transfers out of the smart account and keeps a
 * running, deduplicated, newest-first list in memory. The client-side cache is
 * what lets the dashboard show history beyond Soroban RPC's retention window.
 *
 * These are the payments the account actually made. Every one passed the
 * firewall policy if it went through the agent's rule; a transfer the OWNER
 * signed directly with the passkey also appears here, since transfer events do
 * not say which rule authorized them.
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

      const { events, latestLedger, limit } = await fetchTransferEvents({
        startLedger: lastLedgerRef.current,
        tokenId: config.tokenContractId,
        accountId: config.smartAccountContractId,
      })

      for (const raw of events) {
        const decoded = decodeTransferEvent(raw, { smartAccount: config.smartAccountContractId })
        if (decoded) cacheRef.current.set(decoded.id, decoded)
        lastLedgerRef.current = Math.max(lastLedgerRef.current, raw.ledger + 1)
      }

      // A short page means we have seen everything up to the latest ledger, so
      // the next poll can start after it instead of rescanning the same range.
      if (events.length < limit && latestLedger) {
        lastLedgerRef.current = Math.max(lastLedgerRef.current, latestLedger + 1)
      }

      return Array.from(cacheRef.current.values()).sort((a, b) => b.ledger - a.ledger)
    },
    enabled: isConfigured,
    refetchInterval: config.pollIntervalMs,
    // Keep showing the last good feed while a poll is in flight or fails,
    // rather than flashing a loading state every few seconds.
    placeholderData: (previous) => previous,
  })
}
