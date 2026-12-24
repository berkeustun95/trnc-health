// Pure decisions of scripts/mirror-novest-images.mjs, so scripts/check-novest-mirror.mjs can call them. No I/O.

const ONLY_ID = 'novest-[1-9][0-9]{0,8}'
const ONLY_RE = new RegExp(`^${ONLY_ID}(,${ONLY_ID}){0,9}$`)

// --only is all-or-nothing: anything unclear refuses, it never falls back to "every listing".
// Returns { only: string[] | null } or { refusal }. The value is never echoed (it is free text from a dispatch).
export function parseOnly(args, env) {
  const flags = args.filter(a => a.startsWith('--only'))
  if (flags.some(a => a !== '--only') || flags.length > 1) return { refusal: 'write it once, as: --only novest-1,novest-2' }
  const value = flags.length ? args[args.indexOf('--only') + 1] ?? '' : null
  if (env.GITHUB_ACTIONS === 'true' && (env.IN_ONLY ?? '') !== (value ?? '')) return { refusal: '--only and the run input `only` differ' }
  if (value === null) return { only: null }
  if (!ONLY_RE.test(value)) return { refusal: '--only takes 1 to 10 listing ids like novest-123, separated by commas, no spaces' }
  if (args.includes('--prune')) return { refusal: '--only cannot be combined with --prune' }
  if (args.includes('--limit')) return { refusal: '--only cannot be combined with --limit' }
  if (env.TIMER_SLOT === 'true' || env.GITHUB_EVENT_NAME === 'schedule') return { refusal: '--only is for a run started by hand, not the schedule or a timer slot' }
  return { only: [...new Set(value.split(','))] }
}

export const safeText = s => String(s).replace(/\?\S+/g, '')

export const isImageType = contentType => String(contentType).split(';')[0].trim().toLowerCase().startsWith('image/')

// Main photos first, then the rest; --limit cuts only after this order.
export function orderWork(pending, limit = Infinity) {
  return [...pending.filter(j => j.isPrimary), ...pending.filter(j => !j.isPrimary)].slice(0, limit)
}

// A listing with images but no primary gets the row `rank` puts first (the earliest image of the feed), else its
// lowest sort_order row. `skip` holds property ids that must not be touched: the mirror is about to insert their main,
// or their media records were not all read.
export function planRepairs(rows, skip = new Set(), rank = () => Infinity) {
  const grouped = new Map()
  for (const r of rows) (grouped.get(r.property_id) ?? grouped.set(r.property_id, []).get(r.property_id)).push(r)
  return [...grouped]
    .filter(([id, g]) => !skip.has(id) && !g.some(r => r.is_primary))
    .map(([, g]) => g.slice().sort((a, b) => (rank(a) === rank(b) ? a.sort_order - b.sort_order : rank(a) - rank(b)))[0])
}

// The last line of a run that stopped calling Novest. `left` is null when not even the listing feed was read.
// Only a refusal known to come from Novest's own server may say the cause is outside ADA.
export function stopLine(stopped, left) {
  if (!stopped || left === 0) return null
  const head = {
    'novest-5xx': `Novest's own server is refusing requests (${stopped.status}). The cause is outside ADA.`,
    'novest-429': 'Novest is rate limiting this job (429).',
    'relay-busy': 'The Novest relay stayed busy (429).',
    'relay-5xx': `HTTP ${stopped.status} came back through the relay, not marked as Novest's own answer.`,
    deadline: 'This run reached its time limit for Novest calls.',
  }[stopped.kind]
  return `::error::${head} ${left === null ? 'Nothing was processed; the next run tries again.' : `${left} listing(s) were left for the next run.`}`
}
