import { useState } from 'react'
import { NavBar } from '@/components/NavBar'
import { LiveFeed } from '@/pages/LiveFeed'
import { PolicyEditor } from '@/pages/PolicyEditor'
import { NearMisses } from '@/pages/NearMisses'
import { ProbePanel } from '@/pages/ProbePanel'
import { SetupPanel } from '@/pages/SetupPanel'
import { isConfigured } from '@/lib/config'

const PAGES = {
  feed: LiveFeed,
  probe: ProbePanel,
  policy: PolicyEditor,
  anomalies: NearMisses,
  setup: SetupPanel,
}

function App() {
  const [activeTab, setActiveTab] = useState('feed')
  const ActivePage = PAGES[activeTab]

  return (
    <div className="min-h-screen bg-ink-950 text-ink-50">
      <NavBar activeTab={activeTab} onTabChange={setActiveTab} />
      <main className="mx-auto max-w-6xl px-6 py-8">
        {!isConfigured && (
          <div className="mb-6 rounded border border-signal-deny/30 bg-signal-deny/10 px-4 py-3 text-sm text-signal-deny">
            Contract IDs aren't set. Fill in VITE_SMART_ACCOUNT_CONTRACT_ID,
            VITE_POLICY_CONTRACT_ID and VITE_TOKEN_CONTRACT_ID in .env after deploying.
          </div>
        )}
        <ActivePage />
      </main>
    </div>
  )
}

export default App
