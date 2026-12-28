// Pure helpers for the admin Home (components/admin/AdminHome.js) and the admin tab bar. English only (admin is English-only).
import { formatFamagusta } from './dataJobs'

// What the headline says. Inputs are the needs-you reads: a number, or null = could not be read. mkPhotos is undefined when
// Bandabuliya is off (not counted, not failed); events (organiser events waiting for review) works the same way. jobsAttention is the number of data jobs that need attention (null = unreadable).
// A failed read is never "clear". count = number of things (one per non-empty queue, one per job), not the sum of items.
// orders = WhatsApp orders waiting (undefined = not available yet); each one is its own thing, like a job.
export function homeHeadline({ reports, cars, mkPhotos, events, orders, jobsAttention, partnersFailed }) {
  if (partnersFailed === true || reports == null || cars == null || mkPhotos === null || events === null || orders === null || jobsAttention == null) return { kind: 'error', count: 0 }
  const count = (reports > 0 ? 1 : 0) + (cars > 0 ? 1 : 0) + ((mkPhotos ?? 0) > 0 ? 1 : 0) + ((events ?? 0) > 0 ? 1 : 0) + (orders ?? 0) + jobsAttention
  return count > 0 ? { kind: 'needs', count } : { kind: 'clear', count: 0 }
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

// "HH:MM" in Cyprus time, or null.
export function timeFamagusta(ms) {
  if (!Number.isFinite(ms)) return null
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Famagusta', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms))
  } catch {
    return null
  }
}

// The one line under the Home headline. Same inputs as homeHeadline, plus nowMs for the "checked" time.
// error: nothing to count; needs: the non-zero queues (items, not things); clear: when it was checked.
export function homeSummary({ reports, cars, mkPhotos, events, orders, jobsAttention, partnersFailed, nowMs = Date.now() }) {
  const h = homeHeadline({ reports, cars, mkPhotos, events, orders, jobsAttention, partnersFailed })
  if (h.kind === 'error') return 'Pull down to try again'
  if (h.kind === 'clear') {
    const at = timeFamagusta(nowMs)
    return at ? `Nothing waiting \u00B7 checked ${at}` : 'Nothing waiting'
  }
  const parts = []
  if (reports > 0) parts.push(plural(reports, 'report', 'reports'))
  if (cars > 0) parts.push(plural(cars, 'car listing', 'car listings'))
  if ((mkPhotos ?? 0) > 0) parts.push(plural(mkPhotos, 'Bandabuliya photo', 'Bandabuliya photos'))
  if ((events ?? 0) > 0) parts.push(plural(events, 'organiser event', 'organiser events'))
  if ((orders ?? 0) > 0) parts.push(plural(orders, 'order', 'orders'))
  if (jobsAttention > 0) parts.push(plural(jobsAttention, 'data job', 'data jobs'))
  return parts.join(' \u00B7 ')
}

// The "Jump to" tiles: 2x2, then Orders full width.
// data: { reports: number|null, partners: { off } | { missing } | { failed }, jobs: array|null, orders: waitingOrders()|null|undefined }.
// danger = the status reports a problem (danger ink); a missing RPC is plain grey, a failed read is danger.
export function jumpTiles({ reports, partners, jobs, orders }) {
  return [
    { key: 'reports', title: 'Reports', icon: 'flag-outline', danger: reports === null || reports > 0,
      status: reports === null ? 'Could not be checked' : reports > 0 ? `${reports} waiting` : 'Nothing waiting' },
    { key: 'partners', title: 'Partners', icon: 'storefront-outline', danger: !!partners?.failed,
      status: partners?.failed ? 'Could not be read' : partners?.missing ? 'Not available yet' : partners?.off > 0 ? `${partners.off} switched off` : 'All shown' },
    { key: 'users', title: 'Users', icon: 'people-outline', danger: false, status: 'Find, role, block' },
    { key: 'jobs', title: 'Data jobs', icon: 'sync-outline', ...jobsTile(jobs) },
    { key: 'orders', title: 'Orders', icon: 'receipt-outline', ...ordersTile(orders) },
  ]
}

export function ordersTile(orders) {
  if (orders === undefined) return { danger: false, status: 'Not available yet' }
  if (orders === null) return { danger: true, status: 'Could not be checked' }
  const stuck = orders.filter(o => o.stuck).length
  const fresh = orders.length - stuck
  const parts = []
  if (stuck) parts.push(`${stuck} stuck`)
  if (fresh) parts.push(`${fresh} new`)
  return { danger: stuck > 0, status: parts.length ? parts.join(' \u00B7 ') : 'Nothing waiting' }
}

const MIN = 60000
const ORDER_LEAVES_MS = 24 * 60 * MIN
const NOT_DELIVERED_MS = 5 * MIN      // same limits as the server's own admin alerts
const NOT_CONFIRMED_MS = 10 * MIN

// WhatsApp orders that belong in "Needs you", from admin_eatery_auto_order_people ({ total, rows }: newest first, max 200).
// Stuck ones first, newest first inside each group; an order leaves when the restaurant confirms or after 24 hours.
// null = the answer is not readable, or it was cut off inside the 24 hours (an older stuck order could be missing).
// The customer's name and e-mail in the rows are never copied out.
export function waitingOrders(people, nowMs = Date.now()) {
  const rows = people?.rows
  if (!Array.isArray(rows) || typeof people.total !== 'number') return null
  const cut = people.total > rows.length
  if (cut && !rows.some(r => nowMs - Date.parse(r?.created_at) >= ORDER_LEAVES_MS)) return null
  const out = []
  for (const r of rows) {
    const at = Date.parse(r?.created_at)
    if (!Number.isFinite(at)) return null
    const age = nowMs - at
    if (r.outcome === 'confirmed' || age >= ORDER_LEAVES_MS) continue
    const status = r.outcome === 'fell_back' ? 'Stuck: automatic send failed'
      : r.outcome === 'delivered' ? (age >= NOT_CONFIRMED_MS ? 'Stuck: not confirmed' : 'New order')
      : age >= NOT_DELIVERED_MS ? 'Stuck: not delivered' : 'New order'
    out.push({ code: r.code, restaurant: r.partner_name, createdAt: r.created_at, test: r.is_test === true, status, stuck: status !== 'New order' })
  }
  return [...out.filter(o => o.stuck), ...out.filter(o => !o.stuck)]
}

// "All running" only when every job has a fresh good run: paused/off and never-reported jobs are named, not hidden.
// danger = something the server flags for attention (failed, late, an off job that should run) or an unreadable list.
export function jobsTile(jobs) {
  if (!Array.isArray(jobs)) return { danger: true, status: 'Could not be read' }
  const attn = jobs.filter(j => j?.attention === true)
  const n = pred => jobs.filter(pred).length
  const failed = n(j => j?.attention === true && j.state === 'failed')
  const late = n(j => j?.attention === true && j.state === 'stale')
  const other = attn.length - failed - late
  const warned = n(j => j?.attention !== true && j?.state === 'warning')
  const paused = n(j => j?.attention !== true && (j?.state === 'paused' || j?.state === 'inactive'))
  const noRecord = n(j => j?.attention !== true && j?.state === 'no_record')
  const parts = []
  if (failed) parts.push(`${failed} failed`)
  if (late) parts.push(`${late} late`)
  if (other) parts.push(`${other} need attention`)
  if (warned) parts.push(`${warned} warning`)
  if (paused) parts.push(`${paused} paused`)
  if (noRecord) parts.push(`${noRecord} no record`)
  return { danger: attn.length > 0, status: parts.length ? parts.join(' · ') : 'All running' }
}

// Footer "Partners and users: nothing waiting". About partners and users only (cars and photos have their own Needs-you rows).
// Never while the Home headline is an error (some read failed). True only when the partner read succeeded (not failed, not missing) and nothing is hidden. Slice 1 has no users queue.
export function quietFooter({ partners, headlineKind }) {
  if (headlineKind === 'error') return false
  return !!partners && !partners.failed && !partners.missing && partners.off === 0
}

// Tab-bar badge: null (hidden) at 0, '!' when the count could not be read, '99+' above 99.
export function badgeText(count) {
  if (count == null || !Number.isFinite(count)) return '!'
  if (count <= 0) return null
  return count > 99 ? '99+' : String(count)
}

// The RPC is not deployed yet: PostgREST PGRST202 or Postgres undefined_function 42883.
export function isMissingRpc(error) {
  return !!error && (error.code === 'PGRST202' || error.code === '42883')
}

// Static allowlist: only keys with a workflow file of the same name. Never builds a URL from an unlisted key.
const WORKFLOW_KEYS = ['gisekibris-feed', 'duyurular-fetch', 'novest-images', 'araclar-photo-cleanup', 'duyurular-paused-recheck', 'daily-health']
export function githubWorkflowUrl(key) {
  if (typeof key !== 'string' || !WORKFLOW_KEYS.includes(key)) return null
  return `https://github.com/berkeustun95/trnc-health/actions/workflows/${key}.yml`
}

// error_class is a fixed vocabulary (record-data-job-run.mjs, sync-novest, the edge functions, fetch-duyurular).
const ERROR_WORDS = {
  job_failure: 'The run failed',
  cancelled: 'The run was cancelled',
  unknown_status: 'GitHub reported an unknown status',
  cut_off: 'The run was cut off before it finished',
  sql_failed: 'The SQL step failed',
  write_failed: 'A database write failed',
  state_write_failed: 'A database write failed',
  read_failed: 'A database read failed',
  db_read_failed: 'A database read failed',
  preflight_failed: 'A preflight check failed',
  empty_feed: 'The feed came back empty',
  delist_floor: 'Stopped to avoid removing too many listings',
  ragged_payload: 'The feed data was malformed',
  receipts_incomplete: 'Some receipts were not recorded',
  retention_failed: 'The clean-up failed',
  remove_failed: 'Some files could not be removed',
  orphans_failed: 'Some leftover files could not be checked',
  refresh_threw: 'The refresh crashed',
  insert: 'A database insert failed',
  unknown: 'An unknown error',
}
export function errorClassWords(code) {
  if (typeof code !== 'string' || code.trim() === '') return null
  if (ERROR_WORDS[code]) return ERROR_WORDS[code]
  const http = /^http_(\d{3})$/.exec(code)
  if (http) return `The server answered HTTP ${http[1]}`
  return `Error: ${code}`
}

// One cron field -> sorted array of allowed numbers, or null when unsupported. Only '*', a number or a comma list.
function field(str, min, max, any) {
  if (str === '*') return any
  const out = []
  for (const part of str.split(',')) {
    if (!/^\d{1,2}$/.test(part)) return null
    const n = Number(part)
    if (n < min || n > max) return null
    out.push(n)
  }
  return out
}

// Next UTC run of ONE 5-field cron expression after nowMs, as epoch ms; null when unsupported. Day-of-month and month must be '*'.
function nextOne(expr, nowMs) {
  const f = String(expr ?? '').trim().split(/\s+/)
  if (f.length !== 5 || f[2] !== '*' || f[3] !== '*') return null
  const mins = field(f[0], 0, 59, null)
  const hours = field(f[1], 0, 23, null)
  const dows = field(f[4], 0, 7, null)
  if (f[0] !== '*' && !mins) return null
  if (f[1] !== '*' && !hours) return null
  if (f[4] !== '*' && !dows) return null
  const dowSet = dows ? new Set(dows.map(d => d % 7)) : null
  const start = Math.floor(nowMs / 60000) * 60000 + 60000
  for (let i = 0; i < 8 * 1440; i++) {
    const ms = start + i * 60000
    const d = new Date(ms)
    if (mins && !mins.includes(d.getUTCMinutes())) continue
    if (hours && !hours.includes(d.getUTCHours())) continue
    if (dowSet && !dowSet.has(d.getUTCDay())) continue
    return ms
  }
  return null
}

// ISO time of the next run (cron is UTC). A ' | '-joined schedule gives the earliest; any unsupported part -> null.
export function nextCronRun(expr, nowMs = Date.now()) {
  if (typeof expr !== 'string' || expr.trim() === '') return null
  const runs = expr.split(' | ').map(p => nextOne(p, nowMs))
  if (runs.some(r => r === null)) return null
  return new Date(Math.min(...runs)).toISOString()
}

// "15 Nov, 14:32" in Cyprus time, or null.
export function nextRunText(expr, nowMs = Date.now()) {
  const iso = nextCronRun(expr, nowMs)
  return iso ? formatFamagusta(iso) : null
}
