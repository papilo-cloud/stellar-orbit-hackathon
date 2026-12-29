import { useSyncExternalStore } from 'react'

// Tiny in-memory store for dry-run results. Denied payments never reach the
// chain (they revert), so this is where they become visible in the feed.

let entries = []
const listeners = new Set()
const emit = () => listeners.forEach((l) => l())

export function addProbe(entry) {
  entries = [entry, ...entries].slice(0, 50)
  emit()
}
/** Adds many rows, ignoring ids already present (re-importing a log is safe). */
export function addProbes(rows) {
  const seen = new Set(entries.map((e) => e.id))
  const fresh = rows.filter((r) => !seen.has(r.id))
  if (fresh.length === 0) return 0
  entries = [...fresh, ...entries]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 200)
  emit()
  return fresh.length
}

export function clearProbes() {
  entries = []
  emit()
}

const subscribe = (l) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
export const useProbeLog = () => useSyncExternalStore(subscribe, () => entries, () => entries)
