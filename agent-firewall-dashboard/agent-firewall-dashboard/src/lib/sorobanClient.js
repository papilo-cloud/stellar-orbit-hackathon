import { Address, rpc, xdr } from '@stellar/stellar-sdk'
import { config } from './config'

// Single shared RPC server instance for the whole app.
export const server = new rpc.Server(config.rpcUrl, {
  allowHttp: config.rpcUrl.startsWith('http://'),
})

// Soroban RPC only retains events for a limited ledger window (depends on the
// provider). That is enough for the recent feed; usePolicyFeed keeps a
// client-side cache as it polls instead of standing up a backend indexer.

const PAGE_LIMIT = 100
const symbol = (s) => xdr.ScVal.scvSymbol(s).toXDR('base64')

/**
 * Fetch recent `transfer` events emitted by the token where the sender is the
 * smart account. Two topic patterns cover both event shapes: 3 topics for a
 * plain SEP-41 token and 4 for a Stellar Asset Contract (extra asset-name topic).
 *
 * @param {object} params
 * @param {number} params.startLedger
 * @param {string} params.tokenId      the token contract the agent's rule is scoped to
 * @param {string} params.accountId    the smart account (transfer `from`)
 * @returns {Promise<{ events: object[], latestLedger: number | null, limit: number }>}
 */
export async function fetchTransferEvents({ startLedger, tokenId, accountId }) {
  const from = new Address(accountId).toScVal().toXDR('base64')
  const filters = [
    {
      type: 'contract',
      contractIds: [tokenId],
      topics: [
        [symbol('transfer'), from, '*'],
        [symbol('transfer'), from, '*', '*'],
      ],
    },
  ]
  const query = (start) => server.getEvents({ startLedger: start, filters, limit: PAGE_LIMIT })

  let response
  try {
    response = await query(startLedger)
  } catch (err) {
    // If startLedger is older than the RPC retains, the error names the valid
    // range ("... ledger range: 123 - 456"). Retry from its oldest ledger.
    const m = /ledger range:\s*(\d+)\s*-\s*(\d+)/.exec(String(err?.message ?? err))
    if (!m) throw err
    response = await query(Number(m[1]))
  }

  return {
    events: response.events ?? [],
    latestLedger: response.latestLedger ?? null,
    limit: PAGE_LIMIT,
  }
}

export async function getLatestLedger() {
  const { sequence } = await server.getLatestLedger()
  return sequence
}
