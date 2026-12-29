import { useState } from 'react'
import { StrKey } from '@stellar/stellar-sdk'
import { useWallet } from '@/hooks/useWallet'
import { usePolicyData } from '@/hooks/usePolicyData'
import { getPolicyClient, adminTarget } from '@/lib/policyClientInstance'
import { adminCalls } from '@/lib/policyArgs'
import { submitAdminCall } from '@/lib/adminSigner'
import { config, isConfigured } from '@/lib/config'

const validAddress = (a) => StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a)
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`

const inputCls =
  'mt-1 w-full rounded border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-50'
const btnCls =
  'rounded bg-accent-600 px-4 py-2 text-sm font-medium text-ink-950 disabled:opacity-30'

export function PolicyEditor() {
  const { publicKey: connected } = useWallet()
  const { data: policy, isLoading, error, refetch } = usePolicyData()
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)

  const [limit, setLimit] = useState('')
  const [spendWindow, setSpendWindow] = useState('')
  const [maxCalls, setMaxCalls] = useState('')
  const [rateWindow, setRateWindow] = useState('')
  const [newDest, setNewDest] = useState('')

  if (!isConfigured) return <p className="text-sm text-ink-400">Set the contract IDs in .env first.</p>
  if (isLoading) return <p className="text-sm text-ink-400">Reading policy…</p>
  if (error) {
    return <p className="text-sm text-signal-deny">Couldn't read the policy: {error.message}</p>
  }

  const p = policy.data
  const wrongAccount = connected && connected !== config.smartAccountContractId

  // 1) validate by simulation, 2) submit through the smart account if connected.
  async function apply(call) {
    setBusy(true)
    setStatus({ kind: 'info', text: 'Checking the change against the policy…' })
    try {
      const preview = await getPolicyClient().previewAdmin(call)
      if (!preview.ok) {
        const f = preview.failure
        setStatus({ kind: 'error', text: `Rejected: ${f.label}${f.code ? ` (#${f.code})` : ''}` })
        return false
      }
      if (!connected) {
        setStatus({ kind: 'info', text: 'Change is valid. Connect the smart account (top right) to submit it.' })
        return false
      }
      if (wrongAccount) {
        setStatus({ kind: 'error', text: 'Connected account differs from VITE_SMART_ACCOUNT_CONTRACT_ID.' })
        return false
      }
      setStatus({ kind: 'info', text: 'Waiting for passkey signature…' })
      const { hash } = await submitAdminCall(call)
      setStatus({ kind: 'ok', text: `Submitted · ${hash}` })
      refetch()
      return true
    } catch (err) {
      setStatus({ kind: 'error', text: err.message })
      return false
    } finally {
      setBusy(false)
    }
  }

  const t = adminTarget()
  const isInt = (v) => /^\d+$/.test(v)

  return (
    <div className="max-w-2xl space-y-6">
      <p className="text-xs text-ink-500">
        Amounts are in the token's base units. A ledger is ~5 s (720 ≈ 1 hour, 17,280 ≈ 1 day). Each change is
        first validated by simulation, then signed by the smart account's passkey.
      </p>

      <section className="rounded border border-ink-700 p-5">
        <h2 className="text-sm font-semibold text-ink-50">Spending limit</h2>
        <p className="mt-1 text-xs text-ink-500">
          Now: {p.spendingLimit} per {p.spendWindowLedgers} ledgers
        </p>
        <div className="mt-4 flex items-end gap-3">
          <label className="flex-1 text-xs text-ink-400">
            Limit
            <input className={inputCls} inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value.trim())} placeholder={p.spendingLimit} />
          </label>
          <label className="flex-1 text-xs text-ink-400">
            Window (ledgers)
            <input className={inputCls} inputMode="numeric" value={spendWindow} onChange={(e) => setSpendWindow(e.target.value.trim())} placeholder={String(p.spendWindowLedgers)} />
          </label>
          <button
            className={btnCls}
            disabled={busy || !isInt(limit || p.spendingLimit) || !isInt(spendWindow || String(p.spendWindowLedgers))}
            onClick={() =>
              apply(adminCalls.setSpendingLimit(limit || p.spendingLimit, spendWindow || p.spendWindowLedgers, t))
            }
          >
            Update
          </button>
        </div>
      </section>

      <section className="rounded border border-ink-700 p-5">
        <h2 className="text-sm font-semibold text-ink-50">Rate limit</h2>
        <p className="mt-1 text-xs text-ink-500">
          Now: {p.maxCallsPerWindow} payments per {p.rateWindowLedgers} ledgers
        </p>
        <div className="mt-4 flex items-end gap-3">
          <label className="flex-1 text-xs text-ink-400">
            Max payments
            <input className={inputCls} inputMode="numeric" value={maxCalls} onChange={(e) => setMaxCalls(e.target.value.trim())} placeholder={String(p.maxCallsPerWindow)} />
          </label>
          <label className="flex-1 text-xs text-ink-400">
            Window (ledgers)
            <input className={inputCls} inputMode="numeric" value={rateWindow} onChange={(e) => setRateWindow(e.target.value.trim())} placeholder={String(p.rateWindowLedgers)} />
          </label>
          <button
            className={btnCls}
            disabled={busy || !isInt(maxCalls || String(p.maxCallsPerWindow)) || !isInt(rateWindow || String(p.rateWindowLedgers))}
            onClick={() =>
              apply(adminCalls.setRateLimit(maxCalls || p.maxCallsPerWindow, rateWindow || p.rateWindowLedgers, t))
            }
          >
            Update
          </button>
        </div>
      </section>

      <section className="rounded border border-ink-700 p-5">
        <h2 className="text-sm font-semibold text-ink-50">Allow-listed destinations</h2>
        <p className="mt-1 text-xs text-ink-500">Anything not listed is denied. An empty list denies everything.</p>
        <ul className="mt-3 space-y-1.5">
          {p.allowList.length === 0 && <li className="text-xs text-ink-500">No destinations — all payments are denied.</li>}
          {p.allowList.map((a) => (
            <li key={a} className="flex items-center justify-between rounded border border-ink-800 px-3 py-1.5">
              <span className="font-mono text-xs text-ink-200" title={a}>{short(a)}</span>
              <button
                className="text-xs text-signal-deny disabled:opacity-30"
                disabled={busy}
                onClick={() => apply(adminCalls.setAllowList(p.allowList.filter((x) => x !== a), t))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex gap-3">
          <input
            className="flex-1 rounded border border-ink-700 bg-ink-950 px-3 py-2 font-mono text-xs text-ink-50"
            placeholder="G… or C… address"
            value={newDest}
            onChange={(e) => setNewDest(e.target.value.trim())}
          />
          <button
            className={btnCls}
            disabled={busy || !validAddress(newDest) || p.allowList.includes(newDest)}
            onClick={() => apply(adminCalls.setAllowList([...p.allowList, newDest], t)).then((submitted) => submitted && setNewDest(''))}
          >
            Add
          </button>
        </div>
      </section>

      {wrongAccount && (
        <p className="text-xs text-signal-deny">
          The connected smart account isn't the one this dashboard monitors; submissions are disabled.
        </p>
      )}
      {status && (
        <p
          className={`break-all text-xs ${
            status.kind === 'error' ? 'text-signal-deny' : status.kind === 'ok' ? 'text-signal-allow' : 'text-ink-400'
          }`}
        >
          {status.text}
        </p>
      )}
    </div>
  )
}
