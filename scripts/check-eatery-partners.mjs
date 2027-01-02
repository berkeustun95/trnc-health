#!/usr/bin/env node
// ─── Eatery (Yeme-İçme) partner guard ───────────────────────────────────────
//
//   --daily: daily-health mode. IGNORES the flags and every other check: reads all eatery_partners rows the ANON key
//     can see (RLS = exactly the ACTIVE ones, so inactive partners are ignored by construction) and fails if any
//     has menu_verified_on missing, invalid, in the future or older than 30 days. Zero active partners = OK.
//     No env/network/HTTP success = fail closed. Needs EXPO_PUBLIC_SUPABASE_URL + _ANON_KEY (no service key).
//     A partner in SITE_MENUS (lib/eatery-site-menu.mjs) is also compared with its own website's menu: the same = no age limit,
//     a difference = red, website unreadable = a warning and the 30-day limit applies. Read-only: the fix is a migration.
//     With `hours` there, the website's stated opening hours are compared with opening_hours too: a different day = red
//     (the fix is Admin → Restaurant hours), unreadable = a warning only. Read-only.
//   --strict-staleness: menu_verified_on older than 30 days FAILS in the full DB half; default = warning only
//   npm run eatery:check               full: offline half + DB half (only when a flag is true)
//   node scripts/check-eatery-partners.mjs --offline    offline half only (pre-push; no .env, no network)
//
// OFFLINE: (a) EATERY_LIVE / CRUNCHY_EXPRESS_LIVE declared, never partner-live in a dark section,
//   and baselined in check-module-flags.mjs with the same value; (b) the redesign.js gate
//   expressions have their canonical shape (EATERY_PREVIEW_DATA = dev || Preview build, nothing
//   else); (c) constants/eateryPreview.js placeholders are reachable only through a require()
//   guarded by EATERY_PREVIEW_DATA; (d) every EATERY_GATES key is a seeded slug; (e) production keeps
//   the is_active filter: the loader drops `.eq('is_active', true)` ONLY under !EATERY_PREVIEW_DATA, and it
//   is the only app reader of the eatery tables (20261119 lets the previewer account read inactive rows, so
//   in production the client filter is the only thing keeping them out of every build).
// DB (full mode, a flag true only): the live partner is visible to anon, active, complete and its
//   menu is verified within MENU_MAX_AGE_DAYS. Fails closed on a missing key or any HTTP error.
//
// Every check is a FUNCTION; each run feeds it a synthetic bad input that must fail (and a good one
// that must pass). A control that misbehaves fails the guard. Counts of what was checked are printed.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeVerdict, validateItem, writeNames, isDate } from './lib/health-verdict.mjs'
import { stripComments, parseFlags, parseGates, FLAG_KEYS, publicPartners, holdProblems, shippedProblems, partnerLabel, NAME_HOLD, NAME_SHIPPED } from './lib/eatery-public.mjs'
import { SITE_MENUS, MAX_SITE_BYTES, MAX_DIFF_LINES, menuUsesDataFile, menuShowsPlainPrice, parseSiteMenu, compareSiteMenu, hoursFileIsUsed, parseSiteHours, compareSiteHours } from './lib/eatery-site-menu.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OFFLINE = process.argv.includes('--offline')
// daily-health calls this: a stale menu is a hard failure there, a warning in the ota chain (a hotfix OTA must not be blocked by it)
const STRICT = process.argv.includes('--strict-staleness')
const DAILY = process.argv.includes('--daily')
const MENU_MAX_AGE_DAYS = 30
const problems = []
const warnings = []
let assertions = 0
let controls = 0

const read = p => readFileSync(resolve(ROOT, p), 'utf8')
const norm = s => s.replace(/\s+/g, ' ').trim()
const assert = (list, label) => { assertions++; for (const p of list) problems.push(`${label}: ${p}`) }
// A control: `bad` must produce problems, `good` must produce none.
const mustFail = (name, list) => { controls++; if (!list.length) problems.push(`CONTROL ${name}: a bad input passed — this check is dead`) }
const mustPass = (name, list) => { controls++; if (list.length) problems.push(`CONTROL ${name}: a good input failed (${list.join(' | ')}) — this check would cry wolf`) }

// ─── (a) flags ──────────────────────────────────────────────────────────────

function parseExpectedScalars(guardText) {
  const code = stripComments(guardText)
  const m = code.match(/const\s+EXPECTED_SCALARS\s*=\s*\{([\s\S]*?)\n\}/)
  const out = {}
  if (!m) return null
  for (const x of m[1].matchAll(/([A-Z0-9_]+)\s*:\s*(true|false)/g)) out[x[1]] = x[2] === 'true'
  return out
}
function flagProblems(flags, expected) {
  const out = []
  for (const k of FLAG_KEYS) if (!(k in flags)) out.push(`${k} is not declared as 'export const ${k} = true|false' in constants/flags.js`)
  if (flags.CRUNCHY_EXPRESS_LIVE === true && flags.EATERY_LIVE !== true) out.push('CRUNCHY_EXPRESS_LIVE is true while EATERY_LIVE is not — a partner live inside a dark section')
  if (!expected) out.push('could not find EXPECTED_SCALARS in scripts/check-module-flags.mjs')
  else for (const k of FLAG_KEYS) {
    if (!(k in expected)) out.push(`${k} is missing from EXPECTED_SCALARS in scripts/check-module-flags.mjs`)
    else if (k in flags && expected[k] !== flags[k]) out.push(`${k} is ${flags[k]} in flags.js but ${expected[k]} in EXPECTED_SCALARS`)
  }
  return out
}

// ─── (b) redesign.js ────────────────────────────────────────────────────────
const DEV = "(typeof __DEV__ !== 'undefined' && __DEV__)"
const CANON = {
  EATERY_PREVIEW_DATA: `${DEV} || IS_PREVIEW_BUILD`,
  EATERY: `EATERY_LIVE || ${DEV} || (IS_PREVIEW_BUILD && EATERY_PREVIEW)`,
  CRUNCHY_EXPRESS: `CRUNCHY_EXPRESS_LIVE || ${DEV} || (IS_PREVIEW_BUILD && CRUNCHY_EXPRESS_PREVIEW)`,
}
function redesignProblems(text) {
  const code = stripComments(text)
  const out = []
  const seen = {}
  for (const [name, want] of Object.entries(CANON)) {
    const m = code.match(new RegExp(`^export\\s+const\\s+${name}\\s*=\\s*(.+)$`, 'm'))
    if (!m) { out.push(`export const ${name} is missing from constants/redesign.js`); continue }
    const got = norm(m[1].replace(/;\s*$/, ''))
    if (got !== want) out.push(`${name} = ${got}   — expected exactly: ${want}`)
  }
  for (const name of ['EATERY_PREVIEW', 'CRUNCHY_EXPRESS_PREVIEW']) {
    const m = code.match(new RegExp(`^const\\s+${name}\\s*=\\s*(true|false)\\s*;?\\s*$`, 'm'))
    if (!m) out.push(`const ${name} is not declared as a boolean`)
    else seen[name] = m[1]
  }
  out.seen = seen
  return out
}

// ─── (c) eateryPreview import rule ──────────────────────────────────────────
// Accepted, and only these two shapes (comments stripped):
//   EATERY_PREVIEW_DATA ? require('<rel>/constants/eateryPreview') : …     (also `&&`)
//   if (EATERY_PREVIEW_DATA) { … require('<rel>/constants/eateryPreview') … }   (braced block)
// plus: the file imports EATERY_PREVIEW_DATA from constants/redesign. Anything else that mentions
// the module (ES import, export … from, import(), unguarded require, wrong condition) is red.
const REQ = String.raw`require\(\s*(['"])(?:\.{1,2}/)+(?:[\w.-]+/)*(?:constants/)?eateryPreview(?:\.js)?\1\s*\)`
const SHAPE_A = new RegExp(String.raw`\bEATERY_PREVIEW_DATA\s*(?:\?|&&)\s*${REQ}`, 'g')
const SHAPE_B_HEAD = /\bif\s*\(\s*EATERY_PREVIEW_DATA\s*\)\s*\{/g
function importerProblems(text, who) {
  const code = stripComments(text)
  const out = []
  const mentions = [...code.matchAll(/eateryPreview/g)].map(m => m.index)
  if (!mentions.length) return out
  const spans = []
  for (const m of code.matchAll(SHAPE_A)) spans.push([m.index, m.index + m[0].length])
  for (const h of code.matchAll(SHAPE_B_HEAD)) {
    let depth = 1, i = h.index + h[0].length
    while (i < code.length && depth > 0) { if (code[i] === '{') depth++; else if (code[i] === '}') depth--; i++ }
    const body = code.slice(h.index + h[0].length, i)
    for (const r of body.matchAll(new RegExp(REQ, 'g'))) spans.push([h.index + h[0].length + r.index, h.index + h[0].length + r.index + r[0].length])
  }
  const bad = mentions.filter(ix => !spans.some(([a, b]) => ix >= a && ix < b))
  if (bad.length) {
    const line = code.slice(0, bad[0]).split('\n').length
    out.push(`${who}:${line} references eateryPreview outside a require() guarded by EATERY_PREVIEW_DATA (${bad.length} unguarded mention(s))`)
  }
  if (!/import\s*\{[^}]*\bEATERY_PREVIEW_DATA\b[^}]*\}\s*from\s*['"][^'"]*\/redesign(?:\.js)?['"]/.test(code))
    out.push(`${who} references eateryPreview but does not import EATERY_PREVIEW_DATA from constants/redesign`)
  return out
}
const SCAN = ['App.js', 'screens', 'components', 'constants', 'utils', 'hooks', 'lib']
function listSource() {
  const files = []
  const walk = p => {
    const abs = resolve(ROOT, p)
    if (!existsSync(abs)) return
    if (statSync(abs).isDirectory()) {
      for (const e of readdirSync(abs)) { if (e !== 'node_modules') walk(join(p, e)) }
    } else if (/\.(js|jsx|ts|tsx)$/.test(p)) files.push(p)
  }
  SCAN.forEach(walk)
  return files
}

// ─── (e) production is_active filter + single reader ───────────────────────
const FILTER = "if (!EATERY_PREVIEW_DATA) q = q.eq('is_active', true)"
function loaderFilterProblems(text) {
  const src = norm(stripComments(text))
  const out = []
  const reads = src.split(".from('eatery_partners')").length - 1
  if (reads !== 1) out.push(`expected exactly 1 .from('eatery_partners') in the loader, found ${reads}`)
  const at = src.indexOf(FILTER)
  if (at < 0 || src.indexOf(FILTER, at + 1) >= 0) out.push(`expected exactly once: ${FILTER}`)
  else {
    const from = src.indexOf(".from('eatery_partners')"), awaitQ = src.indexOf('await q')
    if (!(from >= 0 && from < at && awaitQ > at)) out.push('the is_active filter must sit between the query and its await')
  }
  return out
}
const READ_RE = /\.from\(\s*(['"])eatery_(partners|menu_items|photos)\1\s*\)/
function readerProblems(byFile) {
  const out = []
  for (const [f, text] of Object.entries(byFile)) {
    if (f === 'utils/loadEateryPartners.js') continue
    if (READ_RE.test(stripComments(text))) out.push(`${f} reads an eatery table directly; go through utils/loadEateryPartners.js (it keeps the production is_active filter)`)
  }
  return out
}

// ─── (f) contact numbers: one door ─────────────────────────────────────────
// Every phone/WhatsApp an eatery screen dials or messages comes out of eateryContactNumbers (constants/eatery.js), which
// swaps in the Preview test number. A direct partner.phone / partner.whatsapp read, or a hand-built tel: / wa.me link,
// in any other eatery file would let a Preview tap reach a real shop.
const CONTACT_FN = /export function eateryContactNumbers[\s\S]*?\n\}\n/
const CONTACT_READ = /\??\.\s*(?:phone|whatsapp)\b|\[\s*['"](?:phone|whatsapp)['"]\s*\]/
const LINK_BUILD = /\btel:|wa\.me\//  // only constants/eatery.js (eateryContacts, orderWhatsAppUrl) builds links, from the numbers
// Reading the RESULT of the one door (nums.phone, partnerContactNumbers(p).whatsapp) is the point, not a leak.
const RESULT_READ = /(?:\bnums\??|\bpartnerContactNumbers\([^)]*\))\??\.(?:phone|whatsapp)\b/g
// Any file that touches the eatery partner rows or the door is in scope, whatever its name.
const USES_DOOR = /\b(?:eateryContacts|partnerContactNumbers|effectiveWhatsapp)\b/
// A loadEateryPartners caller is in scope unless every call passes a literal column list with no phone / whatsapp
// (it then cannot hold a contact: HomeScreen's tile row).
function readsPartnerRows(text) {
  const calls = [...stripComments(text).matchAll(/\bloadEateryPartners\s*\(\s*((['"`])[^'"`]*\2|[^)]*)/g)].filter(m => m.index === undefined || !/import/.test(text.slice(Math.max(0, m.index - 20), m.index)))
  if (!/\bloadEateryPartners\b/.test(text)) return false
  if (!calls.length) return true
  return calls.some(m => !/^(['"`])[^'"`]*\1/.test(m[1].trim()) || /phone|whatsapp/i.test(m[1]))
}
const DESTRUCTURE = /\{[^{}]*\b(?:phone|whatsapp)\b[^{}]*\}\s*=\s*[\w.?]*(?:partner|row|p)\b(?!\w)/i
function contactsSecondArgs(code) {
  const bad = []
  for (const m of code.matchAll(/(?<!function\s)(?<![\w.])eateryContacts\s*\(/g)) {
    let depth = 1, i = m.index + m[0].length, arg = '', args = []
    for (; i < code.length && depth > 0; i++) {
      const c = code[i]
      if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) break }
      if (c === ',' && depth === 1) { args.push(arg.trim()); arg = ''; continue }
      arg += c
    }
    args.push(arg.trim())
    if (!/^(?:nums\b|partnerContactNumbers\()/.test(args[1] || '')) bad.push(args[1] ?? '(missing)')
  }
  return bad
}
function contactReadProblems(byFile) {
  const out = []
  for (const [f, text] of Object.entries(byFile)) {
    if (!/eatery/i.test(f) && !USES_DOOR.test(text) && !readsPartnerRows(text)) continue
    let code = stripComments(text).replace(RESULT_READ, '')
    if (f === 'constants/eatery.js') code = code.replace(CONTACT_FN, '')
    const m = code.match(CONTACT_READ) || (f === 'constants/eatery.js' ? null : code.match(LINK_BUILD))
    if (m) out.push(`${f} touches a partner contact directly (${m[0].trim()}); go through eateryContactNumbers(partner, …)`)
    const d = code.match(DESTRUCTURE)
    if (d) out.push(`${f} destructures a partner contact (${d[0].trim()}); go through eateryContactNumbers(partner, …)`)
    for (const arg of contactsSecondArgs(code)) out.push(`${f} calls eateryContacts with a 2nd argument that is not nums / partnerContactNumbers(…): ${arg}`)
  }
  return out
}

// Test taps (Preview, dev) must not reach contact_events: every logContactEvent call in an eatery screen sits behind CONTACT_LOGGING.
function logGateProblems(byFile) {
  const out = []
  for (const [f, text] of Object.entries(byFile)) {
    if (!/eatery/i.test(f)) continue
    const code = stripComments(text)
    const calls = [...code.matchAll(/\blogContactEvent\s*\(/g)].filter(m => !/import[^\n]*$/.test(code.slice(0, m.index).split('\n').pop()))
    for (const m of calls) if (!/\bCONTACT_LOGGING\s*&&\s*[^\n;]*$/.test(code.slice(0, m.index).split('\n').pop())) out.push(`${f} calls logContactEvent without CONTACT_LOGGING && on the same line`)
  }
  return out
}

// ─── (d) sponsored slug ─────────────────────────────────────────────────────
// Only top-level seeds count: the migration's verification DO blocks insert throwaway probe rows
// (zz-on, zz-off, …) that are rolled back, and must never satisfy the gate-slug check.
function seededSlugs(rawSql) {
  const sql = rawSql.replace(/\bDO\s+(\$[A-Za-z_]*\$)[\s\S]*?\1\s*;/gi, '')
  const slugs = []
  for (const ins of sql.matchAll(/insert\s+into\s+(?:public\.)?eatery_partners\s*\(([^)]*)\)\s*values/gi)) {
    const cols = ins[1].split(',').map(c => c.trim().toLowerCase())
    const si = cols.indexOf('slug')
    if (si < 0) continue
    const v = sql.slice(ins.index + ins[0].length)
    let depth = 0, inStr = false, field = '', fields = []
    for (let i = 0; i < v.length; i++) {
      const c = v[i]
      if (!inStr && depth === 0 && c === ';') break
      if (inStr) { field += c; if (c === "'") { if (v[i + 1] === "'") { field += "'"; i++ } else inStr = false } continue }
      if (c === "'") { inStr = true; field += c; continue }
      if (c === '(') { depth++; if (depth === 1) { fields = []; field = ''; continue } }
      if (c === ')') { depth--; if (depth === 0) { fields.push(field.trim()); const m = (fields[si] || '').match(/^'([^']*)'$/); if (m) slugs.push(m[1]); field = ''; continue } }
      if (c === ',' && depth === 1) { fields.push(field.trim()); field = ''; continue }
      if (depth >= 1) field += c
    }
  }
  return slugs
}
function slugProblems(slug, seeded) {
  const out = []
  if (!/^[a-z0-9-]+$/.test(slug)) out.push(`gate slug '${slug}' does not match ^[a-z0-9-]+$`)
  if (!seeded.includes(slug)) out.push(`gate slug '${slug}' is not a seeded slug in the eatery migration (seeded: ${seeded.join(', ') || 'none'})`)
  return out
}

// ─── DB half: pure row evaluation ───────────────────────────────────────────
function partnerProblems(row, todayISO, strict = false, warn = warnings) {
  const out = []
  if (row.is_active !== true) out.push('is_active is not true')
  if (row.lat == null || row.lng == null) out.push('lat/lng missing')
  if (!row.logo_path) out.push('logo_path missing')
  const items = row.eatery_menu_items?.[0]?.count ?? 0
  if (!(items >= 1 || row.menu_url)) out.push('no menu: 0 menu items and no menu_url')
  const d = row.menu_verified_on
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) out.push(`menu_verified_on missing or invalid (${d})`)
  else {
    const age = Math.round((Date.parse(todayISO) - Date.parse(d)) / 86400000)
    if (age < 0) out.push(`menu_verified_on ${d} is in the future`)
    else if (age > MENU_MAX_AGE_DAYS) (strict ? out : warn).push(`menu_verified_on ${d} is ${age} days old (max ${MENU_MAX_AGE_DAYS})`)
  }
  return out
}

function loadEnv() {
  const out = {}
  try {
    for (const line of readFileSync(resolve(ROOT, '.env'), 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
  } catch { /* process.env only */ }
  return { ...out, ...process.env }
}
async function rest(base, key, path) {
  let res
  try { res = await fetch(`${base}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'count=exact' } }) }
  catch (e) { return { error: `network error: ${e.message}` } }
  const raw = await res.text()
  let body; try { body = JSON.parse(raw) } catch { body = raw.slice(0, 200) }
  if (!res.ok) return { error: `HTTP ${res.status} ${body?.code ?? ''} ${body?.message ?? (typeof body === 'string' ? body : '')}`.trim() }
  return { body, range: res.headers.get('content-range') }
}

// ─── --daily: active partners must have a fresh menu ────────────────────────
// Menu-age limit paused per slug (Berke 2026-12-05; vault 10-ada/2026-12-05_bidda-menu-check.md). Skips ONLY the age limit:
// a missing, invalid or future date stays red. Every run prints a ::warning:: per paused active partner so the pause stays
// visible. Delete the entry together with the partner.
const MENU_AGE_PAUSED = { 'bidda-badadez': '2026-12-05' }
// Pure: rows = [{ slug, menu_verified_on }] as the anon key sees them. Returns one line per offender. label = partnerLabel(pub):
// the anon key sees ACTIVE rows, but active is not public (module or gate flag off, NAME_HOLD), so the default hides everyone.
function dailyProblems(rows, todayISO, label = partnerLabel(), paused = MENU_AGE_PAUSED) {
  const out = []
  for (const r of rows) {
    const d = r.menu_verified_on
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) { out.push(`${label(r.slug)}: menu_verified_on missing or invalid (${d})`); continue }
    const age = Math.round((Date.parse(todayISO) - Date.parse(d)) / 86400000)
    if (age < 0) out.push(`${label(r.slug)}: menu_verified_on ${d} is in the future`)
    else if (age > MENU_MAX_AGE_DAYS && !Object.hasOwn(paused, r.slug)) out.push(`${label(r.slug)}: menu verified ${d}, ${age} days ago (max ${MENU_MAX_AGE_DAYS})`)
  }
  return out
}
// Items for the daily-health issue; `read` = a read failed. One item per overdue partner that is PUBLIC (`pub` = Map slug -> name,
// from publicPartners(): anon-visible, active, module + gate flags open) with a real past menu date: it carries `item` + `at`, so the
// push can say "<name> menu N days old". Every other offender (hidden partner, missing / garbage / future date) folds into ONE
// generic eatery_menu_old, exactly as before: a hidden partner is never named.
const SLUG_OK = /^[a-z0-9-]{1,64}$/
// A failed CONTROL means this check cannot be trusted, so it names nobody (same rule as check-eatery-partner-ids.mjs).
function pubForDaily(problems, rows, files) {
  return problems.some(p => p.startsWith('CONTROL')) ? new Map() : publicPartners(rows, files)
}
// `siteDiff` = a partner's website shows another menu or other hours: the generic item too (nothing is N days old, so no item + at).
function dailyItems(rows, todayISO, read = false, pub = new Map(), paused = MENU_AGE_PAUSED, siteDiff = false) {
  const items = read ? [{ code: 'eatery_db_read', kind: 'ada' }] : []
  let generic = siteDiff
  for (const r of rows) {
    if (!dailyProblems([r], todayISO, undefined, paused).length) continue
    const d = r.menu_verified_on
    if (pub.has(r.slug) && SLUG_OK.test(r.slug) && isDate(d) && d <= todayISO) items.push({ code: 'eatery_menu_old', kind: 'ada', item: r.slug, at: d })
    else generic = true
  }
  if (generic) items.push({ code: 'eatery_menu_old', kind: 'ada' })
  return items
}
// One file of the partner's website. Any failure is { error }: the caller falls back to the age limit.
async function fetchSiteFile(url) {
  let error
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise(r => setTimeout(r, SITE_RETRY_MS))
    try {
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'menu-check' } })
      if (!res.ok) { error = `HTTP ${res.status}`; await res.body?.cancel(); continue }
      const chunks = []
      let size = 0
      for await (const c of res.body) {
        size += c.length
        if (size > MAX_SITE_BYTES) return { error: 'the file is empty or too large' }
        chunks.push(c)
      }
      return { text: Buffer.concat(chunks).toString('utf8') }
    } catch (e) { error = e.name === 'TimeoutError' ? 'timeout' : 'network error' }
  }
  return { error }
}
const SITE_RETRY_MS = Number(process.env.EATERY_SITE_RETRY_MS ?? 3000)
function siteFrom(siteBase) {
  const mock = process.env.EATERY_SITE_MENU_URL   // the test's mock server, this machine only
  return /^http:\/\/127\.0\.0\.1:\d+\//.test(mock ?? '') ? mock : siteBase
}
// { diffs: [...] } | { unreadable: reason }
async function siteHoursVsAda(row) {
  const { base: siteBase, hours } = SITE_MENUS[row.slug]
  const from = siteFrom(siteBase)
  const user = await fetchSiteFile(`${from}${hours.usedBy}`)
  if (user.error) return { unreadable: user.error }
  if (!hoursFileIsUsed(user.text, hours.file)) return { unreadable: `the menu page no longer shows the message from ${hours.file}` }
  const got = await fetchSiteFile(`${from}${hours.file}`)
  if (got.error) return { unreadable: got.error }
  try { return { diffs: compareSiteHours(parseSiteHours(got.text), row.opening_hours) } } catch (e) { return { unreadable: e.message } }
}
// { diffs: [...] } | { unreadable: reason } | { dbError: reason }
async function siteVsAda(base, key, row) {
  const { base: siteBase, baseline } = SITE_MENUS[row.slug]
  const from = siteFrom(siteBase)
  const page = await fetchSiteFile(`${from}menu.js`)
  if (page.error) return { unreadable: page.error }
  if (!menuUsesDataFile(page.text)) return { unreadable: 'the menu page no longer reads data.js' }
  if (!menuShowsPlainPrice(page.text)) return { unreadable: 'the menu page changes the prices it shows' }
  const got = await fetchSiteFile(`${from}data.js`)
  if (got.error) return { unreadable: got.error }
  let site
  try { site = parseSiteMenu(got.text) } catch (e) { return { unreadable: e.message } }
  const r = await rest(base, key, `eatery_menu_items?select=name,price,is_available&partner_id=eq.${encodeURIComponent(row.id)}&order=id`)
  if (r.error || !Array.isArray(r.body)) return { dbError: r.error || 'non-array body' }
  const total = Number((r.range || '').split('/')[1])
  if (total !== r.body.length) return { dbError: `count ${total} vs ${r.body.length} rows received` }
  return { diffs: compareSiteMenu(site, JSON.parse(read(baseline)), r.body), dishes: site.dishes.length, updatedAt: site.updatedAt }
}
async function dailyMain() {
  console.log(`eatery guard — mode: daily (active partners, menu freshness <= ${MENU_MAX_AGE_DAYS} days)`)
  const today = new Date().toISOString().slice(0, 10)
  const ago = n => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10)
  mustFail('daily 31d stale', dailyProblems([{ slug: 'x', menu_verified_on: ago(31) }], today))
  mustPass('daily 30d fine', dailyProblems([{ slug: 'x', menu_verified_on: ago(30) }], today))
  mustFail('daily missing date', dailyProblems([{ slug: 'x', menu_verified_on: null }], today))
  mustFail('daily garbage date', dailyProblems([{ slug: 'x', menu_verified_on: 'soon' }], today))
  mustFail('daily future date', dailyProblems([{ slug: 'x', menu_verified_on: ago(-1) }], today))
  mustPass('daily no rows', dailyProblems([], today))
  const P = { x: '2026-12-05' }
  mustPass('daily paused 40d stale', dailyProblems([{ slug: 'x', menu_verified_on: ago(40) }], today, undefined, P))
  mustFail('daily paused missing date', dailyProblems([{ slug: 'x', menu_verified_on: null }], today, undefined, P))
  mustFail('daily paused future date', dailyProblems([{ slug: 'x', menu_verified_on: ago(-1) }], today, undefined, P))
  mustFail('daily pause is per slug', dailyProblems([{ slug: 'y', menu_verified_on: ago(40) }], today, undefined, P))
  mustFail('daily pause is not inherited', dailyProblems([{ slug: 'toString', menu_verified_on: ago(40) }], today, undefined, P))
  // every red path names itself; a green one does not
  const itemCodes = (rows, read) => dailyItems(rows, today, read).map(i => i.code).join()
  for (const [name, rows, read, want] of [['31d stale', [{ slug: 'x', menu_verified_on: ago(31) }], false, 'eatery_menu_old'], ['missing date', [{ slug: 'x', menu_verified_on: null }], false, 'eatery_menu_old'],
    ['future date', [{ slug: 'x', menu_verified_on: ago(-1) }], false, 'eatery_menu_old'], ['30d fine', [{ slug: 'x', menu_verified_on: ago(30) }], false, ''], ['read failed', [], true, 'eatery_db_read']]) {
    controls++; if (itemCodes(rows, read) !== want) problems.push(`CONTROL daily items ${name}: got "${itemCodes(rows, read)}", want "${want}"`)
    controls++; if (dailyItems(rows, today, read).flatMap(validateItem).length) problems.push(`CONTROL daily items ${name}: invalid item`)
  }
  // naming: public vs hidden (the flags and gates are the production app's, parsed from source like the offline half)
  const PUB_FLAGS = { flagsText: 'export const EATERY_LIVE = true\nexport const CRUNCHY_EXPRESS_LIVE = false\n', loaderText: "export const EATERY_GATES = { 'crunchy-express': CRUNCHY_EXPRESS }" }
  const FLAG_ON = PUB_FLAGS.flagsText.replace('CRUNCHY_EXPRESS_LIVE = false', 'CRUNCHY_EXPRESS_LIVE = true')
  const pRows = [{ slug: 'open-one', name: 'Open One', is_active: true }, { slug: 'off-one', name: 'Off One', is_active: false }, { slug: 'crunchy-express', name: 'Crunchy', is_active: true }]
  const pubOf = (rows, o = {}, hold = [], shipped = []) => publicPartners(rows, { ...PUB_FLAGS, ...o }, hold, shipped)
  const stale = slug => ({ slug, menu_verified_on: ago(32) })
  const named = (rows, pub) => dailyItems(rows, today, false, pub).map(i => JSON.stringify(i)).join('|')
  for (const [name, got, want] of [
    ['public + overdue is named with its date', named([stale('open-one')], new Map([['open-one', 'Open One']])), JSON.stringify({ code: 'eatery_menu_old', kind: 'ada', item: 'open-one', at: ago(32) })],
    ['hidden + overdue stays generic', named([stale('off-one')], new Map()), JSON.stringify({ code: 'eatery_menu_old', kind: 'ada' })],
    ['two hidden fold into one generic', named([stale('a'), stale('b')], new Map()), JSON.stringify({ code: 'eatery_menu_old', kind: 'ada' })],
    ['one item per public partner', named([stale('open-one'), stale('two-one')], new Map([['open-one', 'A'], ['two-one', 'B']])).split('|').length, 2],
    ['public with no date is generic (no days to print)', named([{ slug: 'open-one', menu_verified_on: null }], new Map([['open-one', 'A']])), JSON.stringify({ code: 'eatery_menu_old', kind: 'ada' })],
    ['public with a future date is generic', named([{ slug: 'open-one', menu_verified_on: ago(-1) }], new Map([['open-one', 'A']])), JSON.stringify({ code: 'eatery_menu_old', kind: 'ada' })],
    ['a fresh public partner makes no item', named([{ slug: 'open-one', menu_verified_on: ago(3) }], new Map([['open-one', 'A']])), ''],
    ['a slug the vocabulary rejects is generic', named([stale('Bad_Slug')], new Map([['Bad_Slug', 'A']])), JSON.stringify({ code: 'eatery_menu_old', kind: 'ada' })],
    ['public = an active, ungated row, the section open (positive control); a gated slug in neither list: nobody', [[...pubOf(pRows, {}, ['crunchy-express']).keys()].join(), pubOf(pRows).size], ['open-one', 0]],
    ['an ACTIVE held partner whose flag is TRUE on main is still NOT public (main runs ahead of the production OTA)', [...pubOf([{ slug: 'crunchy-express', name: 'C', is_active: true }], { flagsText: FLAG_ON }, ['crunchy-express']).keys()].join(), ''],
    ['a SHIPPED gated partner with its flag TRUE on main is public (positive control)', [...pubOf([{ slug: 'crunchy-express', name: 'C', is_active: true }], { flagsText: FLAG_ON }, [], ['crunchy-express']).keys()].join(), 'crunchy-express'],
    ['a SHIPPED gated partner with its flag FALSE on main is not public', [...pubOf(pRows, {}, [], ['crunchy-express']).keys()].join(), 'open-one'],
    ['a SHIPPED partner that is inactive is not public', pubOf([{ slug: 'crunchy-express', name: 'C', is_active: false }], { flagsText: FLAG_ON }, [], ['crunchy-express']).size, 0],
    ['a slug in BOTH lists: nobody is public', pubOf([{ slug: 'open-one', name: 'O', is_active: true }, { slug: 'crunchy-express', name: 'C', is_active: true }], { flagsText: FLAG_ON }, ['crunchy-express'], ['crunchy-express']).size, 0],
    ['a NAME_HOLD slug with no gate is not public (gate removed on main before the OTA)', [...pubOf([{ slug: 'crunchy-express', name: 'C', is_active: true }, { slug: 'open-one', name: 'O', is_active: true }], { loaderText: 'export const EATERY_GATES = {}' }, ['crunchy-express']).keys()].join(), 'open-one'],
    ['a gate key in neither list: nobody is public', pubOf([{ slug: 'open-one', name: 'O', is_active: true }], { loaderText: "export const EATERY_GATES = { 'crunchy-express': CRUNCHY_EXPRESS, 'new-one': CRUNCHY_EXPRESS }" }, [], ['crunchy-express']).size, 0],
    ['holdProblems names the unlisted gate key', holdProblems({ 'crunchy-express': 'X', 'new-one': 'X' }, [], ['crunchy-express']).map(m => /'new-one'/.test(m)), [true]],
    ['holdProblems names a slug in both lists', holdProblems({ 'crunchy-express': 'X' }, ['crunchy-express'], ['crunchy-express']).map(m => /both/.test(m)), [true]],
    ['holdProblems is silent when every gate key is held or shipped (positive control)', [holdProblems({ 'crunchy-express': 'X' }, ['crunchy-express'], []), holdProblems({ 'crunchy-express': 'X' }, [], ['crunchy-express'])], [[], []]],
    ['an ungated active partner with EATERY_LIVE true is public (positive control)', [...pubOf([{ slug: 'plain-one', name: 'P', is_active: true }], {}, [], ['crunchy-express']).keys()].join(), 'plain-one'],
    ['the real files: crunchy-express is public (shipped, flag on), and every real gate key is listed once', [[...publicPartners([{ slug: 'crunchy-express', name: 'C', is_active: true }], { flagsText: read('constants/flags.js'), loaderText: read('utils/loadEateryPartners.js') }).keys()].join(), holdProblems(parseGates(read('utils/loadEateryPartners.js'))).length], ['crunchy-express', 0]],
    ['the real loader file declares its gates and the real flags file its flags', [parseGates(read('utils/loadEateryPartners.js')) !== null, FLAG_KEYS.every(k => k in parseFlags(read('constants/flags.js')))], [true, true]],
    ['EATERY_LIVE false -> nobody is public', pubOf(pRows, { flagsText: FLAG_ON.replace('EATERY_LIVE = true', 'EATERY_LIVE = false') }, [], ['crunchy-express']).size, 0],
    ['a gate naming an unknown flag fails closed', pubOf([{ slug: 'x-one', name: 'X', is_active: true }], { flagsText: PUB_FLAGS.flagsText, loaderText: "export const EATERY_GATES = { 'x-one': MYSTERY }" }).size, 0],
    ...[['an unparseable entry beside a good one', "{ 'crunchy-express': CRUNCHY_EXPRESS, 'new-one': !NEW_ONE_LIVE }"], ['a && expression', "{ 'new-one': A && B }"], ['a spread', "{ 'crunchy-express': CRUNCHY_EXPRESS, ...EXTRA }"],
      ['a nested object', "{ 'crunchy-express': CRUNCHY_EXPRESS, 'new-one': { a: 1 } }"], ['a duplicate key', "{ 'crunchy-express': CRUNCHY_EXPRESS, 'crunchy-express': CRUNCHY_EXPRESS }"], ['an unterminated body', "{ 'crunchy-express': CRUNCHY_EXPRESS"]]
      .map(([n, body]) => [`${n} in EATERY_GATES fails closed: nobody is named`, pubOf([{ slug: 'new-one', name: 'N', is_active: true }, { slug: 'crunchy-express', name: 'C', is_active: true }], { flagsText: FLAG_ON, loaderText: `export const EATERY_GATES = ${body}` }).size, 0]),
    ['a trailing comma and a comment still parse (positive control)', JSON.stringify(parseGates("export const EATERY_GATES = {\n  // why\n  'crunchy-express': CRUNCHY_EXPRESS, /* x */\n}")), JSON.stringify({ 'crunchy-express': 'CRUNCHY_EXPRESS' })],
    ['the real loader gates parse to exactly the whitelisted shape', Object.values(parseGates(read('utils/loadEateryPartners.js')) || { x: 'BAD' }).every(f => FLAG_KEYS.includes(`${f}_LIVE`)), true],
    ['gates not found fails closed', pubOf(pRows, { loaderText: 'nothing here' }).size, 0],
    ['gates unreadable (a `!` entry) beside a held one: nobody', pubOf(pRows, { loaderText: "export const EATERY_GATES = { 'crunchy-express': !CRUNCHY_EXPRESS }" }).size, 0],
    ['a failed control names nobody (empty public map)', pubForDaily(['CONTROL x: dead'], pRows, PUB_FLAGS).size, 0],
    ['no failed control: the public partner is named (positive control)', [...pubForDaily([], pRows, PUB_FLAGS).keys()].join(), 'open-one'],
    ['log: a hidden partner prints as partner #N', dailyProblems([stale('off-one')], today, partnerLabel(new Map())).join(), `partner #1: menu verified ${ago(32)}, 32 days ago (max ${MENU_MAX_AGE_DAYS})`],
    ['log: the default label hides everyone', dailyProblems([stale('open-one'), { slug: 'off-one', menu_verified_on: null }, { slug: 'x-one', menu_verified_on: ago(-1) }], today).some(l => /open-one|off-one|x-one/.test(l)), false],
    ['log: a public partner keeps its slug (positive control)', dailyProblems([stale('open-one')], today, partnerLabel(new Map([['open-one', 'O']]))).join().startsWith('open-one: '), true],
    ['a non-control problem does not silence naming', [...pubForDaily(['truncated: count 3 vs 2 rows received'], pRows, PUB_FLAGS).keys()].join(), 'open-one'],
  ]) { controls++; if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`CONTROL daily naming ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }
  const E = loadEnv()
  const base = E.EXPO_PUBLIC_SUPABASE_URL, key = E.EXPO_PUBLIC_SUPABASE_ANON_KEY
  for (const [n, v] of [['EXPO_PUBLIC_SUPABASE_URL', base], ['EXPO_PUBLIC_SUPABASE_ANON_KEY', key]])
    if (!v) problems.push(`${n} not found (environment or .env) — failing closed`)
  let rows = []
  let dbRead = problems.some(p => p.includes('not found (environment or .env)'))
  if (base && key) {
    const r = await rest(base, key, 'eatery_partners?select=id,slug,name,is_active,menu_verified_on,opening_hours&order=slug')
    if (r.error) { problems.push(`eatery_partners query failed: ${r.error}`); dbRead = true }
    else if (!Array.isArray(r.body)) { problems.push('eatery_partners query returned a non-array body — failing closed'); dbRead = true }
    else {
      const total = Number((r.range || '').split('/')[1])
      if (Number.isNaN(total)) { problems.push(`content-range unreadable (${r.range}) — cannot prove nothing was truncated`); dbRead = true }
      else if (total !== r.body.length) { problems.push(`truncated: count ${total} vs ${r.body.length} rows received`); dbRead = true }
      else rows = r.body
    }
  }
  // Decided BEFORE anything is printed: which slugs this public log may show (a failed control = nobody).
  const pub = pubForDaily(problems, rows, { flagsText: read('constants/flags.js'), loaderText: read('utils/loadEateryPartners.js') })
  const label = partnerLabel(pub)
  let noAgeLimit = MENU_AGE_PAUSED
  let siteDiff = false
  if (!problems.length) {
    if (!rows.length) console.log('0 active partners visible to anon — nothing to check (OK; inactive partners are not returned by RLS)')
    for (const r of rows) {
      const age = r.menu_verified_on ? Math.round((Date.parse(today) - Date.parse(r.menu_verified_on)) / 86400000) : 'n/a'
      console.log(`active partner ${label(r.slug)}: menu_verified_on ${r.menu_verified_on ?? 'missing'} (${age} days)`)
    }
    for (const [slug, since] of Object.entries(MENU_AGE_PAUSED)) {
      if (rows.some(r => r.slug === slug)) console.log(`::warning title=Eatery menu::${label(slug)}: menu check paused since ${since} (30-day limit skipped; date still checked)`)
      else console.log('a menu pause entry matches no active partner: delete it from MENU_AGE_PAUSED in scripts/check-eatery-partners.mjs')
    }
    for (const r of rows.filter(x => Object.hasOwn(SITE_MENUS, x.slug))) {
      const s = await siteVsAda(base, key, r)
      if (s.dbError) { problems.push(`${label(r.slug)}: menu items not read: ${s.dbError}`); dbRead = true }
      else if (s.unreadable) console.log(`::warning title=Eatery menu::${label(r.slug)}: website menu not readable (${s.unreadable}); the ${MENU_MAX_AGE_DAYS}-day limit applies`)
      else if (s.diffs.length) {
        siteDiff = true
        if (pub.has(r.slug)) {
          for (const d of s.diffs.slice(0, MAX_DIFF_LINES)) problems.push(`${label(r.slug)}: ${d}`)
          if (s.diffs.length > MAX_DIFF_LINES) problems.push(`${label(r.slug)}: and ${s.diffs.length - MAX_DIFF_LINES} more`)
          console.log(`NEEDED from Berke: ${SITE_MENUS[r.slug].page} and ADA differ. The fix is a data migration he approves, with site-menu.json updated in the same PR; never edit site-menu.json alone.`)
        }
        else problems.push(`${label(r.slug)}: ${s.diffs.length} difference(s) between its website and ADA`)
      } else {
        noAgeLimit = { ...noAgeLimit, [r.slug]: today }
        console.log(`${label(r.slug)}: ADA matches the website today (${s.dishes} dishes, website menu dated ${s.updatedAt ?? 'unknown'})`)
      }
    }
    for (const r of rows.filter(x => SITE_MENUS[x.slug]?.hours)) {
      const h = await siteHoursVsAda(r)
      if (h.unreadable) console.log(`::warning title=Eatery hours::${label(r.slug)}: website hours not readable (${h.unreadable}); ADA's hours were not checked`)
      else if (!h.diffs.length) console.log(`${label(r.slug)}: ADA's opening hours match the website`)
      else {
        siteDiff = true
        if (pub.has(r.slug)) {
          for (const d of h.diffs) problems.push(`${label(r.slug)}: ${d}`)
          console.log('NEEDED from Berke: the website states other opening hours than ADA. The fix is Admin → Restaurant hours (admin_set_eatery_hours); this check writes nothing.')
        }
        else problems.push(`${label(r.slug)}: opening hours differ from its website on ${h.diffs.length} day(s)`)
      }
    }
    for (const p of dailyProblems(rows, today, label, noAgeLimit)) problems.push(p)
  }
  console.log(`summary: ${rows.length} active partner(s) checked, ${controls} controls, mode daily`)
  const items = dailyItems(rows, today, dbRead, pub, noAgeLimit, siteDiff)
  writeVerdict('eatery_menu', items)
  writeNames(Object.fromEntries(items.filter(i => i.item).map(i => [i.item, pub.get(i.item)])))
  if (problems.length) {
    console.error(`\n✗ eatery daily: ${problems.length} problem(s)`)
    for (const p of problems) console.error(`  - ${p}`)
    process.exit(1)
  }
  console.log('✓ eatery daily OK')
  process.exit(0)
}
if (DAILY) await dailyMain()

// ═══ RUN ═══════════════════════════════════════════════════════════════════
console.log(`eatery guard — mode: ${OFFLINE ? 'offline' : 'full'}${STRICT ? ' +strict-staleness' : ''}`)

// controls: flags
{
  const good = { EATERY_LIVE: false, CRUNCHY_EXPRESS_LIVE: false }
  mustPass('flags good', flagProblems(good, { ...good }))
  mustFail('flags partner live in dark section', flagProblems({ EATERY_LIVE: false, CRUNCHY_EXPRESS_LIVE: true }, { EATERY_LIVE: false, CRUNCHY_EXPRESS_LIVE: true }))
  mustFail('flags absent', flagProblems({ EATERY_LIVE: false }, { ...good }))
  mustFail('flags baseline mismatch', flagProblems(good, { EATERY_LIVE: true, CRUNCHY_EXPRESS_LIVE: false }))
  mustFail('flags baseline missing key', flagProblems(good, { EATERY_LIVE: false }))
  mustFail('flags declaration commented out', flagProblems(parseFlags('// export const EATERY_LIVE = false\nexport const CRUNCHY_EXPRESS_LIVE = false'), { ...good }))
}
// controls: redesign
{
  const ok = [
    "const EATERY_PREVIEW = true", "const CRUNCHY_EXPRESS_PREVIEW = false",
    `export const EATERY = ${CANON.EATERY}`, `export const CRUNCHY_EXPRESS = ${CANON.CRUNCHY_EXPRESS}`,
    `export const EATERY_PREVIEW_DATA = ${CANON.EATERY_PREVIEW_DATA}`,
  ].join('\n')
  mustPass('redesign good', redesignProblems(ok))
  mustFail('redesign PREVIEW_DATA = true', redesignProblems(ok.replace(CANON.EATERY_PREVIEW_DATA, 'true')))
  mustFail('redesign PREVIEW_DATA gains _LIVE', redesignProblems(ok.replace(`EATERY_PREVIEW_DATA = ${DEV}`, `EATERY_PREVIEW_DATA = EATERY_LIVE || ${DEV}`)))
  mustFail('redesign EATERY missing', redesignProblems(ok.replace(/export const EATERY = .*\n/, '')))
  mustFail('redesign PREVIEW not boolean', redesignProblems(ok.replace('EATERY_PREVIEW = true', 'EATERY_PREVIEW = 1')))
}
// controls: importer rule
{
  const imp = "import { EATERY_PREVIEW_DATA } from '../constants/redesign'\n"
  mustFail('importer ES import', importerProblems(imp + "import X from '../constants/eateryPreview'\n", 'ctl'))
  mustFail('importer export from', importerProblems(imp + "export * from './eateryPreview'\n", 'ctl'))
  mustFail('importer dynamic import()', importerProblems(imp + "const m = import('../constants/eateryPreview')\n", 'ctl'))
  mustFail('importer unguarded require', importerProblems(imp + "const X = require('../constants/eateryPreview')\n", 'ctl'))
  mustFail('importer wrong condition', importerProblems(imp + "if (__DEV__) { X = require('../constants/eateryPreview') }\n", 'ctl'))
  mustFail('importer guard only in a comment', importerProblems(imp + "// EATERY_PREVIEW_DATA ? \nconst X = require('../constants/eateryPreview')\n", 'ctl'))
  mustFail('importer guarded but no redesign import', importerProblems("const X = EATERY_PREVIEW_DATA ? require('../constants/eateryPreview') : null\n", 'ctl'))
  mustPass('importer guarded ternary', importerProblems(imp + "const X = EATERY_PREVIEW_DATA ? require('../constants/eateryPreview') : null\n", 'ctl'))
  mustPass('importer guarded &&', importerProblems(imp + "const X = EATERY_PREVIEW_DATA && require('../constants/eateryPreview')\n", 'ctl'))
  mustPass('importer guarded if block', importerProblems(imp + "let X = null\nif (EATERY_PREVIEW_DATA) {\n  X = require('../constants/eateryPreview')\n}\n", 'ctl'))
  mustPass('importer comment mention only', importerProblems("// see constants/eateryPreview\nconst a = 1\n", 'ctl'))
}
// controls: slug + seed parser + row evaluation
const SQL_SAMPLE = "INSERT INTO public.eatery_partners (slug, name, notes)\nVALUES\n ('crunchy-express', 'Crunchy; Express', 'it''s (ok)'),\n ('other-one', 'O', null);\n"
{
  const s = seededSlugs(SQL_SAMPLE)
  controls++; if (s.join() !== 'crunchy-express,other-one') problems.push(`CONTROL seed parser: got [${s}] from the sample, expected crunchy-express,other-one`)
  mustPass('slug known', slugProblems('crunchy-express', s))
  mustFail('slug unknown', slugProblems('nope', s))
  mustFail('slug bad charset', slugProblems('Crunchy_Express', ['Crunchy_Express']))
  const withProbe = SQL_SAMPLE + "DO $$\nBEGIN\n  INSERT INTO public.eatery_partners (slug, name) VALUES ('zz-probe', 'P');\nEND $$;\n"
  const sp = seededSlugs(withProbe)
  controls++; if (sp.includes('zz-probe')) problems.push(`CONTROL seed parser: a DO-block probe slug counted as seeded: [${sp}]`)
  mustFail('slug only in a DO-block probe', slugProblems('zz-on', seededSlugs(withProbe.replace('zz-probe', 'zz-on'))))
  const tagged = seededSlugs(SQL_SAMPLE + "DO $body$\nBEGIN\n  INSERT INTO public.eatery_partners (slug, name) VALUES ('zz-tagged', 'P');\nEND $body$;\n")
  controls++; if (tagged.includes('zz-tagged') || !tagged.includes('crunchy-express')) problems.push(`CONTROL seed parser: tagged DO-block probe handling wrong: [${tagged}]`)
}
const TODAY = new Date().toISOString().slice(0, 10)
const daysAgo = n => new Date(Date.parse(TODAY) - n * 86400000).toISOString().slice(0, 10)
const GOOD_ROW = { slug: 'crunchy-express', is_active: true, lat: 35.1, lng: 33.3, logo_path: 'l.png', menu_url: null, menu_verified_on: daysAgo(3), eatery_menu_items: [{ count: 4 }] }
{
  mustPass('row complete', partnerProblems(GOOD_ROW, TODAY))
  mustPass('row menu_url instead of items', partnerProblems({ ...GOOD_ROW, menu_url: 'https://x', eatery_menu_items: [{ count: 0 }] }, TODAY))
  mustFail('row no coords', partnerProblems({ ...GOOD_ROW, lat: null }, TODAY))
  mustFail('row no logo', partnerProblems({ ...GOOD_ROW, logo_path: null }, TODAY))
  mustFail('row no menu', partnerProblems({ ...GOOD_ROW, eatery_menu_items: [{ count: 0 }], menu_url: null }, TODAY))
  {
    const w = []
    mustPass('row stale 31d is only a warning by default', partnerProblems({ ...GOOD_ROW, menu_verified_on: daysAgo(31) }, TODAY, false, w))
    mustFail('row stale 31d warns by default', w)
    mustFail('row stale 31d fails under --strict-staleness', partnerProblems({ ...GOOD_ROW, menu_verified_on: daysAgo(31) }, TODAY, true, []))
    mustPass('row 30d is fine even strict', partnerProblems({ ...GOOD_ROW, menu_verified_on: daysAgo(30) }, TODAY, true, []))
  }
  mustFail('row inactive', partnerProblems({ ...GOOD_ROW, is_active: false }, TODAY))
  mustFail('row future date', partnerProblems({ ...GOOD_ROW, menu_verified_on: daysAgo(-2) }, TODAY))
  mustPass('row 30d is fine', partnerProblems({ ...GOOD_ROW, menu_verified_on: daysAgo(30) }, TODAY))
}

// real checks (a)
const flagsText = read('constants/flags.js')
const flags = parseFlags(flagsText)
assert(flagProblems(flags, parseExpectedScalars(read('scripts/check-module-flags.mjs'))), 'flags')
console.log(`flags: EATERY_LIVE=${flags.EATERY_LIVE} CRUNCHY_EXPRESS_LIVE=${flags.CRUNCHY_EXPRESS_LIVE} (flags.js vs EXPECTED_SCALARS compared)`)

// (b)
{
  const rp = redesignProblems(read('constants/redesign.js'))
  assert(rp, 'redesign.js')
  console.log(`redesign.js: EATERY, CRUNCHY_EXPRESS, EATERY_PREVIEW_DATA canonical; EATERY_PREVIEW=${rp.seen.EATERY_PREVIEW} CRUNCHY_EXPRESS_PREVIEW=${rp.seen.CRUNCHY_EXPRESS_PREVIEW}`)
}

// (c)
{
  const previewPath = 'constants/eateryPreview.js'
  console.log(existsSync(resolve(ROOT, previewPath)) ? `${previewPath}: present` : `${previewPath}: not present yet (part b)`)
  const files = listSource().filter(f => f !== previewPath)
  const importers = []
  for (const f of files) {
    const text = read(f)
    if (!stripComments(text).includes('eateryPreview')) continue
    importers.push(f)
    assert(importerProblems(text, f), 'eateryPreview')
  }
  assertions++
  console.log(`eateryPreview rule: scanned ${files.length} source files, ${importers.length} importers${importers.length ? ': ' + importers.join(', ') : ''}`)
}

// (d) The strip slider is data-driven (utils/stripSlides.js): no sponsored slug is hard-coded any more, so what is
// left to pin is the one place a slug IS written down, the EATERY_GATES keys. A gate for a slug nobody seeded
// would silently gate nothing.
{
  const src = stripComments(read('utils/loadEateryPartners.js'))
  const m = src.match(/export\s+const\s+EATERY_GATES\s*=\s*\{([^}]*)\}/)
  if (!m) { problems.push('utils/loadEateryPartners.js: EATERY_GATES not found'); }
  else {
    const keys = [...m[1].matchAll(/(?:^|,)\s*(['"]?)([A-Za-z0-9_-]+)\1\s*:/g)].map(x => x[2])
    const mdir = resolve(ROOT, 'supabase/migrations')
    const seeded = readdirSync(mdir).filter(f => /eatery/i.test(f) && f.endsWith('.sql')).flatMap(f => seededSlugs(readFileSync(join(mdir, f), 'utf8')))
    console.log(`EATERY_GATES keys: ${keys.join(', ') || 'none'}; seeded slugs: ${seeded.join(', ') || 'none'}`)
    assert(keys.length ? [] : ['EATERY_GATES has no keys (parse failure or gates removed)'], 'gate keys present')
    assert(keys.flatMap(k => slugProblems(k, seeded)), 'gate slugs seeded')
    // Daily-health names a gated partner only if it is in NAME_SHIPPED: every gate key must be in NAME_HOLD or NAME_SHIPPED, not both.
    const parsed = parseGates(read('utils/loadEateryPartners.js'))
    mustFail('gate key in neither list', holdProblems({ 'crunchy-express': 'X', 'brand-new': 'X' }, [], ['crunchy-express']))
    mustFail('gate key in both lists', holdProblems({ 'crunchy-express': 'X' }, ['crunchy-express'], ['crunchy-express']))
    mustPass('every gate key listed once', holdProblems({ 'crunchy-express': 'X' }, [], ['crunchy-express']))
    mustFail('gates unparseable', holdProblems(null))
    mustFail('shipped slug with its gate flag false', shippedProblems({ 'crunchy-express': 'CRUNCHY_EXPRESS' }, { CRUNCHY_EXPRESS_LIVE: false }, ['crunchy-express']))
    mustFail('shipped slug with its gate flag missing', shippedProblems({ 'crunchy-express': 'CRUNCHY_EXPRESS' }, {}, ['crunchy-express']))
    mustPass('shipped slug with its gate flag true', shippedProblems({ 'crunchy-express': 'CRUNCHY_EXPRESS' }, { CRUNCHY_EXPRESS_LIVE: true }, ['crunchy-express']))
    assert(shippedProblems(parsed, parseFlags(read('constants/flags.js'))), `every gated NAME_SHIPPED slug has its gate flag true on main (${NAME_SHIPPED.join(', ') || 'none'})`)
    assert(holdProblems(parsed), `every EATERY_GATES key is in NAME_HOLD (${NAME_HOLD.join(', ') || 'none'}) or NAME_SHIPPED (${NAME_SHIPPED.join(', ') || 'none'})`)
  }
}

// (e) Production keeps the is_active filter, and the loader is the only app reader of the eatery tables.
{
  const ctlLoader = "import { EATERY_PREVIEW_DATA } from '../constants/redesign'\nexport async function loadEateryPartners(cols) {\n  let q = supabase.from('eatery_partners').select(cols)\n  if (!EATERY_PREVIEW_DATA) q = q.eq('is_active', true)\n  const { data } = await q.order('sort_order')\n}\n"
  mustPass('loader filter kept', loaderFilterProblems(ctlLoader))
  mustFail('loader filter removed', loaderFilterProblems(ctlLoader.replace("  if (!EATERY_PREVIEW_DATA) q = q.eq('is_active', true)\n", '')))
  mustFail('loader filter only in a comment', loaderFilterProblems(ctlLoader.replace("  if (!EATERY_PREVIEW_DATA)", "  // if (!EATERY_PREVIEW_DATA)")))
  mustFail('loader filter under __DEV__', loaderFilterProblems(ctlLoader.replace('if (!EATERY_PREVIEW_DATA)', 'if (!__DEV__)')))
  mustFail('loader filter under isAdmin', loaderFilterProblems(ctlLoader.replace('if (!EATERY_PREVIEW_DATA)', 'if (!EATERY_PREVIEW_DATA && !isAdmin)')))
  mustFail('loader filter after the await', loaderFilterProblems(ctlLoader.replace("  if (!EATERY_PREVIEW_DATA) q = q.eq('is_active', true)\n  const { data } = await q.order('sort_order')\n", "  const { data } = await q.order('sort_order')\n  if (!EATERY_PREVIEW_DATA) q = q.eq('is_active', true)\n")))
  mustFail('loader with a second read', loaderFilterProblems(ctlLoader + "const b = supabase.from('eatery_partners').select('*')\n"))
  mustPass('reader: loader only', readerProblems({ 'utils/loadEateryPartners.js': ctlLoader, 'screens/X.js': "const COLS = 'slug, eatery_menu_items(name)'\n" }))
  mustFail('reader: a screen queries eatery_partners', readerProblems({ 'utils/loadEateryPartners.js': ctlLoader, 'screens/X.js': "supabase.from('eatery_partners').select('*')\n" }))
  mustFail('reader: a screen queries eatery_menu_items', readerProblems({ 'utils/loadEateryPartners.js': ctlLoader, 'screens/X.js': 'supabase.from("eatery_menu_items").select()\n' }))
  mustPass('reader: mention in a comment', readerProblems({ 'utils/loadEateryPartners.js': ctlLoader, 'screens/X.js': "// supabase.from('eatery_photos')\n" }))

  const fnSrc = 'export function eateryContactNumbers(p) {\n  return { phone: p.phone, whatsapp: p.whatsapp }\n}\nexport function eateryContacts(p, nums) {\n  return nums.phone\n}\n'
  mustPass('contact: only inside eateryContactNumbers', contactReadProblems({ 'constants/eatery.js': fnSrc, 'screens/EateryPartnerScreen.js': "const c = eateryContacts(partner, partnerContactNumbers(partner))\n" }))
  mustFail('contact: screen reads partner.whatsapp', contactReadProblems({ 'constants/eatery.js': fnSrc, 'screens/EateryPartnerScreen.js': "const d = eateryOrderDigits(partner.whatsapp)\n" }))
  mustFail('contact: screen reads partner?.phone', contactReadProblems({ 'constants/eatery.js': fnSrc, 'components/EateryQuiz.js': "Linking.openURL(partner?.phone)\n" }))
  mustFail('contact: eateryContacts reads p.phone itself', contactReadProblems({ 'constants/eatery.js': fnSrc.replace('nums.phone', 'p?.phone') }))
  mustFail('contact: any file importing the door is in scope (name has no "eatery")', contactReadProblems({ 'screens/HomeScreen.js': "import { effectiveWhatsapp } from '../utils/eateryBasket'\nconst w = partner.whatsapp\n" }))
  mustFail('contact: loadEateryPartners with phone column is in scope', contactReadProblems({ 'screens/ExploreX.js': "const r = await loadEateryPartners('slug, phone')\nconst w = row.whatsapp\n" }))
  mustPass('contact: loadEateryPartners tile-only columns out of scope', contactReadProblems({ 'screens/HomeX.js': "const r = await loadEateryPartners('slug, name')\nconst w = item.phone\n" }))
  mustPass('contact: unrelated file with .phone is out of scope', contactReadProblems({ 'screens/TowingScreen.js': "const w = tow.phone\n" }))
  mustFail('contact: destructure phone', contactReadProblems({ 'screens/EateryPartnerScreen.js': "const { phone, name } = partner\n" }))
  mustFail('contact: destructure whatsapp from p', contactReadProblems({ 'components/EateryQuiz.js': "const { whatsapp } = p\n" }))
  mustFail('contact: eateryContacts with raw partner as 2nd arg', contactReadProblems({ 'screens/EateryPartnerScreen.js': "const c = eateryContacts(partner, partner)\n" }))
  mustFail('contact: eateryContacts with a literal 2nd arg', contactReadProblems({ 'screens/EateryPartnerScreen.js': "const c = eateryContacts(partner, { phone: x, whatsapp: y })\n" }))
  mustFail('contact: eateryContacts with no 2nd arg', contactReadProblems({ 'screens/EateryPartnerScreen.js': "const c = eateryContacts(partner)\n" }))
  mustPass('contact: eateryContacts with partnerContactNumbers', contactReadProblems({ 'screens/EateryPartnerScreen.js': "const c = eateryContacts(partner, partnerContactNumbers(partner))\n" }))
  mustPass('log gate: behind CONTACT_LOGGING', logGateProblems({ 'screens/EateryPartnerScreen.js': "import { logContactEvent } from 'x'\n  if (CONTACT_LOGGING && !partner.placeholder) logContactEvent('eatery', 1, a)\n" }))
  mustFail('log gate: ungated call', logGateProblems({ 'screens/EateryPartnerScreen.js': "  if (!partner.placeholder) logContactEvent('eatery', 1, a)\n" }))
  mustFail('log gate: gate only in a comment', logGateProblems({ 'screens/EateryPartnerScreen.js': "  // CONTACT_LOGGING &&\n  logContactEvent('eatery', 1, a)\n" }))
  mustFail('contact: bracket read', contactReadProblems({ 'components/EateryOrder.js': "const w = p['whatsapp']\n" }))
  mustFail('contact: hand-built tel:', contactReadProblems({ 'utils/eateryX.js': "const u = `tel:${n}`\n" }))
  mustFail('contact: hand-built wa.me', contactReadProblems({ 'components/EateryOrder.js': "const u = 'https://wa.me/' + n\n" }))
  mustFail('contact: constants/eatery.js reads phone outside the function', contactReadProblems({ 'constants/eatery.js': fnSrc + 'const x = p.phone\n' }))
  mustPass('contact: mention in a comment', contactReadProblems({ 'screens/EateryPartnerScreen.js': "// partner.whatsapp is never read here\n" }))
  {
    const cf = Object.fromEntries(listSource().map(f => [f, read(f)]))
    assert(contactReadProblems(cf), 'eatery contact numbers: one door')
    assert(logGateProblems(cf), 'eatery contact taps: not logged on Preview / dev')
    console.log(`eatery contact numbers: read only in eateryContactNumbers; ${Object.keys(cf).length} eatery files scanned`)
  }
  assert(loaderFilterProblems(read('utils/loadEateryPartners.js')), 'loader is_active filter')
  const files = listSource()
  assert(readerProblems(Object.fromEntries(files.map(f => [f, read(f)]))), 'single eatery reader')
  console.log(`production is_active filter: kept under !EATERY_PREVIEW_DATA; eatery readers scanned in ${files.length} source files`)
}

// DB half
async function dbHalf() {
  if (OFFLINE) { console.log('DB half: skipped (--offline)'); return }
  if (!flags.EATERY_LIVE && !flags.CRUNCHY_EXPRESS_LIVE) { console.log('DB half: both flags false — no network call'); return }
  const E = loadEnv()
  const base = E.EXPO_PUBLIC_SUPABASE_URL, key = E.EXPO_PUBLIC_SUPABASE_ANON_KEY
  for (const [n, v] of [['EXPO_PUBLIC_SUPABASE_URL', base], ['EXPO_PUBLIC_SUPABASE_ANON_KEY', key]])
    if (!v) problems.push(`DB half: ${n} not found (environment or .env) with a flag true — failing closed`)
  if (!base || !key) return
  if (flags.CRUNCHY_EXPRESS_LIVE) {
    const r = await rest(base, key, 'eatery_partners?slug=eq.crunchy-express&select=id,slug,is_active,lat,lng,logo_path,menu_url,menu_verified_on,eatery_menu_items(count)')
    assertions++
    if (r.error) problems.push(`DB half: crunchy-express query failed: ${r.error}`)
    else if (!Array.isArray(r.body) || r.body.length !== 1) problems.push(`DB half: expected exactly 1 visible crunchy-express row (RLS: visible = is_active), got ${Array.isArray(r.body) ? r.body.length : 'non-array'}`)
    else {
      for (const p of partnerProblems(r.body[0], TODAY, STRICT)) problems.push(`DB half: crunchy-express: ${p}`)
      console.log(`DB half: crunchy-express row checked (menu items: ${r.body[0].eatery_menu_items?.[0]?.count ?? 0}, menu_verified_on: ${r.body[0].menu_verified_on})`)
    }
  }
  if (flags.EATERY_LIVE) {
    const r = await rest(base, key, 'eatery_partners?select=id&limit=1')
    assertions++
    if (r.error) problems.push(`DB half: eatery_partners query failed: ${r.error}`)
    else {
      const total = Number((r.range || '').split('/')[1])
      if (!(total >= 1)) problems.push(`DB half: EATERY_LIVE is true but ${Number.isNaN(total) ? 'count unreadable (' + r.range + ')' : total} partners are visible`)
      else console.log(`DB half: ${total} visible partner(s)`)
    }
  }
}
await dbHalf()

for (const w of warnings) console.log(`⚠ WARNING (does not block${STRICT ? '' : ' in the ota chain'}): ${w}`)
console.log(`summary: ${assertions} assertions, ${controls} controls, mode ${OFFLINE ? 'offline' : 'full'}`)
if (problems.length) {
  console.error(`\n✗ eatery guard: ${problems.length} problem(s)`)
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}
console.log('✓ eatery guard OK')
