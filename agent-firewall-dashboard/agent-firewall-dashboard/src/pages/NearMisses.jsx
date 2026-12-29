import { useCombinedFeed } from '@/hooks/useCombinedFeed'
import { usePolicyData } from '@/hooks/usePolicyData'
import { DecisionBadge } from '@/components/DecisionBadge'

// A near miss is a denial (dry-run), or an ALLOWED payment that left under
// 10% of the spending limit. On-chain events exist only for allowed payments,
// so margin-to-limit is the signal the chain itself can give.

const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—')

export function NearMisses() {
  const { rows, isLoading } = useCombinedFeed()
  const { data: policy } = usePolicyData()

  if (isLoading && !rows.length) return <p className="text-sm text-ink-400">Loading…</p>

  const limit = policy ? BigInt(policy.data.spendingLimit) : null
  const isNearMiss = (d) => {
    if (d.decision === 'deny') return true
    if (limit === null || d.limitRemaining === '' || d.limitRemaining == null) return false
    const remaining = BigInt(d.limitRemaining)
    return remaining * 10n < limit
  }

  const flagged = rows.filter(isNearMiss)

  if (!flagged.length) {
    return (
      <div className="rounded border border-dashed border-ink-700 p-10 text-center">
        <p className="text-sm text-ink-300">No near misses yet.</p>
        <p className="mt-1 text-xs text-ink-500">
          Dry-run denials, and allowed payments that left under 10% of the limit, show up here.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      {flagged.map((d) => (
        <div key={d.id} className="flex items-center justify-between rounded border border-ink-700 bg-ink-900/40 px-4 py-3">
          <div className="flex items-center gap-3">
            <DecisionBadge decision={d.decision} />
            <span className="text-xs text-ink-200">{d.ruleId != null ? `rule #${d.ruleId}` : ''}</span>
            <span className="text-xs text-ink-500">→</span>
            <span className="font-mono text-xs text-ink-200">{d.endpoint ?? short(d.destination)}</span>
            {d.isProbe && <span className="text-xs text-ink-500">{d.source ?? 'dry-run'}</span>}
          </div>
          <div className="flex items-center gap-4 text-xs">
            <span className="text-ink-400">{d.isProbe ? d.label : d.reason}</span>
            {d.limitRemaining !== '' && d.limitRemaining != null && (
              <span className="text-ink-500">remaining: <span className="text-ink-200">{d.limitRemaining}</span></span>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
