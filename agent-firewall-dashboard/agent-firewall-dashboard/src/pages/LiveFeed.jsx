import { useState } from 'react'
import { useCombinedFeed } from '@/hooks/useCombinedFeed'
import { DecisionBadge } from '@/components/DecisionBadge'
import { parseAgentLog } from '@/lib/agentLog'
import { addProbes } from '@/lib/probeLog'

const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—')

function ImportAgentLog() {
  const [note, setNote] = useState(null)

  async function onImport(e) {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-importing the same file
    if (!file) return
    const { rows, paid, errors, skipped } = parseAgentLog(await file.text())
    const added = addProbes(rows)
    setNote(
      `Imported ${added} denial${added === 1 ? '' : 's'} (${rows.length - added} already shown). ` +
        `${paid} paid attempt${paid === 1 ? '' : 's'} appear from on-chain events; ` +
        `${errors} setup error${errors === 1 ? '' : 's'} and ${skipped} unreadable line${skipped === 1 ? '' : 's'} not shown.`
    )
  }

  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-xs">
      <p className="text-ink-500">{note ?? 'Denied payments revert, so only the agent knows about them.'}</p>
      <label className="cursor-pointer rounded border border-ink-700 px-3 py-1.5 text-ink-300 hover:border-ink-500">
        Import agent log
        <input type="file" accept=".jsonl,.log,.txt,application/json" className="hidden" onChange={onImport} />
      </label>
    </div>
  )
}

export function LiveFeed() {
  const { rows, isLoading, isError, error } = useCombinedFeed()

  let body
  if (isLoading && !rows.length) {
    body = <p className="text-sm text-ink-400">Loading recent decisions…</p>
  } else if (isError && !rows.length) {
    body = <p className="text-sm text-signal-deny">Couldn't reach the policy contract: {error.message}</p>
  } else if (!rows.length) {
    body = (
      <div className="rounded border border-dashed border-ink-700 p-10 text-center">
        <p className="text-sm text-ink-300">No payment decisions yet.</p>
        <p className="mt-1 text-xs text-ink-500">
          Allowed payments appear here as they settle on-chain. Denied payments revert and leave no on-chain
          trace — run a dry-run, or import the agent's log, to see them.
        </p>
      </div>
    )
  } else {
    body = (
      <div className="overflow-hidden rounded border border-ink-700">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-ink-700 bg-ink-900 text-xs uppercase tracking-wide text-ink-500">
            <tr>
              <th className="px-4 py-2 font-medium">Decision</th>
              <th className="px-4 py-2 font-medium">Agent rule</th>
              <th className="px-4 py-2 font-medium">Destination</th>
              <th className="px-4 py-2 font-medium">Amount</th>
              <th className="px-4 py-2 font-medium">Reason</th>
              <th className="px-4 py-2 font-medium">Source</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-800">
            {rows.map((d) => (
              <tr key={d.id} className="hover:bg-ink-900/50">
                <td className="px-4 py-2.5"><DecisionBadge decision={d.decision} /></td>
                <td className="px-4 py-2.5 text-ink-200">{d.ruleId != null ? `rule #${d.ruleId}` : '—'}</td>
                <td className="px-4 py-2.5 font-mono text-xs text-ink-200" title={d.destination}>
                  {d.endpoint ?? short(d.destination)}
                </td>
                <td className="px-4 py-2.5 text-ink-100">
                  {d.amount || '—'} {d.asset && <span className="text-ink-500">{d.asset.slice(0, 4)}</span>}
                </td>
                <td className="px-4 py-2.5 text-ink-400">
                  {d.isProbe ? d.label : d.reason}
                  {d.code ? <span className="ml-1 text-ink-500">#{d.code}</span> : null}
                </td>
                <td className="px-4 py-2.5 text-xs text-ink-500">{d.isProbe ? d.source ?? 'dry-run' : `ledger ${d.ledger}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  return (
    <div>
      <ImportAgentLog />
      {body}
    </div>
  )
}
