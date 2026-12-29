import { appendFileSync } from 'node:fs'

/**
 * Append-only JSON-lines log of every payment attempt. The dashboard's Live
 * feed can import this file to show the agent's REAL denials (which never
 * reach the chain). One record per line:
 *   { ts, scenario, attempt, url, outcome: 'paid'|'denied'|'error',
 *     code, reason, label, txHash?, status? }
 */
export function createLogger(path, now = () => new Date()) {
  return {
    record(entry) {
      const line = JSON.stringify({ ts: now().toISOString(), ...entry })
      appendFileSync(path, line + '\n')
      return line
    },
  }
}
