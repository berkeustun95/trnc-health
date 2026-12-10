// Pure helpers for the admin Home (components/admin/AdminHome.js) and the admin tab bar. English only (admin is English-only).
import { formatFamagusta } from './dataJobs'

// What the headline says. Inputs are the needs-you reads: a number, or null = could not be read. mkPhotos is undefined when
// Bandabuliya is off (not counted, not failed). jobsAttention is the number of data jobs that need attention (null = unreadable).
// A failed read is never "clear". count = number of things (one per non-empty queue, one per job), not the sum of items.
export function homeHeadline({ reports, cars, mkPhotos, jobsAttention, partnersFailed }) {
  if (partnersFailed === true || reports == null || cars == null || mkPhotos === null || jobsAttention == null) return { kind: 'error', count: 0 }
  const count = (reports > 0 ? 1 : 0) + (cars > 0 ? 1 : 0) + ((mkPhotos ?? 0) > 0 ? 1 : 0) + jobsAttention
  return count > 0 ? { kind: 'needs', count } : { kind: 'clear', count: 0 }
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
