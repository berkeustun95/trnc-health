#!/usr/bin/env node
// ─── Website partners: every stored partner_item_id still exists on the partner's site ─────────────
//
//   node scripts/check-eatery-partner-ids.mjs          # daily-health (production env: service key, READ ONLY)
//   … --not-live-out <file>                              # also writes the not-live partners whose site is unreadable (warning)
//   node scripts/check-eatery-partner-ids.mjs --self   # the pure comparison against its controls only
//
// WHY (Berke, 2026-11-02): a website partner's basket hands off as ?cart=<their id>:<qty> (20261159). The ids are THEIR
// menu database's; when the owner deletes and re-creates a dish the id changes and our link silently drops it. The 30-day
// menu staleness alarm cannot see that.
//
// RED when: a stored id is missing on the site; a website partner's item has no id (it can never reach the cart); a website
// partner with ids has no site reader below (fail closed); any read fails (HTTP / network / truncation), after retries.
// WARNING, not red (Berke, 2026-12-24): the site of a partner that is NOT live (eatery_partners.is_active = false) is unreadable for
// an outside reason (5xx / 429 / network). It goes to --not-live-out, and scripts/eatery-not-live-notice.mjs keeps its issue. A
// partner whose is_active is true, or not readable, stays red; so does every other problem of a not-live partner.
// NOTE only (stays green): dishes on the site that ADA does not list (the owner added something: a menu refresh is due).
//
// Reads ALL website partners, INACTIVE included (the service key bypasses RLS: Pasatiempo is pre-launch). GET only, nothing is
// written. The site reader for pasatiempo is its public Firestore (the documents its own SPA loads); the web key is the one the
// site publishes to every visitor (pasatiempocy.com/firebase-config.js), not a secret.
import { createHmac } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeVerdict, validateItem, today, isOutsideError, writeNames } from './lib/health-verdict.mjs'
import { publicPartners, partnerLabel } from './lib/eatery-public.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const SELF = process.argv.includes('--self')

// slug -> how to list the partner's own item ids. Add a reader with every new website partner (a missing one is RED).
const SITE_READERS = {
  pasatiempo: { kind: 'firestore', project: 'pasatiempocy-ef0b7', collection: 'items', webKey: 'AIzaSyDRXq-Ar3Wg92QzNZbruaTc4KjvILTERsY' },
}

// Pure. stored = [{ slug, id, name, partner_item_id }], site = { [slug]: Set(ids) } (only slugs whose read succeeded),
// readers = the slugs that have a reader. Returns { problems, notes, codes, entries } (codes = one health-verdict code per problem,
// entries = the same list as { code, slug } so a problem can name its partner). label = partnerLabel(pub): the problem and note
// text names a partner, its dishes and its site ids only when the production app shows it; the default hides everyone.
export function compareIds(stored, site, readers, failed = new Set(), label = partnerLabel()) {
  const problems = [], notes = [], codes = [], entries = []
  const push = (code, slug) => { codes.push(code); entries.push({ code, slug }) }
  const bySlug = new Map()
  for (const r of stored) { if (!bySlug.has(r.slug)) bySlug.set(r.slug, []); bySlug.get(r.slug).push(r) }
  for (const [slug, rows] of bySlug) {
    const L = label(slug), shown = label.isPublic(slug)
    const dish = r => shown ? `"${r.name}" (item ${r.id})` : `item ${r.id}`
    for (const r of rows) if (typeof r.partner_item_id !== 'string' || !r.partner_item_id) { problems.push(`${L}: ${dish(r)} has no partner_item_id — it can never reach the cart`); push('eatery_no_id', slug) }
    const withId = rows.filter(r => typeof r.partner_item_id === 'string' && r.partner_item_id)
    if (!withId.length) continue
    if (!readers.includes(slug)) { problems.push(`${L}: website partner with ${withId.length} stored ids but no site reader in SITE_READERS — failing closed`); push('eatery_no_reader', slug); continue }
    if (failed.has(slug)) continue
    const ids = site[slug]
    if (!(ids instanceof Set)) { problems.push(`${L}: the site could not be read — failing closed`); push('eatery_site_read', slug); continue }
    if (ids.size === 0) { problems.push(`${L}: the site returned 0 items — failing closed (a broken read must not pass)`); push('eatery_site_read', slug); continue }
    for (const r of withId) if (!ids.has(r.partner_item_id)) { problems.push(`${L}: ${dish(r)} — ${shown ? `id ${r.partner_item_id}` : 'its site id'} no longer exists on the site`); push('eatery_id_gone', slug) }
    const ours = new Set(withId.map(r => r.partner_item_id))
    const extra = [...ids].filter(x => !ours.has(x))
    if (extra.length) notes.push(`${L}: ${extra.length} dish id(s) on the site are not in ADA (new dishes? refresh the menu)${shown ? `: ${extra.slice(0, 10).join(', ')}${extra.length > 10 ? ', …' : ''}` : ''}`)
  }
  return { problems, notes, codes, entries }
}

// Distinct items from codes: eatery_site_down is the partner's site (outside, since today; the
// collector carries an older `since` forward), everything else is ours.
export function idItems(codes, todayStr = today()) {
  return [...new Set(codes)].map(code => code === 'eatery_site_down' ? { code, kind: 'outside', since: todayStr } : { code, kind: 'ada' })
}

// Named items: entries = [{ code, slug? }], pub = Map slug -> name of the partners a visitor can see (publicPartners()). A public
// partner's problem carries `item`, one item per (code, partner); any other problem is the generic item (deduped by code, as before).
export function idItemsNamed(entries, pub = new Map(), todayStr = today()) {
  const mk = (code, slug) => {
    const base = code === 'eatery_site_down' ? { code, kind: 'outside', since: todayStr } : { code, kind: 'ada' }
    return slug === undefined ? base : { ...base, item: slug }
  }
  const out = new Map()
  for (const { code, slug } of entries) {
    const named = code !== 'eatery_db_read' && typeof slug === 'string' && /^[a-z0-9-]{1,64}$/.test(slug) && pub.has(slug)
    const it = mk(code, named ? slug : undefined)
    out.set(JSON.stringify(it), it)
  }
  return [...out.values()]
}

// A failed site read -> 'warn' only when the cause is outside AND the database says the partner is not active. Anything unknown is red.
export function siteReadLevel(message, isActive, isPublic = false) {
  return isOutsideError(message) && isActive === false && !isPublic ? 'warn' : 'red'
}

let controls = 0, bad = 0
const ctl = (name, got, want) => { controls++; const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) { bad++; console.error(`  ✗ control ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) } }
const row = (id, pid) => ({ slug: 'p', id, name: 'd' + id, partner_item_id: pid })
const n = r => [r.problems.length, r.notes.length]
ctl('all present', n(compareIds([row(1, 'a'), row(2, 'b')], { p: new Set(['a', 'b']) }, ['p'])), [0, 0])
ctl('one missing is RED', n(compareIds([row(1, 'a'), row(2, 'b')], { p: new Set(['a', 'x']) }, ['p'])), [1, 1])
ctl('stored id NULL is RED', n(compareIds([row(1, 'a'), row(2, null)], { p: new Set(['a']) }, ['p'])), [1, 0])
ctl('no reader is RED', n(compareIds([row(1, 'a')], {}, [])), [1, 0])
ctl('failed read is RED', n(compareIds([row(1, 'a')], {}, ['p'])), [1, 0])
ctl('empty site is RED', n(compareIds([row(1, 'a')], { p: new Set() }, ['p'])), [1, 0])
ctl('extra site dish is a NOTE only', n(compareIds([row(1, 'a')], { p: new Set(['a', 'z']) }, ['p'])), [0, 1])
ctl('no website partners is green', n(compareIds([], {}, ['p'])), [0, 0])
// Every red path names itself: a problem with no code (a planted one) fails here.
for (const [name, r, want] of [
  ['all present', compareIds([row(1, 'a'), row(2, 'b')], { p: new Set(['a', 'b']) }, ['p']), []],
  ['one missing', compareIds([row(1, 'a'), row(2, 'b')], { p: new Set(['a', 'x']) }, ['p']), ['eatery_id_gone']],
  ['stored id NULL', compareIds([row(1, 'a'), row(2, null)], { p: new Set(['a']) }, ['p']), ['eatery_no_id']],
  ['no reader', compareIds([row(1, 'a')], {}, []), ['eatery_no_reader']],
  ['failed read', compareIds([row(1, 'a')], {}, ['p']), ['eatery_site_read']],
  ['empty site', compareIds([row(1, 'a')], { p: new Set() }, ['p']), ['eatery_site_read']],
  ['read already coded by the caller', compareIds([row(1, 'a')], {}, ['p'], new Set(['p'])), []],
  ['extra site dish note', compareIds([row(1, 'a')], { p: new Set(['a', 'z']) }, ['p']), []],
]) {
  ctl(`codes: ${name}`, [r.codes, r.codes.length >= r.problems.length, idItems(r.codes).flatMap(validateItem).length], [want, true, 0])
}
ctl('items: site read broken is ours', idItems(['eatery_site_read']), [{ code: 'eatery_site_read', kind: 'ada' }])
ctl('outside only for 5xx/network', [isOutsideError('HTTP 503 x'), isOutsideError('network error: fetch failed'), isOutsideError('HTTP 403 x'), isOutsideError('Unexpected token < in JSON')], [true, true, false, false])
ctl('outside: HTML body 200 is ours', [isOutsideError('unreadable body: not JSON on HTTP 200')], [false])
ctl('outside: 429 is outside', [isOutsideError('HTTP 429 slow down')], [true])
ctl('status-only errors (no reply text) classify the same', [isOutsideError('HTTP 503'), isOutsideError('HTTP 429'), isOutsideError('HTTP 403'), isOutsideError('HTTP 500')], [true, true, false, true])
ctl('outside: 403 mentioning timeout is ours', [isOutsideError('HTTP 403 request timeout policy'), isOutsideError('network error: The operation was aborted due to timeout')], [false, true])
{
  const E1 = [{ code: 'eatery_id_gone', slug: 'bidda-badadez' }, { code: 'eatery_id_gone', slug: 'bidda-badadez' }, { code: 'eatery_site_down', slug: 'bidda-badadez' }, { code: 'eatery_id_gone', slug: 'shut-one' }, { code: 'eatery_no_id', slug: 'shut-two' }, { code: 'eatery_no_id', slug: 'shut-one' }, { code: 'eatery_db_read' }]
  const pub = new Map([['bidda-badadez', 'Bidda Badadez']])
  const got = idItemsNamed(E1, pub, '2026-12-01')
  ctl('named: a public partner carries item, one per (code, partner)', got.filter(i => i.item), [{ code: 'eatery_id_gone', kind: 'ada', item: 'bidda-badadez' }, { code: 'eatery_site_down', kind: 'outside', since: '2026-12-01', item: 'bidda-badadez' }])
  ctl('named: hidden partners fold into one generic item per code', got.filter(i => !i.item).map(i => i.code), ['eatery_id_gone', 'eatery_no_id', 'eatery_db_read'])
  ctl('named: a db read failure is never named', idItemsNamed([{ code: 'eatery_db_read', slug: 'bidda-badadez' }], pub), [{ code: 'eatery_db_read', kind: 'ada' }])
  ctl('named: every item passes the vocabulary', got.flatMap(validateItem).length, 0)
  ctl('named: nobody public = the old generic items', idItemsNamed(E1, new Map(), '2026-12-01').map(i => i.code), ['eatery_id_gone', 'eatery_site_down', 'eatery_no_id', 'eatery_db_read'])
  ctl('named: compareIds hands the slug with each code', compareIds([row(1, 'a'), row(2, null)], { p: new Set(['a']) }, ['p']).entries, [{ code: 'eatery_no_id', slug: 'p' }])
}
{
  // Public log: a hidden partner shows as "partner #N" with no dish name and no site id; a public one keeps all three.
  const rows = [{ slug: 'shut-one', id: 7, name: 'Secret Dish', partner_item_id: 'ext-7' }, { slug: 'shut-one', id: 8, name: 'Other Dish', partner_item_id: null }]
  const site = { 'shut-one': new Set(['ext-x', 'ext-new']) }
  const text = r => [...r.problems, ...r.notes].join('\n')
  const hid = text(compareIds(rows, site, ['shut-one'], new Set(), partnerLabel(new Map())))
  ctl('masked: a hidden partner prints no slug, dish name or site id', [/shut-one|Secret Dish|Other Dish|ext-/.test(hid), /partner #1/.test(hid)], [false, true])
  ctl('masked: the default label hides everyone', /shut-one|Secret Dish|ext-/.test(text(compareIds(rows, site, ['shut-one']))), false)
  const shown = text(compareIds(rows, site, ['shut-one'], new Set(), partnerLabel(new Map([['shut-one', 'Shut One']]))))
  ctl('masked: a public partner keeps slug, dish name and site id (positive control)', ['shut-one', 'Secret Dish', 'ext-7', 'ext-new'].every(x => shown.includes(x)), true)
  ctl('masked: the hidden-path still reports every problem', [compareIds(rows, site, ['shut-one']).problems.length, compareIds(rows, site, ['shut-one']).notes.length], [2, 1])
  for (const [n, err] of [['no reader', compareIds(rows, {}, [])], ['read failed', compareIds(rows, {}, ['shut-one'])], ['empty site', compareIds(rows, { 'shut-one': new Set() }, ['shut-one'])]])
    ctl(`masked: ${n} prints no slug`, /shut-one/.test(text(err)), false)
  const L = partnerLabel(new Map([['open-one', 'O']]))
  ctl('masked: numbering is per run and stable within it', [L('b-one'), L('a-one'), L('b-one'), L('open-one')], ['partner #1', 'partner #2', 'partner #1', 'open-one'])
}
ctl('items: site down is outside since today', idItems(['eatery_site_down', 'eatery_site_down'], '2026-11-29'), [{ code: 'eatery_site_down', kind: 'outside', since: '2026-11-29' }])
for (const [name, args, want] of [
  ['not live + 429 / 503 / network', [['HTTP 429', false], ['HTTP 503', false], ['network error: ECONNRESET', false]], ['warn', 'warn', 'warn']],
  ['live partner is RED for the same errors', [['HTTP 429', true], ['HTTP 503', true], ['network error: ECONNRESET', true]], ['red', 'red', 'red']],
  ['not live, but the error is ours', [['HTTP 403', false], ['unreadable body: not JSON on HTTP 200', false], ['more than 50 pages — refusing to guess', false]], ['red', 'red', 'red']],
  ['liveness unknown is RED', [['HTTP 429', undefined], ['HTTP 429', null]], ['red', 'red']],
  ['a partner visitors can see is RED whatever the row says', [['HTTP 429', false, true]], ['red']],
]) ctl(`level: ${name}`, args.map(a => siteReadLevel(...a)), want)
if (bad) { console.error(`✗ ${bad} control(s) failed — the comparison cannot be trusted`); process.exit(1) }
if (SELF) { console.log(`✓ partner-id comparison: ${controls} controls`); process.exit(0) }

const sleep = ms => new Promise(r => setTimeout(r, ms))
async function getJson(url, headers = {}, tries = 4) {
  let last = ''
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { method: 'GET', headers })
      const text = await res.text()
      if (res.ok) {
        try { return { body: JSON.parse(text), headers: res.headers } } catch { return { error: 'unreadable body: not JSON on HTTP 200' } }
      }
      last = `HTTP ${res.status}` // status only: this log is public, the reply text is not
      if (res.status !== 429 && res.status < 500) break
    } catch (e) { const c = e?.cause?.code; last = `network error: ${/^[A-Z0-9_]{2,40}$/.test(c || '') ? c : 'fetch failed'}` } // never e.message: it can echo the URL or a header value
    await sleep(2000 * (i + 1))
  }
  return { error: last }
}
async function readFirestoreIds(r) {
  const ids = new Set()
  let token = ''
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams({ pageSize: '300', 'mask.fieldPaths': 'avail', key: r.webKey })
    if (token) q.set('pageToken', token)
    const res = await getJson(`https://firestore.googleapis.com/v1/projects/${r.project}/databases/(default)/documents/${r.collection}?${q}`)
    if (res.error) throw new Error(res.error)
    for (const d of res.body.documents || []) ids.add(String(d.name).split('/').pop())
    token = res.body.nextPageToken || ''
    if (!token) return ids
  }
  throw new Error('more than 50 pages — refusing to guess')
}

function env() {
  const out = { ...process.env }
  if (existsSync('.env')) for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && !(m[1] in out)) out[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
  return out
}
const E = env()
const base = E.EXPO_PUBLIC_SUPABASE_URL, key = E.SUPABASE_SERVICE_ROLE_KEY
const problems = [], readEntries = []
console.log(`eatery partner ids — website partners (inactive included), ${controls} controls`)
if (!base || !key) {
  console.error('✗ EXPO_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set — failing closed (runs in daily-health, production env)')
  writeVerdict('eatery_partner_ids', idItems(['eatery_db_read']))
  process.exit(1)
}
const path = 'eatery_menu_items?select=id,name,partner_item_id,eatery_partners!inner(id,slug,order_method,is_active)&eatery_partners.order_method=eq.website&order=id'
const res = await getJson(`${base}/rest/v1/${path}`, { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'count=exact' })
let stored = []
if (res.error) { problems.push(`eatery_menu_items read failed: ${res.error}`); readEntries.push({ code: 'eatery_db_read' }) }
else {
  const total = Number((res.headers.get('content-range') || '').split('/')[1])
  if (!Array.isArray(res.body)) { problems.push('eatery_menu_items returned a non-array body — failing closed'); readEntries.push({ code: 'eatery_db_read' }) }
  else if (Number.isNaN(total) || total !== res.body.length) { problems.push(`truncated or unreadable count: ${res.headers.get('content-range')} vs ${res.body.length} rows`); readEntries.push({ code: 'eatery_db_read' }) }
  else stored = res.body.map(r => ({ slug: r.eatery_partners.slug, partner: r.eatery_partners, id: r.id, name: r.name, partner_item_id: r.partner_item_id }))
}
// Who may be named: only partners a logged-out visitor can see. The anon key sees exactly the ACTIVE rows (RLS); the module flags
// and gates are then applied by publicPartners(). Any read problem = nobody named (the generic wording), never a red of its own.
// Read BEFORE anything is printed: the same list decides which slugs this public log may show (partnerLabel).
let pub = new Map()
const anon = E.EXPO_PUBLIC_SUPABASE_ANON_KEY
if (stored.length && anon) {
  const a = await getJson(`${base}/rest/v1/eatery_partners?select=slug,name,is_active&order=slug`, { apikey: anon, Authorization: `Bearer ${anon}`, Prefer: 'count=exact' })
  const total = a.headers ? Number((a.headers.get('content-range') || '').split('/')[1]) : NaN
  if (!a.error && Array.isArray(a.body) && total === a.body.length) {
    pub = publicPartners(a.body, { flagsText: readFileSync(resolve(ROOT, 'constants/flags.js'), 'utf8'), loaderText: readFileSync(resolve(ROOT, 'utils/loadEateryPartners.js'), 'utf8') })
  } else console.log('partner names: the public partner list was not readable, generic wording')
}
const label = partnerLabel(pub)
// Keyed, never the id or a plain hash of it: migrations in this public repo hold ids beside names, and a live partner's id is public.
const refOf = id => createHmac('sha256', key).update(Buffer.from(`eatery-not-live:${id}`)).digest('hex').slice(0, 8)
const site = {}, failed = new Set(), notLive = []
for (const slug of new Set(stored.map(r => r.slug))) {
  const r = SITE_READERS[slug]
  if (!r) continue
  try { site[slug] = await readFirestoreIds(r); console.log(`${label(slug)}: ${stored.filter(x => x.slug === slug).length} stored, ${site[slug].size} on the site`) }
  catch (e) {
    failed.add(slug)
    const { id, is_active: isActive } = stored.find(x => x.slug === slug).partner
    if (siteReadLevel(e.message, isActive, pub.has(slug)) === 'warn') { notLive.push({ label: label(slug), ref: refOf(id), error: e.message }); continue }
    problems.push(`${label(slug)}: site read failed: ${e.message}`)
    readEntries.push({ code: isOutsideError(e.message) ? 'eatery_site_down' : 'eatery_site_read', slug })
  }
}
// Not written when our own read failed: the notice would take an empty list for "readable again" and lose its dates.
const outAt = process.argv.indexOf('--not-live-out')
if (outAt > 0 && !readEntries.some(e => e.code === 'eatery_db_read')) writeFileSync(process.argv[outAt + 1], JSON.stringify(notLive))
for (const w of notLive) console.log(`WARNING ${w.label} (ref ${w.ref}): not live in ADA, site unreadable, cause outside ADA (${w.error})`)
const cmp = compareIds(stored, site, Object.keys(SITE_READERS), failed, label)
problems.push(...cmp.problems)
const entries = [...readEntries, ...cmp.entries]
const items = idItemsNamed(entries, pub)
writeVerdict('eatery_partner_ids', items)
writeNames(Object.fromEntries(items.filter(i => i.item).map(i => [i.item, pub.get(i.item)])))
for (const x of cmp.notes) console.log(`NOTE ${x}`)
if (problems.length) {
  console.error(`\n✗ eatery partner ids: ${problems.length} problem(s)`)
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}
console.log(`✓ eatery partner ids OK${notLive.length ? ` (${notLive.length} not-live site(s) unreadable: warning)` : ''}`)
