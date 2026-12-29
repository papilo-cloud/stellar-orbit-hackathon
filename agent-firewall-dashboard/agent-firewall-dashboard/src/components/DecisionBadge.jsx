const STYLES = {
  allow: 'bg-signal-allow/15 text-signal-allow border-signal-allow/30',
  deny: 'bg-signal-deny/15 text-signal-deny border-signal-deny/30',
}

const LABELS = {
  allow: 'Allowed',
  deny: 'Denied',
}

export function DecisionBadge({ decision }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-xs font-medium ${STYLES[decision]}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {LABELS[decision]}
    </span>
  )
}
