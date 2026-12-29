// Produces a sample agent log USING THE AGENT'S OWN runScenario + logger, with
// scripted outcomes, for the dashboard's import tests. That way the dashboard
// parses the real record format rather than my description of it.
//
//   node scripts/make-sample-log.mjs
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SimulationFailedError, InsufficientBalanceError } from '@x402/stellar'
import { runScenario } from '../src/agent.js'
import { createLogger } from '../src/log.js'

const here = dirname(fileURLToPath(import.meta.url))
const out = resolve(here, '../../agent-firewall-dashboard/src/lib/__golden__/agent-log-sample.jsonl')
mkdirSync(dirname(out), { recursive: true })
rmSync(out, { force: true })

let tick = 0
const log = createLogger(out, () => new Date(Date.UTC(2026, 11, 17, 9, 0, tick++)))
const script = (...steps) => { let i = 0; return async () => steps[i++]() }
const paid = (tx) => async () => ({ status: 200, txHash: tx })
const refuse = (code) => async () => { throw new SimulationFailedError(`HostError: Error(Contract, #${code})`) }

await runScenario('burst', { pay: script(paid('tx-aaa'), paid('tx-bbb'), refuse(4103)), log, sellerUrl: 'http://localhost:4021', count: 3 })
await runScenario('rogue', { pay: script(refuse(4101)), log, sellerUrl: 'http://localhost:4021', count: 1 })
await runScenario('pay', { pay: script(async () => { throw new InsufficientBalanceError('CACC', 'CASSET', 'raw') }), log, sellerUrl: 'http://localhost:4021', count: 1 })
console.log('wrote', out)
