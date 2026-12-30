import { beforeAll, describe, expect, it, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk'
import golden from '@/lib/__golden__/policy-golden.json'

// Renders every page with the query cache seeded from REAL contract output
// (the golden vectors), so render paths run against realistic data.
// Rendering is synchronous SSR: no effects run, so nothing touches the network.

const A = golden.addresses
const fromB64 = (s) => xdr.ScVal.fromXDR(s, 'base64')
let pages, addProbe, qc

beforeAll(async () => {
  vi.stubEnv('VITE_SOROBAN_RPC_URL', 'https://rpc.invalid')
  vi.stubEnv('VITE_SMART_ACCOUNT_CONTRACT_ID', A.account)
  vi.stubEnv('VITE_POLICY_CONTRACT_ID', A.policy)
  vi.stubEnv('VITE_TOKEN_CONTRACT_ID', A.token)

  const { normalizePolicyData } = await import('@/lib/policyData')
  const { decodePolicyEvent, decodeTransferEvent } = await import('@/lib/decodeEvent')
  ;({ addProbe } = await import('@/lib/probeLog'))
  pages = {
    ...(await import('./LiveFeed')),
    ...(await import('./NearMisses')),
    ...(await import('./ProbePanel')),
    ...(await import('./PolicyEditor')),
    ...(await import('./SetupPanel')),
  }

  qc = new QueryClient()
  qc.setQueryData(['policy-data'], {
    data: normalizePolicyData(scValToNative(fromB64(golden.getDataAfter250Payment))),
    latestLedger: 5,
  })
  // qc.setQueryData(['policy-feed'], [
  //   decodePolicyEvent({
  //     id: '1', ledger: 1, txHash: 'abc', ledgerClosedAt: '2026-12-15T00:00:00Z',
  //     topic: golden.event.topics.map(fromB64), value: fromB64(golden.event.data),
  //   }),
  // ])
  qc.setQueryData(['policy-feed'], [
    decodeTransferEvent({
      id: '1', ledger: 1, txHash: 'abc', ledgerClosedAt: '2026-12-15T00:00:00Z',
      topic: [
        xdr.ScVal.scvSymbol('transfer'),
        new Address(A.account).toScVal(),
        new Address(A.merchant).toScVal(),
      ],
      value: nativeToScVal(250n, { type: 'i128' }),
    }),
  ])
})

// React SSR separates adjacent text nodes with <!-- --> markers; strip them so
// assertions read like the text a user sees.
const render = (Page) =>
  renderToString(<QueryClientProvider client={qc}><Page /></QueryClientProvider>).replace(/<!-- -->/g, '')

describe('pages render against real contract data', () => {
  it('LiveFeed shows the on-chain allowed payment', () => {
    const html = render(pages.LiveFeed)
    expect(html).toContain('Allowed')
    expect(html).toContain('settled')
    expect(html).toContain('250')
    expect(html).toContain('ledger 1')
  })

  it('PolicyEditor shows current limits and the allow-list', () => {
    const html = render(pages.PolicyEditor)
    expect(html).toContain('Spending limit')
    expect(html).toContain('1000 per 100 ledgers')
    expect(html).toContain('3 payments per 20 ledgers')
    expect(html).toContain(`${A.merchant.slice(0, 6)}…${A.merchant.slice(-4)}`)
  })

  it('ProbePanel shows the policy position computed from on-chain history', () => {
    const html = render(pages.ProbePanel)
    expect(html).toContain('Dry-run a payment')
    expect(html).toContain('Policy position now')
    expect(html).toContain('remaining')
  })

  it('dry-run denials appear in the feed and in near misses', () => {
    addProbe({
      id: 'p1', decision: 'deny', ruleId: 1, destination: A.attacker, amount: '1',
      asset: '', reason: 'not_allowed', label: 'Destination is not on the allow-list',
      limitRemaining: '750', timestamp: new Date(),
    })
    const feed = render(pages.LiveFeed)
    expect(feed).toContain('Denied')
    expect(feed).toContain('dry-run')
    expect(feed).toContain('Destination is not on the allow-list')

    const near = render(pages.NearMisses)
    expect(near).toContain('Denied')
    // the 750-of-1000 allowed payment is NOT a near miss
    expect(near).not.toContain('Allowed')
  })

  it('the agent log can be imported, and its denials render with endpoint and source', async () => {
    const { parseAgentLog } = await import('@/lib/agentLog')
    const { readFileSync } = await import('node:fs')
    const { addProbes } = await import('@/lib/probeLog')
    const sample = readFileSync(new URL('../lib/__golden__/agent-log-sample.jsonl', import.meta.url), 'utf8')
    addProbes(parseAgentLog(sample).rows)

    const html = render(pages.LiveFeed)
    expect(html).toContain('Import agent log')
    expect(html).toContain('/api/rogue')
    expect(html).toContain('agent')
    expect(html).toContain('#4101')
  })

  it('SetupPanel renders the checklist, marking configured steps done', () => {
    const html = render(pages.SetupPanel)
    expect(html).toContain('Deploy the policy contract')
    expect(html).toContain('Install firewall rule')
    expect(html).toContain('Agent public key')
    expect(html).toContain('External')
    expect(html).toContain('Complete steps 1–3 first.') // no smart account connected yet
    expect(html).toContain('✓') // policy + token IDs are configured in this test
  })
})
