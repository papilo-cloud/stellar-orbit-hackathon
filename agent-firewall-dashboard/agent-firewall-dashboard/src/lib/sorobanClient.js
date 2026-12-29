import { rpc } from '@stellar/stellar-sdk'
import { config } from './config'

// Single shared RPC server instance for the whole app.
export const server = new rpc.Server(config.rpcUrl, {
  allowHttp: config.rpcUrl.startsWith('http://'),
})

// Soroban RPC only retains events for a limited ledger window (the
// exact retention depends on the RPC provider). For the hackathon demo
// this is enough — we don't need deep history, just the recent feed.
// If you need longer retention, cache events client-side as you poll
// (see useEventCache) instead of standing up a backend indexer.

/**
 * Fetch recent contract events for the policy contract.
 * @param {object} params
 * @param {number} params.startLedger - ledger to start scanning from
 * @param {string} params.contractId - contract whose events to fetch
 */
export async function fetchPolicyEvents({ startLedger, contractId }) {
  const response = await server.getEvents({
    startLedger,
    filters: [
      {
        type: 'contract',
        contractIds: [contractId],
      },
    ],
    limit: 100,
  })

  return response.events ?? []
}

export async function getLatestLedger() {
  const { sequence } = await server.getLatestLedger()
  return sequence
}
