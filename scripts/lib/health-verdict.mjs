// ─── health-verdict — daily-health names WHAT failed, not just which step ─────
//
// Each check script describes its own red state as a list of ITEMS and hands them to writeVerdict().
// The collector (scripts/collect-health-verdicts.mjs, a later slice) reads the files, adds
// <check>_could_not_run for a failed step that wrote none, and renders the #634 issue lines.
// A verdict is an ADDITIVE description: it never changes a check's exit code or red/green.
// This repo is public: items carry codes, kinds, dates and SOURCE counts only (never user totals,
// ids, names, matched text or URLs).
//
// ITEM  { code, kind: 'outside'|'ada', n?, at?, since?, old_from?, clears_on?, item? }
//   code      one of CODES below (closed list; regex ^[a-z0-9_]{1,48}$). Each code lists the kinds it
//             may carry, and whether n / at / old are allowed.
//   kind      'outside' = the world outside ADA (a partner's site, GitHub, a certificate): needs `since`.
//             'ada'     = ours to fix.
//   n         integer 1..999, ONLY on codes with allowsN (duyurular_many_down). A SOURCE count.
//   at        YYYY-MM-DD, ONLY on codes whose label has {at} (optional there: dropped when absent).
//   since     YYYY-MM-DD, REQUIRED when kind === 'outside', forbidden otherwise.
//   item      a partner slug (^[a-z0-9-]{1,64}$), ONLY on codes with allowsItem (six eatery codes). Optional. The Data-jobs
//             push shows the partner's display name through the code's labelItem (SQL side, 20261253); labelOf/renderItem here are unchanged.
//   old_from  YYYY-MM-DD, clears_on  YYYY-MM-DD | 'by_hand': only on codes with allowsOld (ada). The bad
//             event is over; the item stays only until the window forgets it / someone clears it by hand.
//             Both or neither.
//
// EXPORTS
//   CODES                     code -> { label, kinds, allowsN?, allowsAt?, allowsOld?, allowsItem?, labelItem? }
//   CHECK_KEYS                check key -> short name; every key owns a `<key>_could_not_run` code
//   LABEL_MAX                 40
//   validateItem(item)        -> string[] of problems (messages never echo user-supplied values)
//   verdictPath(check, env?)  -> `$HEALTH_VERDICT_DIR/<check>.json` or null when the dir is unset
//   writeVerdict(check, items, { env?, strict? }) -> { written, dropped }
//        no-op (written:false) unless HEALTH_VERDICT_DIR is set. strict:true THROWS on the first
//        invalid item or check key (tests). Default (prod): invalid items are dropped, one
//        `::warning::` names the code only, the rest is written, and it NEVER throws.
//        File = { check, items }. A green check writes items: [] (an empty file on a FAILED step is
//        treated by the collector as "could not run").
//   dateOf(isoOrMs)           -> 'YYYY-MM-DD' (UTC)
//   today(now?)               -> 'YYYY-MM-DD' (UTC)
//   addMs(iso, ms)            -> ISO string
//   isOldEvent(isoList, now?, minAgeMs?)  true when EVERY event is older than minAgeMs (default 24 h)
//   oldStamp(newestEventIso, windowMs|null) -> { old_from, clears_on }  (windowMs null = 'by_hand')
//   notifyClearsOn(events, { now?, threshold?, windowDays? }) -> 'YYYY-MM-DD' | null
//        events [{ at, ok }] inside the rolling window; first day the ok-ratio is back >= threshold
//        (default 0.95 over 30 days) if nothing new happens; null if it never recovers in the window.
//   isOutsideError(msg)       true for HTTP 5xx / network-class errors (outside), false otherwise (ada)
//   labelOf(item)             rendered label ({n}, {at} filled; " since {at}" dropped when at is absent)
//   renderItem(item, today?)  one line (see below);  renderItems(items, today?) -> string[]
//
// RENDERING (outside first, then ADA, input order kept inside each group)
//   outside: <label>, since DD.MM                   days < 3
//   outside: <label>, <d> days, needs action        days >= 3   (d = whole UTC days since → today)
//   ADA: <label>
//   ADA: <label>, old event DD.MM, clears DD.MM     (or ", clears by hand")
// Lines never start with "- " (the #634 change-detection reads `^- ` lines).

import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { cleanItemName, NAME_MAX } from './health-item-name.mjs'

export const LABEL_MAX = 40
export const NEEDS_ACTION_DAYS = 3
const DAY = 864e5

const ada = label => ({ label, kinds: ['ada'] })

export const CHECK_KEYS = {
  hotels: 'Hotels',
  novest_health: 'Novest sync',
  novest_photos: 'Novest photos',
  novest_text: 'Novest text',
  duty_push: 'Duty push',
  duty_send_once: 'Duty send-once',
  notify: 'Notify',
  cars_health: 'Cars',
  cars_photo_meta: 'Cars photos',
  duyurular_health: 'Duyurular',
  duyurular_staleness: 'Duyurular content',
  eatery_menu: 'Eatery menu',
  eatery_partner_ids: 'Eatery ids',
  feeds_freshness: 'Feeds',
  watchdog: 'Watchdog',
  ktff_scores: 'KTFF scores',
}

export const CODES = {
  hotels_list_old: ada('Hotels: KITOB list over 1 year old'),
  novest_sync_stale: ada('Novest: sync stale'),
  novest_photos_missing: ada('Novest: >10% listings photo-less'),
  novest_photo_policy: ada('Novest: photo-hide policy off'),
  novest_contact_text: ada('Novest: contact data in text'),
  duty_push_stale: ada('Duty push: none sent in 36 h'),
  duty_send_once: { ...ada('Duty push: re-sent/failed batch'), allowsOld: true },
  notify_below: { ...ada('Admin/provider alerts below 95%'), allowsOld: true },
  cars_queue_old: ada('Cars: approval >48 h'),
  cars_expiry_cron: ada('Cars: expiry cron not running'),
  cars_cleanup_late: ada('Cars: photo cleanup late'),
  cars_photo_meta: ada('Cars: photo carries GPS/Exif'),
  duyurular_fetch_gap: ada('Duyurular: no fetch in 2 h'),
  duyurular_many_down: { label: 'Duyurular: {n} sites down', kinds: ['outside', 'ada'], allowsN: true },
  duyurular_cert: { label: 'Duyurular: site certificate changed', kinds: ['outside'] },
  duyurular_no_new: { ...ada('Duyurular: no new item since {at}'), allowsAt: true },
  // the fetch-running variant is its own code so labels stay fixed; "none new … fetch ok" keeps it within LABEL_MAX
  duyurular_no_new_fetch_ok: { ...ada('Duyurular: none new since {at}, fetch ok'), allowsAt: true },
  duyurular_banner: ada('Duyurular: banner unreadable'),
  duyurular_fetch_red: ada('Duyurular: fetch run red'),
  duyurular_fetch_red_streak: { ...ada('Duyurular: 2 fetch runs red'), allowsOld: true },
  duyurular_runs_unreadable: { label: 'Duyurular: GitHub runs unreadable', kinds: ['outside', 'ada'] },
  duy_visible_low: ada('Duyurular: few visible'),
  duy_newest_old: ada('Duyurular: newest >7 days'),
  duy_anon_mismatch: ada('Duyurular: app count mismatch'),
  // the six eatery codes below may carry `item` (a partner slug); `labelItem` is the NAMED wording the Data-jobs push uses for it
  eatery_menu_old: { ...ada('Eatery: menu check overdue'), allowsAt: true, allowsItem: true, labelItem: 'Eatery: {item} menu {days} days old' },
  eatery_site_down: { label: 'Eatery: partner site unreadable', kinds: ['outside'], allowsItem: true, labelItem: 'Eatery: {item} site unreadable' },
  eatery_site_read: { ...ada('Eatery: partner site read broken'), allowsItem: true, labelItem: 'Eatery: {item} site read broken' },
  eatery_id_gone: { ...ada('Eatery: cart id gone'), allowsItem: true, labelItem: 'Eatery: {item} cart id gone' },
  eatery_no_id: { ...ada('Eatery: item has no id'), allowsItem: true, labelItem: 'Eatery: {item} item has no id' },
  eatery_no_reader: { ...ada('Eatery: no site reader'), allowsItem: true, labelItem: 'Eatery: {item} has no site reader' },
  eatery_db_read: ada('Eatery: menu read failed'),
  feed_stale_gise: ada('Gişe Kıbrıs: no sync 48 h'),
  feed_stale_duyurular: ada('Duyurular: no sync 48 h'),
  feed_stale_novest: ada('Novest photos: no sync 48 h'),
  // not in the first spec list: check-feed-freshness also judges daily-health's own last run
  feed_stale_daily_health: ada('Daily-health: no run 48 h'),
  feed_unreadable: { label: 'Feeds: GitHub API unreadable', kinds: ['outside', 'ada'] },
  watchdog_late: ada('Watchdog silent 3 h+'),
  ktff_score_missing: ada('KTFF: match without score 6 h+'),
  health_setup_failed: ada('Health job setup failed'),
  unlisted_check: ada('Unlisted check'),
}
for (const [key, name] of Object.entries(CHECK_KEYS)) CODES[`${key}_could_not_run`] = ada(`${name}: check could not run`)

const CODE_RE = /^[a-z0-9_]{1,48}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const ITEM_KEYS = new Set(['code', 'kind', 'n', 'at', 'since', 'old_from', 'clears_on', 'item'])
const SLUG_RE = /^[a-z0-9-]{1,64}$/
export const isDate = s => typeof s === 'string' && DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s

export function validateItem(item) {
  const p = []
  if (!item || typeof item !== 'object' || Array.isArray(item)) return ['item is not an object']
  for (const k of Object.keys(item)) if (!ITEM_KEYS.has(k)) p.push('unknown field')
  const spec = typeof item.code === 'string' && CODE_RE.test(item.code) && Object.hasOwn(CODES, item.code) ? CODES[item.code] : undefined
  if (!spec) return [...p, 'code not in the closed list']
  if (!spec.kinds.includes(item.kind)) p.push('kind not allowed for this code')
  if (spec.allowsN) {
    if (!Number.isInteger(item.n) || item.n < 1 || item.n > 999) p.push('n must be an integer 1..999')
  } else if (item.n !== undefined) p.push('n not allowed on this code')
  if (spec.allowsAt) {
    if (item.at !== undefined && !isDate(item.at)) p.push('at must be YYYY-MM-DD')
  } else if (item.at !== undefined) p.push('at not allowed on this code')
  if (spec.allowsItem) {
    if (item.item !== undefined && !(typeof item.item === 'string' && SLUG_RE.test(item.item))) p.push('item must be a partner slug')
  } else if (item.item !== undefined) p.push('item not allowed on this code')
  if (item.kind === 'outside') {
    if (!isDate(item.since)) p.push('outside needs since YYYY-MM-DD')
  } else if (item.since !== undefined) p.push('since only on outside')
  if (spec.allowsOld) {
    const has = item.old_from !== undefined || item.clears_on !== undefined
    if (has) {
      if (!isDate(item.old_from)) p.push('old_from must be YYYY-MM-DD')
      if (!(isDate(item.clears_on) || item.clears_on === 'by_hand')) p.push('clears_on must be YYYY-MM-DD or by_hand')
    }
  } else if (item.old_from !== undefined || item.clears_on !== undefined) p.push('old fields not allowed on this code')
  if (spec.label.length > LABEL_MAX) p.push(`label over ${LABEL_MAX} chars`)
  if (spec.labelItem && spec.labelItem.length > LABEL_MAX) p.push(`named label over ${LABEL_MAX} chars`)
  return p
}

export function verdictPath(check, env = process.env) {
  return env.HEALTH_VERDICT_DIR ? join(env.HEALTH_VERDICT_DIR, `${check}.json`) : null
}

const safeCode = c => (typeof c === 'string' && CODE_RE.test(c) ? c : 'invalid')

export function writeVerdict(check, items, { env = process.env, strict = false } = {}) {
  if (!env.HEALTH_VERDICT_DIR) return { written: false, dropped: 0 }
  const warn = what => console.log(`::warning title=health verdict::${what}`)
  if (!Object.hasOwn(CHECK_KEYS, check)) {
    if (strict) throw new Error('unknown check key')
    warn('unknown check key, verdict not written')
    return { written: false, dropped: 0 }
  }
  const good = []
  let dropped = 0
  for (const it of Array.isArray(items) ? items : []) {
    const errs = validateItem(it)
    if (!errs.length) { good.push(it); continue }
    if (strict) throw new Error(`invalid verdict item (${safeCode(it?.code)}): ${errs.join('; ')}`)
    dropped++
    warn(`invalid item dropped, code ${safeCode(it?.code)}`)
  }
  try {
    mkdirSync(env.HEALTH_VERDICT_DIR, { recursive: true })
    writeFileSync(verdictPath(check, env), JSON.stringify({ check, items: good }, null, 2) + '\n')
  } catch {
    if (strict) throw new Error('verdict file not writable')
    warn(`verdict for ${check} not written`)
    return { written: false, dropped }
  }
  return { written: true, dropped }
}

// ── dates and old-event helpers ──────────────────────────────────────────────
export const dateOf = v => new Date(typeof v === 'number' ? v : Date.parse(v)).toISOString().slice(0, 10)
export const today = (now = Date.now()) => dateOf(now)
export const addMs = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString()

export function isOldEvent(isoList, now = Date.now(), minAgeMs = DAY) {
  return isoList.length > 0 && isoList.every(t => now - Date.parse(t) > minAgeMs)
}
export function oldStamp(newestEventIso, windowMs) {
  return { old_from: dateOf(newestEventIso), clears_on: windowMs == null ? 'by_hand' : dateOf(addMs(newestEventIso, windowMs)) }
}

export function notifyClearsOn(events, { now = Date.now(), threshold = 0.95, windowDays = 30 } = {}) {
  for (let d = 0; d <= windowDays; d++) {
    const at = now + d * DAY
    const inWin = events.filter(e => Date.parse(e.at) > at - windowDays * DAY)
    const ok = inWin.filter(e => e.ok).length
    if (!inWin.length || ok / inWin.length >= threshold) return dateOf(at)
  }
  return null
}

// HTTP 5xx, 429 (they are refusing) and network/timeout-class failures are the world's; a 4xx (permissions),
// an unreadable body, a missing token or a truncated read are ours. An "HTTP nnn" message is judged by its status
// alone, so a word in the response body can never make it outside. Any unclear case is ADA.
export function isOutsideError(msg) {
  const m = msg || ''
  if (/^HTTP \d/.test(m)) return /^HTTP (5\d\d|429)\b/.test(m)
  return /^(fetch failed|network error)|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|UND_ERR_\w*TIMEOUT|^TimeoutError/.test(m)
}

// ── rendering ────────────────────────────────────────────────────────────────
const ddmm = d => `${d.slice(8, 10)}.${d.slice(5, 7)}`

// ── partner names (public partners only) ─────────────────────────────────────
// names.json = { <slug>: <display name> } next to the verdict files. The check scripts write a name ONLY for a partner a
// logged-out visitor can see (scripts/lib/eatery-public.mjs: anon read + is_active + not in NAME_HOLD + ungated or in NAME_SHIPPED with its flag on); the collector reads it to name the issue line.
// It is never uploaded and never sent to the database (the DB looks names up itself, 20261253). Same sanitising as the SQL
// renderer (health-item-name.mjs, the exact twin of public.data_job_item_name()): only letters, digits and & ' , stay; everything else
// ("@", "://", ".", control and bidi characters) becomes a space, so the issue line shows exactly what the push shows and GitHub
// can turn nothing in it into a mention or a link. Over 30 characters -> 29 + '…'.
export const NAMES_FILE = 'names.json'
export { NAME_MAX }
export function readNames(env = process.env) {
  const out = Object.create(null)
  const p = env.HEALTH_VERDICT_DIR ? join(env.HEALTH_VERDICT_DIR, NAMES_FILE) : null
  if (!p || !existsSync(p)) return out
  try {
    const o = JSON.parse(readFileSync(p, 'utf8'))
    if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) if (SLUG_RE.test(k) && typeof v === 'string' && cleanItemName(v) === v) out[k] = v
  } catch { /* unreadable = no names = generic labels */ }
  return out
}
// entries = { slug: rawName }; merges into the file (two checks write it, one after the other). Never throws.
export function writeNames(entries, { env = process.env } = {}) {
  if (!env.HEALTH_VERDICT_DIR) return { written: false }
  const merged = { ...readNames(env) }
  for (const [slug, raw] of Object.entries(entries)) {
    const n = cleanItemName(raw)
    if (SLUG_RE.test(slug) && n) merged[slug] = n
  }
  try {
    mkdirSync(env.HEALTH_VERDICT_DIR, { recursive: true })
    writeFileSync(join(env.HEALTH_VERDICT_DIR, NAMES_FILE), JSON.stringify(merged, null, 2) + '\n')
    return { written: true }
  } catch {
    console.log('::warning title=health verdict::partner names not written')
    return { written: false }
  }
}

// Whole UTC days from a YYYY-MM-DD to another; null when either is not a real date.
export const daysBetween = (from, to) => (isDate(from) && isDate(to) ? Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) : null)

// names = { slug: cleanItemName(name) } (optional). A named wording needs: the code's labelItem, an item slug with a name in `names`,
// and {days} filled from `at` (not future). Anything missing -> the generic label, exactly as before.
export function labelOf(item, names, todayStr = today()) {
  const spec = CODES[item.code]
  let l = spec.label
  let shown = null
  if (spec.labelItem && typeof item.item === 'string' && names && Object.hasOwn(names, item.item) && cleanItemName(names[item.item]) === names[item.item]) {
    let named = spec.labelItem
    let ok = true
    if (named.includes('{days}')) {
      const d = daysBetween(item.at, todayStr)
      if (d === null || d < 0) ok = false
      else named = named.replace('{days}', String(d))
    }
    if (ok) { l = named; shown = names[item.item] }
  }
  if (item.at) l = l.replace('{at}', item.at)
  else l = l.replace(' since {at}', '')
  l = l.replace('{n}', item.n ?? '')
  return shown === null ? l : l.replace('{item}', () => shown) // last, like the SQL: a name never meets another placeholder
}

export function renderItem(item, todayStr = today(), names) {
  const label = labelOf(item, names, todayStr)
  if (item.kind === 'outside') {
    const d = Math.floor((Date.parse(`${todayStr}T00:00:00Z`) - Date.parse(`${item.since}T00:00:00Z`)) / DAY)
    return d >= NEEDS_ACTION_DAYS ? `outside: ${label}, ${d} days, needs action` : `outside: ${label}, since ${ddmm(item.since)}`
  }
  if (item.old_from) return `ADA: ${label}, old event ${ddmm(item.old_from)}, ${item.clears_on === 'by_hand' ? 'clears by hand' : `clears ${ddmm(item.clears_on)}`}`
  return `ADA: ${label}`
}

// Identical lines print once (the SQL renderer does the same): two partners both unnamed read as one generic line.
export function renderItems(items, todayStr = today(), names) {
  const lines = [...items.filter(i => i.kind === 'outside'), ...items.filter(i => i.kind !== 'outside')].map(i => renderItem(i, todayStr, names))
  return [...new Set(lines)]
}
