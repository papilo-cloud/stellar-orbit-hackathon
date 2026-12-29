import { useState } from 'react'
import { useWallet } from '@/hooks/useWallet'
import { config } from '@/lib/config'
import { createSmartAccount, installFirewallRule } from '@/lib/adminSigner'
import { StrKey } from '@stellar/stellar-sdk'
import { LEDGERS_PER_DAY, LEDGERS_PER_HOUR, validateFirewallParams } from '@/lib/policyParams'

const inputCls = 'mt-1 w-full rounded border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-50'
const btnCls = 'rounded bg-accent-600 px-4 py-2 text-sm font-medium text-ink-950 disabled:opacity-30'

function Step({ n, done, title, children }) {
  return (
    <section className="rounded border border-ink-700 p-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink-50">
        <span className={done ? 'text-signal-allow' : 'text-ink-500'}>{done ? '✓' : n}</span>
        {title}
      </h2>
      <div className="mt-2 text-xs text-ink-400">{children}</div>
    </section>
  )
}

export function SetupPanel() {
  const { publicKey: connected, connect, connecting } = useWallet()
  const [agent, setAgent] = useState('')
  const [allowText, setAllowText] = useState('')
  const [limit, setLimit] = useState('')
  const [spendWindow, setSpendWindow] = useState(String(LEDGERS_PER_DAY))
  const [maxCalls, setMaxCalls] = useState('10')
  const [rateWindow, setRateWindow] = useState(String(LEDGERS_PER_HOUR))
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(null)
  const [created, setCreated] = useState(null)
  const [installed, setInstalled] = useState(null)

  const allowList = allowText.split(/[\s,]+/).filter(Boolean)
  const params = {
    allowList,
    spendingLimit: limit,
    spendWindowLedgers: spendWindow,
    maxCallsPerWindow: maxCalls,
    rateWindowLedgers: rateWindow,
  }
  const problems = [
    ...validateFirewallParams(params),
    ...(StrKey.isValidEd25519PublicKey(agent) ? [] : ['Enter the agent\'s public key (G…).']),
  ]
  const ready = config.policyContractId && config.tokenContractId && connected

  async function run(fn, working) {
    setBusy(true)
    setStatus({ kind: 'info', text: working })
    try {
      await fn()
    } catch (err) {
      setStatus({ kind: 'error', text: err.message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="max-w-2xl space-y-6">
      <Step n="1" done={Boolean(config.policyContractId)} title="Deploy the policy contract">
        Run <code className="text-ink-200">scripts/deploy-policy.sh &lt;identity&gt;</code> in the firewall-policy
        crate, then put the printed ID in <code className="text-ink-200">VITE_POLICY_CONTRACT_ID</code>.
      </Step>

      <Step n="2" done={Boolean(config.tokenContractId)} title="Choose the token">
        Set <code className="text-ink-200">VITE_TOKEN_CONTRACT_ID</code> to the SEP-41 token the seller charges in.
        Not sure which? Run <code className="text-ink-200">npm run inspect</code> in demo-agent: it prints the asset and
        payee the seller's 402 advertises. The agent's rule is scoped to this one contract.
      </Step>

      <Step n="3" done={Boolean(connected)} title="Smart account">
        {connected ? (
          <span className="font-mono text-ink-200">{connected}</span>
        ) : (
          <div className="flex gap-3">
            <button className={btnCls} disabled={connecting || busy} onClick={connect}>
              Connect existing
            </button>
            <button
              className="rounded border border-ink-700 px-4 py-2 text-sm text-ink-200 disabled:opacity-30"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const { contractId } = await createSmartAccount()
                  setCreated(contractId)
                  setStatus({ kind: 'ok', text: 'Smart account created.' })
                }, 'Waiting for passkey…')
              }
            >
              Create new (passkey)
            </button>
          </div>
        )}
        {created && (
          <p className="mt-2 break-all">
            Created <span className="font-mono text-ink-200">{created}</span>. Set{' '}
            <code className="text-ink-200">VITE_SMART_ACCOUNT_CONTRACT_ID</code> to it.
          </p>
        )}
      </Step>

      <Step n="4" done={Boolean(installed)} title="Install the agent's rule">
        <p>
          Adds a rule that lets the agent's Ed25519 key pay with the token, only through this firewall. The key
          is an <em>External</em> signer (checked by the Ed25519 verifier contract) because x402 can't carry a
          Delegated signer. Amounts are in the token's base units; a ledger is ~5 s.
        </p>
        <div className="mt-3 space-y-3">
          <label className="block">
            Agent public key (G…) — run <code className="text-ink-200">npm run whoami</code> in demo-agent
            <input className={inputCls + ' font-mono text-xs'} value={agent} onChange={(e) => setAgent(e.target.value.trim())} />
          </label>
          <label className="block">
            Allowed destinations (one per line)
            <textarea className={inputCls + ' h-20 font-mono text-xs'} value={allowText} onChange={(e) => setAllowText(e.target.value)} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label>
              Spending limit
              <input className={inputCls} inputMode="numeric" value={limit} onChange={(e) => setLimit(e.target.value.trim())} />
            </label>
            <label>
              Spend window (ledgers)
              <input className={inputCls} inputMode="numeric" value={spendWindow} onChange={(e) => setSpendWindow(e.target.value.trim())} />
            </label>
            <label>
              Max payments
              <input className={inputCls} inputMode="numeric" value={maxCalls} onChange={(e) => setMaxCalls(e.target.value.trim())} />
            </label>
            <label>
              Rate window (ledgers)
              <input className={inputCls} inputMode="numeric" value={rateWindow} onChange={(e) => setRateWindow(e.target.value.trim())} />
            </label>
          </div>
          {limit !== '' && problems.length > 0 && (
            <ul className="list-disc pl-4 text-signal-deny">
              {problems.map((p) => <li key={p}>{p}</li>)}
            </ul>
          )}
          {allowList.length === 0 && (
            <p className="text-ink-500">An empty allow-list denies every payment until you add destinations.</p>
          )}
          <button
            className={btnCls}
            disabled={busy || !ready || problems.length > 0}
            onClick={() =>
              run(async () => {
                const r = await installFirewallRule({
                  policyId: config.policyContractId,
                  token: config.tokenContractId,
                  agentAddress: agent,
                  params,
                })
                setInstalled(r)
                setStatus({ kind: 'ok', text: `Submitted · ${r.hash}` })
              }, 'Waiting for passkey signature…')
            }
          >
            Install firewall rule
          </button>
          {!ready && <p className="text-ink-500">Complete steps 1–3 first.</p>}
        </div>
      </Step>

      {installed && (
        <p className="break-all rounded border border-signal-allow/30 bg-signal-allow/10 px-4 py-3 text-xs text-signal-allow">
          {installed.ruleId != null
            ? `Rule #${installed.ruleId} installed. Set VITE_AGENT_RULE_ID=${installed.ruleId} and reload; the Policy tab should then show these limits.`
            : 'Rule installed. Find its id (kit.rules.list) and set VITE_AGENT_RULE_ID; the Policy tab loads once the id is right.'}
        </p>
      )}
      {status && !installed && (
        <p className={`break-all text-xs ${status.kind === 'error' ? 'text-signal-deny' : status.kind === 'ok' ? 'text-signal-allow' : 'text-ink-400'}`}>
          {status.text}
        </p>
      )}
    </div>
  )
}
