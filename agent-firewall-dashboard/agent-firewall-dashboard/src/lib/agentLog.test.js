import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import golden from './__golden__/policy-golden.json'
import { parseAgentLog } from './agentLog'
import { addProbes, useProbeLog } from './probeLog'
import { agentKeyBytes } from './policyParams'
import { FIREWALL_ERRORS } from './policyErrors'
import { Keypair } from '@stellar/stellar-sdk'

// The sample was written by the demo agent's OWN runScenario + logger
// (demo-agent/scripts/make-sample-log.mjs), not by hand.
const sample = readFileSync(new URL('./__golden__/agent-log-sample.jsonl', import.meta.url), 'utf8')

describe('importing the demo agent log', () => {
  it('turns denials into feed rows and counts the rest', () => {
    const { rows, paid, errors, skipped } = parseAgentLog(sample)
    expect({ paid, errors, skipped }).toEqual({ paid: 2, errors: 1, skipped: 0 })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ decision: 'deny', source: 'agent', code: 4103, reason: 'rate_spike', endpoint: '/api/data' })
    expect(rows[1]).toMatchObject({ code: 4101, reason: 'not_allowed', endpoint: '/api/rogue' })
    expect(rows.every((r) => r.timestamp instanceof Date && !Number.isNaN(+r.timestamp))).toBe(true)
  })

  it('has unique, stable ids so a re-import is recognised', () => {
    const a = parseAgentLog(sample).rows.map((r) => r.id)
    expect(new Set(a).size).toBe(a.length)
    expect(parseAgentLog(sample).rows.map((r) => r.id)).toEqual(a)
  })

  it('survives garbage lines', () => {
    const { rows, skipped } = parseAgentLog('not json\n{"outcome":"denied"}\n\n{"ts":"2026-01-01T00:00:00Z","outcome":"weird"}\n')
    expect(rows).toHaveLength(0)
    expect(skipped).toBe(3)
  })

  it('importing the same log twice adds nothing the second time', () => {
    const { rows } = parseAgentLog(sample)
    expect(addProbes(rows)).toBe(2)
    expect(addProbes(rows)).toBe(0)
  })
})

describe('agent key for the External signer', () => {
  it('decodes a G-address to the 32 raw bytes the signer stores', () => {
    const kp = Keypair.fromRawEd25519Seed(Buffer.from(golden.fixture.agentSeedHex, 'hex'))
    const bytes = agentKeyBytes(kp.publicKey())
    expect(bytes).toHaveLength(32)
    expect(Buffer.from(bytes).equals(kp.rawPublicKey())).toBe(true)
  })
  it('rejects anything that is not an Ed25519 public key', () => {
    expect(() => agentKeyBytes(golden.addresses.account)).toThrow(/public key/)
    expect(() => agentKeyBytes('nope')).toThrow(/public key/)
  })
})

describe('error table stays in sync with the contract', () => {
  it('maps exactly the codes the Rust contract can return', () => {
    expect(Object.keys(FIREWALL_ERRORS).map(Number).sort()).toEqual([...golden.errorCodes].sort())
  })
})
