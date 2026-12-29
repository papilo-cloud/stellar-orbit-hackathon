// import { describe, expect, it, vi } from 'vitest'
// import { renderToString } from 'react-dom/server'
// import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// describe('App with no contract IDs configured', () => {
//   it('renders the setup banner instead of crashing', async () => {
//     vi.stubEnv('VITE_SOROBAN_RPC_URL', 'https://rpc.invalid')
//     vi.stubEnv('VITE_SMART_ACCOUNT_CONTRACT_ID', '')
//     vi.stubEnv('VITE_POLICY_CONTRACT_ID', '')
//     vi.stubEnv('VITE_TOKEN_CONTRACT_ID', '')
//     const { default: App } = await import('./App')
//     const html = renderToString(
//       <QueryClientProvider client={new QueryClient()}><App /></QueryClientProvider>
//     )
//     expect(html).toContain("Contract IDs aren&#x27;t set")
//     expect(html).toContain('Dry-run')
//     expect(html).toContain('Connect smart account')
//   })
// })

import { describe, expect, it, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

describe('App with no contract IDs configured', () => {
  // This is the only test that cold-imports the real App, which pulls in
  // smart-account-kit's full module graph for the first time. That one-time
  // compile cost (not any actual hang) can exceed Vitest's default 5s under
  // load — e.g. running the whole suite in parallel on a slower machine — so
  // this test gets a longer budget rather than a flaky default.
  it('renders the setup banner instead of crashing', async () => {
    vi.stubEnv('VITE_SOROBAN_RPC_URL', 'https://rpc.invalid')
    vi.stubEnv('VITE_SMART_ACCOUNT_CONTRACT_ID', '')
    vi.stubEnv('VITE_POLICY_CONTRACT_ID', '')
    vi.stubEnv('VITE_TOKEN_CONTRACT_ID', '')
    const { default: App } = await import('./App')
    const html = renderToString(
      <QueryClientProvider client={new QueryClient()}><App /></QueryClientProvider>
    )
    expect(html).toContain("Contract IDs aren&#x27;t set")
    expect(html).toContain('Dry-run')
    expect(html).toContain('Connect smart account')
  }, 20_000)
})
