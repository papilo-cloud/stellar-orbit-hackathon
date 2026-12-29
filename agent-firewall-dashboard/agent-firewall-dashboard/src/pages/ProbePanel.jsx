import { useState } from 'react'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { usePolicyData } from '@/hooks/usePolicyData'
import { getPolicyClient } from '@/lib/policyClientInstance'
import { addProbe } from '@/lib/probeLog'
import { windowStatus } from '@/lib/policyData'
import { DecisionBadge } from '@/components/DecisionBadge'
import { config, isConfigured } from '@/lib/config'

const validAddress = (a) => StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a)

export function ProbePanel() {
  const { data: policy } = usePolicyData()
  const [destination, setDestination] = useState('')
  const [amount, setAmount] = useState('1')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)

  const status = policy ? windowStatus(policy.data, policy.latestLedger) : null

  async function run(dest, amt) {
    setError(null)
    if (!validAddress(dest)) return setError('Destination must be a valid G… or C… address.')
    if (!/^\d+$/.test(String(amt))) return setError('Amount must be a whole number of base units.')
    setBusy(true)
    try {
      const outcome = await getPolicyClient().probePayment({ destination: dest, amount: BigInt(amt) })
      setResult({ ...outcome, destination: dest, amount: String(amt) })
      // Only real verdicts go in the feed; misconfiguration isn't a payment decision.
      if (outcome.decision !== 'error') {
        addProbe({
          id: `probe-${Date.now()}`,
          decision: outcome.decision,
          ruleId: config.agentRuleId,
          destination: dest,
          amount: String(amt),
          asset: '',
          reason: outcome.reason,
          label: outcome.label,
          limitRemaining: status?.remaining ?? '',
          timestamp: new Date(),
        })
      }
    } catch (err) {
      setError(`Couldn't reach the RPC: ${err.message}`)
    } finally {
      setBusy(false)
    }
  }

  const listed = policy?.data.allowList[0] ?? ''
  const scenarios = [
    { label: 'Allow-listed destination', go: () => listed && run(listed, 1), disabled: !listed },
    { label: 'Unlisted destination', go: () => run(Keypair.random().publicKey(), 1), disabled: false },
    {
      label: 'Over the limit',
      go: () => listed && run(listed, BigInt(status.remaining) + 1n),
      disabled: !listed || !status,
    },
  ]

  if (!isConfigured) return <p className="text-sm text-ink-400">Set the contract IDs in .env first.</p>

  return (
    <div className="max-w-2xl space-y-6">
      <section className="rounded border border-ink-700 p-5">
        <h2 className="text-sm font-semibold text-ink-50">Dry-run a payment</h2>
        <p className="mt-1 text-xs text-ink-500">
          Asks the policy contract what it would decide, against live on-chain state. Nothing is submitted
          and nothing is consumed, so a rate spike only appears if real payments already filled the window.
          This tests the policy's decision, not signature validity.
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          {scenarios.map((s) => (
            <button
              key={s.label}
              onClick={s.go}
              disabled={busy || s.disabled}
              className="rounded border border-ink-700 px-3 py-1.5 text-xs text-ink-200 hover:border-ink-500 disabled:opacity-40"
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_9rem_auto]">
          <input
            value={destination}
            onChange={(e) => setDestination(e.target.value.trim())}
            placeholder="Destination G… or C… address"
            className="rounded border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-xs text-ink-50"
          />
          <input
            value={amount}
            onChange={(e) => setAmount(e.target.value.trim())}
            inputMode="numeric"
            placeholder="Amount (base units)"
            className="rounded border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-50"
          />
          <button
            onClick={() => run(destination, amount)}
            disabled={busy}
            className="rounded bg-accent-600 px-4 py-2 text-sm font-medium text-ink-950 disabled:opacity-40"
          >
            {busy ? 'Checking…' : 'Dry-run'}
          </button>
        </div>

        {error && <p className="mt-3 text-xs text-signal-deny">{error}</p>}

        {result && (
          <div className="mt-4 rounded border border-ink-700 bg-ink-900/40 p-4">
            <div className="flex items-center gap-3">
              {result.decision === 'error' ? (
                <span className="rounded border border-ink-500 px-2 py-0.5 text-xs text-ink-200">Not a verdict</span>
              ) : (
                <DecisionBadge decision={result.decision} />
              )}
              <span className="text-sm text-ink-100">{result.label}</span>
            </div>
            {result.code && <p className="mt-2 font-mono text-xs text-ink-500">contract error #{result.code}</p>}
          </div>
        )}
      </section>

      {status && (
        <section className="rounded border border-ink-700 p-5 text-xs text-ink-400">
          <h2 className="text-sm font-semibold text-ink-50">Policy position now</h2>
          <p className="mt-2">
            Spent <span className="text-ink-100">{status.spent}</span> of{' '}
            <span className="text-ink-100">{policy.data.spendingLimit}</span> (remaining{' '}
            <span className="text-ink-100">{status.remaining}</span>) · {status.callsInWindow} of{' '}
            {policy.data.maxCallsPerWindow} payments in the rate window
          </p>
        </section>
      )}
    </div>
  )
}
