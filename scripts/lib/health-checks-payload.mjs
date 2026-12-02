// What daily-health sends as p_checks (record_data_job_run, 20261250) — built from the collector's verdicts.json.
//
//   buildChecks(text) -> { checks: [...] | null, reason: string }
//
// Shape = what data_job_checks_valid() accepts: 1..50 objects, keys check/code/kind/n/at/since/old_from/clears_on/item only (item = a partner slug on the six eatery codes, 20261253; never a name),
// `check` a CHECK_KEYS key or 'setup', every other rule from validateItem() (same CODES the SQL spec is generated from).
// ALL OR NOTHING: one invalid item sends no list at all (a list that silently omits a failure would mislead the push);
// the run is still recorded as failed, the watchdog then says plain "failed". `reason` is from a fixed vocabulary.
import { CHECK_KEYS, validateItem, isDate } from './health-verdict.mjs'

export const MAX_CHECKS = 50
export const REASONS = Object.freeze(['ok', 'no_file', 'unreadable', 'invalid', 'empty', 'too_many'])
const KEYS = new Set(['check', 'code', 'kind', 'n', 'at', 'since', 'old_from', 'clears_on', 'item'])

export function itemOk(it) {
  if (!it || typeof it !== 'object' || Array.isArray(it)) return false
  if (Object.keys(it).some(k => !KEYS.has(k))) return false
  if (typeof it.check !== 'string' || !(it.check === 'setup' || Object.hasOwn(CHECK_KEYS, it.check))) return false
  const { check, ...rest } = it
  return validateItem(rest).length === 0 && ['at', 'since', 'old_from'].every(k => rest[k] === undefined || isDate(rest[k]))
}

export function buildChecks(text) {
  if (text === null || text === undefined) return { checks: null, reason: 'no_file' }
  let parsed
  try { parsed = JSON.parse(text) } catch { return { checks: null, reason: 'unreadable' } }
  const list = parsed && typeof parsed === 'object' && Array.isArray(parsed.items) ? parsed.items : null
  if (!list) return { checks: null, reason: 'invalid' }
  if (!list.length) return { checks: null, reason: 'empty' }
  if (list.length > MAX_CHECKS) return { checks: null, reason: 'too_many' }
  if (!list.every(itemOk)) return { checks: null, reason: 'invalid' }
  const checks = list.map(it => Object.fromEntries(Object.entries(it).filter(([, v]) => v !== undefined)))
  return { checks, reason: 'ok' }
}

// post(body) -> { ok, status } (rejects only on a network failure). A body WITH p_checks that the server REJECTS
// (an HTTP 4xx answer: nothing was inserted) is sent once more WITHOUT p_checks; network errors and 5xx are not retried
// (the first request may have committed, a retry could insert the run twice).
export async function sendWithFallback(post, body, hasChecks = 'p_checks' in body) {
  const res = await post(body)
  if (res.ok || !hasChecks || !(res.status >= 400 && res.status < 500)) return { res, retried: false }
  const { p_checks, ...bare } = body
  return { res: await post(bare), retried: true }
}
