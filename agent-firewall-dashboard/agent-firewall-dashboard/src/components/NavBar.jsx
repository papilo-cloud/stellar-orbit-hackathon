import { useWallet } from '@/hooks/useWallet'

const TABS = [
  { id: 'feed', label: 'Live feed' },
  { id: 'probe', label: 'Dry-run' },
  { id: 'policy', label: 'Policy' },
  { id: 'anomalies', label: 'Near misses' },
  { id: 'setup', label: 'Setup' },
]

export function NavBar({ activeTab, onTabChange }) {
  const { publicKey, connecting, error, connect } = useWallet()

  return (
    <header className="border-b border-ink-700 bg-ink-900">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
        <div className="flex items-center gap-8">
          <div>
            <p className="font-mono text-sm text-ink-400">Agent payment firewall</p>
            <h1 className="text-base font-semibold text-ink-50">Full Orbit console</h1>
          </div>
          <nav className="flex gap-1">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                onClick={() => onTabChange(tab.id)}
                className={`rounded px-3 py-1.5 text-sm transition-colors ${
                  activeTab === tab.id
                    ? 'bg-ink-700 text-ink-50'
                    : 'text-ink-400 hover:text-ink-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-3">
          {error && <span className="text-xs text-signal-deny">{error}</span>}
          {publicKey ? (
            <span className="rounded border border-ink-700 px-3 py-1.5 font-mono text-xs text-ink-200">
              {publicKey.slice(0, 4)}…{publicKey.slice(-4)}
            </span>
          ) : (
            <button
              onClick={connect}
              disabled={connecting}
              className="rounded bg-accent-600 px-3 py-1.5 text-sm font-medium text-ink-950 transition-colors hover:bg-accent-500 disabled:opacity-50"
            >
              {connecting ? 'Connecting…' : 'Connect smart account'}
            </button>
          )}
        </div>
      </div>
    </header>
  )
}
