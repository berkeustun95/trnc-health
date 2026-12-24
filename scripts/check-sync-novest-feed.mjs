#!/usr/bin/env node
// sync-novest feed read and writes, offline (synthetic listings, stubbed fetch, fake database, virtual clock).
//
// scripts/fixtures/sync-novest-golden.json holds every database write the PREVIOUS function (index.ts at ca264260,
// terms read from their own endpoints) made for LISTINGS below. It was made once with
//   node scripts/check-sync-novest-feed.mjs --write-golden <path to that index.ts, inside a copy of the tree>
// Regenerate it only when a mapping rule changes on purpose.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readFeed } from '../supabase/functions/sync-novest/read-feed.mjs'
import { TYPE_PRIORITY, KONUT, INTENT_BY_STATUS, DISTRICT_BY_STATE, AREA_ALIASES, FEATURE_TO_COLUMN } from '../supabase/functions/_shared/novest-feed.mjs'
import { AREAS_BY_REGION, areaSlug } from '../constants/areas.js'
import { runSync, feedServer, normaliseWrites, TAXONOMIES } from './lib/sync-novest-harness.mjs'

const INDEX = fileURLToPath(new URL('../supabase/functions/sync-novest/index.ts', import.meta.url))
const GOLDEN = new URL('./fixtures/sync-novest-golden.json', import.meta.url)

const problems = []
let checks = 0
const check = (ok, msg) => { checks++; if (!ok) problems.push(msg) }
const eq = (got, want, msg) => check(isDeepStrictEqual(got, want), `${msg}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`)

// ─── Synthetic listings ──────────────────────────────────────────────────────
const termIds = new Map()
const term = (taxonomy, slug, name = slug) => {
  const key = `${taxonomy}/${slug}`
  if (!termIds.has(key)) termIds.set(key, { id: termIds.size + 1, slug, name, taxonomy })
  return termIds.get(key)
}

function listing(id, { type = [], status = [], state = [], city = [], features = [], meta = {}, title = `Test ${id}`, content = `<p>Test ${id}</p>` } = {}) {
  const groups = [type.map(s => term('property_type', s)), status.map(s => term('property_status', s)),
    state.map(s => term('property_state', s)), city.map(s => term('property_city', s)),
    features.map(([slug, name]) => term('property_feature', slug, name ?? slug))]
  const p = {
    id, date_gmt: '2029-05-01T10:00:00', link: `https://example.invalid/property/${id}/`,
    title: { rendered: title }, content: { rendered: content },
    property_meta: { fave_property_price: ['100000'], ...meta },
    ...Object.fromEntries(TAXONOMIES.map((tax, i) => [tax, groups[i].map(t => t.id)])),
  }
  if (groups.some(g => g.length)) p._embedded = { 'wp:term': groups.map(g => g.map(t => ({ ...t }))) }
  return p
}

const BASIC = { type: ['villa'], status: ['satilik'], state: ['girne'], city: ['alsancak'] }
const MANY = [['esyali', 'E&#351;yal&#305;'], ['siteicerisinde', 'Site &#304;&#231;erisinde'],
  ...Array.from({ length: 11 }, (_, i) => [`ozellik-${i}`, `&#214;zellik ${i} &amp; Test`])]

const LISTINGS = [
  listing(101, {
    ...BASIC, type: ['konut', 'villa'], features: MANY,
    title: 'Test &#8211; Villa &amp; Havuz',
    content: '<p>Deniz manzaral&#305;</p><ul><li>3+1</li><li>T&#252;rk Ko&#231;anl&#305;</li></ul><p><b>İletişim :</b></p><ul><li><b>Test Kisi : 0500 000 00 01</b></li><li><b>Deneme Kisi : 0500 000 00 02</b></li></ul>',
    meta: { fave_property_price: ['150000'], fave_property_bedrooms: ['3'], fave_property_bathrooms: ['2'], fave_property_rooms: ['1'], fave_property_size: ['180'], fave_property_land: ['400,5'] },
  }),
  listing(102, { type: ['konut'], status: ['kiralik'], state: ['gazimagusa'], city: ['sakarya'], meta: { fave_property_price: ['500'] } }),
  listing(103, { type: ['apartman-dairesi'], status: ['satilik'], state: ['iskele'], city: ['yenierenkoy'] }),
  listing(104, { type: ['studyo'], status: ['kiralik'], state: ['lefkosa'], city: ['yeni-kent'] }),
  listing(105, { ...BASIC, meta: { fave_property_price: ['0'] } }),
  listing(106),
  listing(107, { type: ['ticari', 'arsa'], status: ['satilik'], state: ['guzelyurt'], city: ['test-koyu'], content: '<p>Arsa</p><p>Test Kisi : 0500 000 00 03</p>' }),
]

// An existing database made from the first run's inserts: one unchanged set, one stale hash, one delisted, one gone.
function seeded(emptyWrites) {
  const rows = emptyWrites.find(w => w.kind === 'upsert').payload
    .map(r => ({ external_id: r.external_id, status: 'active', content_hash: r.content_hash }))
  rows[0].content_hash = 'stale'
  rows[1].status = 'delisted'
  rows.push({ external_id: 'novest-999', status: 'active', content_hash: 'gone' })
  return rows
}

async function writesFor(indexPath) {
  const empty = await runSync({ indexPath, novest: feedServer(LISTINGS) })
  const again = await runSync({ indexPath, novest: feedServer(LISTINGS), dbRows: seeded(empty.writes) })
  return { empty: normaliseWrites(empty.writes), seeded: normaliseWrites(again.writes), run: empty }
}

if (process.argv[2] === '--write-golden') {
  const { empty, seeded: second } = await writesFor(resolve(process.argv[3]))
  writeFileSync(GOLDEN, JSON.stringify({ empty, seeded: second }, null, 1) + '\n')
  console.log(`golden written: ${empty.length} + ${second.length} writes`)
  process.exit(0)
}

// ─── The reader, unit by unit ────────────────────────────────────────────────
const T0 = Date.parse('2030-01-01T00:00:00Z')
const PLENTY = 3_600_000
const reply = (status, headers = {}, body = '') => ({ status, headers, body })
const page = (list, total = list.length, pages = 1) =>
  reply(200, { 'x-wp-total': String(total), 'x-wp-totalpages': String(pages) }, JSON.stringify(list))

// plan(n, url) -> reply | { throws } | { bodyThrows }, each optionally with takes (ms the answer needs).
async function read(plan, { deadline = PLENTY, early = false, oversleep = 0 } = {}) {
  let t = T0, inFlight = 0
  const trace = { starts: [], sleeps: [], urls: [], aborts: [], headers: [], maxInFlight: 0 }
  const realTimeout = AbortSignal.timeout
  AbortSignal.timeout = ms => { trace.aborts.push(ms); return new AbortController().signal }
  try {
    const out = await readFeed({
      deadline: T0 + deadline,
      now: () => t,
      sleep: async ms => { trace.sleeps.push(ms); t += oversleep + (early && ms > 1 ? Math.floor(ms / 2) : ms) },
      fetch: async (url, init) => {
        trace.maxInFlight = Math.max(trace.maxInFlight, ++inFlight)
        trace.starts.push((t - T0) / 1000)
        trace.urls.push(String(url))
        trace.headers.push(init.headers)
        const r = plan(trace.starts.length, url, t)
        await Promise.resolve()
        t += r.takes ?? 0
        inFlight--
        if (r.throws) throw new Error('boom')
        return {
          status: r.status, ok: r.status >= 200 && r.status < 300,
          headers: new Headers(r.headers),
          body: { cancel: async () => {} },
          text: async () => { if (r.bodyThrows) throw new Error('cut'); return r.body },
        }
      },
    })
    return { ...trace, out }
  } catch (error) {
    return { ...trace, error }
  } finally {
    AbortSignal.timeout = realTimeout
  }
}
const seq = (...replies) => n => replies[Math.min(n, replies.length) - 1]
const GOOD = [listing(1, BASIC), listing(2, BASIC)]
const windowOk = starts => starts.every((s, i) => i < 4 || s - starts[i - 4] >= 65)

{
  const r = await read(seq(page(GOOD)))
  check(!r.error, `happy read threw: ${r.error?.message}`)
  const q = new URL(r.urls[0]).searchParams
  eq([r.urls.length, q.get('per_page'), q.get('page'), q.get('_embed'), q.get('orderby'), q.get('order')], [1, '100', '1', 'wp:term', 'modified', 'desc'], 'one request with the embedded query')
  eq(q.get('_fields').split(','), ['id', 'date_gmt', 'link', 'title', 'content', 'property_meta', ...TAXONOMIES, '_links', '_embedded'], '_fields')
  check(/^ADA-TRNC-Health\//.test(r.headers[0]['User-Agent']), 'User-Agent is ours')
  eq([r.out.feed.length, r.out.T.size, r.out.S.size, r.out.T.get(GOOD[0].property_type[0]).slug], [2, 1, 1, 'villa'], 'feed and term maps')
}
{
  const r = await read(seq(reply(503), reply(503), reply(503), page(GOOD)))
  eq([r.sleeps, r.starts], [[10000, 20000, 40000], [0, 10, 30, 70]], 'retry waits 10/20/40')
  eq(new Set(r.urls).size, 1, 'a retry asks the same URL')
}
{
  const r = await read(seq(reply(503)))
  eq([r.error?.errorClass, r.starts.length], ['novest_site_down_outside_ada', 4], 'a permanent 503: 3 retries then stop')
}
for (const [value, want, name] of [['6', 10, 'Retry-After 6 does not shorten'], ['30', 30, 'Retry-After 30 lengthens'],
  [new Date(T0 + 50_000).toUTCString(), 50, 'Retry-After as an HTTP date'], [new Date(T0 - 50_000).toUTCString(), 10, 'a past date is ignored'],
  ['soon', 10, 'garbage is ignored'], ['-5', 10, 'a negative number is ignored'], ['2099', 2099, 'digits are seconds']]) {
  const r = await read(seq(reply(503, { 'retry-after': value }), page(GOOD)))
  eq(r.starts[1], want, name)
}
{
  const r = await read(seq(reply(503), page(GOOD)), { early: true })
  eq(r.starts, [0, 10], 'a timer that fires early is waited out')
}
{
  const r = await read((n, url) => page([listing(Number(url.searchParams.get('page')), BASIC)], 6, 6))
  eq([r.out?.feed.length, r.starts], [6, [0, 0, 0, 0, 65, 65]], 'never more than 4 starts in 65 s')
  eq(r.maxInFlight, 1, 'one request at a time')
}
{
  const plan = [reply(503), reply(503), reply(503), page([GOOD[0]], 2, 2), reply(429), page([GOOD[1]], 2, 2)]
  const r = await read(seq(...plan))
  eq([r.out?.feed.map(p => p.id), windowOk(r.starts)], [[1, 2], true], 'two pages with retries stay inside the window')
  eq(r.urls.map(u => new URL(u).searchParams.get('page')), ['1', '1', '1', '1', '2', '2'], 'page 2 after page 1')
}
{
  const r = await read(seq(reply(503)), { deadline: 50_000 })
  eq([r.starts, r.sleeps, r.error?.errorClass], [[0, 10, 30], [10000, 20000], 'novest_site_down_outside_ada'], 'gives up instead of sleeping past the deadline')
}
{
  const r = await read(seq({ ...reply(503), takes: 40_000 }), { deadline: 120_000 })
  eq([r.starts, r.sleeps, r.aborts], [[0, 50], [10000], [45000, 45000]], 'slow refusals never start with under 15 s left')
}
{
  const r = await read(seq(page(GOOD)), { deadline: 30_000 })
  eq(r.aborts, [30000], 'an attempt is aborted at the deadline')
  const s = await read(seq(page(GOOD)), { deadline: 14_999 })
  eq([s.starts.length, s.error?.errorClass, s.error?.message], [0, 'sync_out_of_time', 'no time left to ask for feed page 1'], 'under 15 s: no request at all')
  const o = await read(seq(reply(503), page(GOOD)), { deadline: 30_000, oversleep: 8_000 })
  eq([o.starts, o.error?.errorClass], [[0], 'novest_site_down_outside_ada'], 'a late timer: no attempt with under 15 s left')
  const u = await read(seq(reply(503, { 'retry-after': '3600' })), { deadline: 120_000 })
  eq([u.starts.length, u.sleeps.length], [1, 0], 'a Retry-After past the deadline: give up without sleeping')
  const v = await read((n, url) => page([listing(n, BASIC)], 5, 5), { deadline: 70_000 })
  eq([v.starts.length, v.sleeps.length, v.error?.errorClass], [4, 0, 'sync_out_of_time'], 'a limiter wait that cannot fit is not slept')
}
for (const [r0, cls, calls] of [
  [reply(500), 'novest_server_error', 4], [reply(501), 'novest_server_error', 4],
  [reply(502), 'novest_site_down_outside_ada', 4], [reply(504), 'novest_site_down_outside_ada', 4], [reply(521), 'novest_site_down_outside_ada', 4],
  [reply(429), 'novest_rate_limited', 4], [reply(403), 'novest_refused_request', 1], [reply(404), 'novest_refused_request', 1],
  [{ throws: true }, 'novest_no_answer', 1], [{ ...reply(200), bodyThrows: true }, 'novest_no_answer', 1],
  [reply(200, {}, '<html>Checking your browser</html>'), 'novest_bad_answer', 1], [reply(200, {}, '{"code":"x"}'), 'novest_bad_answer', 1],
]) {
  const r = await read(seq(r0))
  eq([r.error?.errorClass, r.starts.length], [cls, calls], `status ${r0.status ?? 'network error'}`)
  check(!/[?&]|_embed|wp-json/.test(r.error?.message ?? ''), `error message carries no URL: ${r.error?.message}`)
}

// Completeness: every rule refuses the whole feed.
const broken = async (name, mutate, total) => {
  const list = structuredClone([listing(1, { ...BASIC, features: [['havuz', 'Havuz']] }), listing(2, { ...BASIC, features: [['havuz', 'Havuz']] })])
  mutate(list)
  const r = await read(seq(total === undefined ? page(list) : reply(200, total === null ? {} : { 'x-wp-total': total }, JSON.stringify(list))))
  eq(r.error?.errorClass, 'novest_feed_incomplete', `incomplete: ${name}`)
}
const embedded = (p, taxonomy) => p._embedded['wp:term'].find(g => g[0]?.taxonomy === taxonomy)
await broken('no x-wp-total', () => {}, null)
await broken('no x-wp-total on an empty list', l => { l.length = 0 }, null)
await broken('x-wp-total not a number', () => {}, 'many')
await broken('fewer listings than the total', () => {}, '3')
await broken('more listings than the total', () => {}, '1')
await broken('total 0 with listings', () => {}, '0')
await broken('duplicate ids', l => { l[1].id = 1 })
await broken('a string id', l => { l[1].id = '2' })
for (const [name, mutate] of [['title', p => { delete p.title.rendered }], ['content', p => { delete p.content }],
  ['link', p => { p.link = null }], ['date_gmt', p => { delete p.date_gmt }], ['property_meta null', p => { p.property_meta = null }],
  ['property_meta a list', p => { p.property_meta = [] }]]) await broken(name, l => mutate(l[1]))
for (const tax of TAXONOMIES) {
  await broken(`no ${tax} array`, l => { delete l[1][tax] })
  await broken(`${tax} id without its term`, l => { l[1][tax].push(999) })
  await broken(`${tax} term without its id`, l => { l[1][tax] = [] })
  await broken(`${tax} empty slug`, l => { l.pop(); embedded(l[0], tax)[0].slug = '' }, '1')
  await broken(`${tax} missing name`, l => { l.pop(); delete embedded(l[0], tax)[0].name }, '1')
  await broken(`no ${tax} array on an untagged listing`, l => { l[1] = listing(2); delete l[1][tax] })
  await broken(`${tax} two slugs for one id`, l => { embedded(l[1], tax)[0].slug = 'other' })
  await broken(`${tax} two names for one id`, l => { embedded(l[1], tax)[0].name = 'other' })
}
await broken('no _embedded on a tagged listing', l => { delete l[1]._embedded })
{
  const r = await read(seq(page([listing(1, BASIC), listing(2)])))
  check(!r.error && r.out.feed[1]._embedded === undefined, `a listing with no terms and no _embedded is accepted: ${r.error?.message}`)
  const e = listing(3, BASIC)
  e._embedded['wp:term'].push([])
  check(!(await read(seq(page([e])))).error, 'empty term groups are accepted')
  const z = await read(seq(page([], 0, 0)))
  eq([z.error?.errorClass, z.out?.feed.length], [undefined, 0], 'total 0 with an empty list is returned for the ZERO refusal')
  const c = await read(seq(page([GOOD[0]], 2, 2), page([GOOD[1]], 3, 2)))
  eq(c.error?.errorClass, 'novest_feed_incomplete', 'incomplete: the total changes between pages')
}

// ─── The real handler ────────────────────────────────────────────────────────
const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'))
const sync = (list, opts = {}) => runSync({ indexPath: INDEX, novest: feedServer(list, opts), ...opts })
const kinds = r => r.writes.map(w => `${w.kind}:${w.values?.status ?? (w.values?.last_seen_at ? 'stamp' : '')}`)
const record = r => [r.records.length, r.records[0]?.p_outcome, r.records[0]?.p_error_class]
const isStamp = w => w?.kind === 'update' && w.values.last_seen_at !== undefined
const idsIn = w => w.where.find(x => x[0] === 'in')?.[2]

{
  const now = await writesFor(INDEX)
  eq(now.empty, golden.empty, 'writes on an empty database equal the previous function')
  eq(now.seeded, golden.seeded, 'writes on a seeded database equal the previous function')
  eq(kinds({ writes: golden.seeded }), ['upsert:', 'update:active', 'update:delisted', 'update:stamp'], 'golden covers update, relist, delist, stamp')
  eq([now.run.status, now.run.calls.length, record(now.run)], [200, 1, [1, 'ok', null]], 'happy path: one Novest request, recorded ok')
  check(isStamp(now.run.writes.at(-1)), 'the stamp is the last write')
}

const refused = async (name, list, cls, { status = 500, ...opts } = {}) => {
  const r = await sync(list, { dbRows: [{ external_id: 'novest-999', status: 'active', content_hash: 'x' }], ...opts })
  eq([r.status, r.writes.length, record(r)], [status, 0, [1, 'failed', cls]], name)
  return r
}
{
  const partial = structuredClone(LISTINGS)
  partial[0]._embedded['wp:term'][4].pop()
  await refused('partial _embedded: nothing written', partial, 'novest_feed_incomplete')
  const missing = structuredClone(LISTINGS)
  delete missing[1]._embedded
  await refused('missing _embedded: nothing written', missing, 'novest_feed_incomplete')
  await refused('short feed: nothing written', LISTINGS, 'novest_feed_incomplete', { total: LISTINGS.length + 1 })
  await refused('empty feed', [], 'empty_feed')
  const spent = await refused('no time left since boot: nothing written', LISTINGS, 'sync_out_of_time', { idleMs: 106_000 })
  eq(spent.calls.length, 0, 'no time left since boot: no request')
  // Four refusals take 70 s of waits, so pg_net gets the 202 and the failure is only in the run record.
  const down = await refused('permanent 503', [], 'novest_site_down_outside_ada', { status: 202, novest: () => new Response('', { status: 503 }) })
  eq(down.calls.map(c => c.at), [0, 10_000, 30_000, 70_000], 'permanent 503: four requests')
  await refused('refused outright', [], 'novest_refused_request', { novest: () => new Response('', { status: 403 }) })
}

// Unknown terms: the stored listing is neither updated, relisted nor delisted.
for (const [name, change, inserted] of [
  ['unknown type', { type: ['yeni-tip'] }, false],
  ['unknown status', { status: ['devren'] }, false],
  ['unknown type on an otherwise untagged status', { type: ['yeni-tip'], status: [] }, false],
  ['unknown state', { state: ['yeni-ilce'] }, true],
]) {
  const list = [listing(201, BASIC), listing(202, BASIC), listing(203, BASIC), listing(204, { ...BASIC, ...change })]
  for (const status of ['active', 'delisted']) {
    const dbRows = [201, 202, 203, 204].map(id => ({ external_id: `novest-${id}`, status: id === 204 ? status : 'active', content_hash: 'old' }))
    const r = await sync(list, { dbRows })
    const touched = r.writes.filter(w => !isStamp(w) && JSON.stringify(w).includes('novest-204'))
    eq([r.status, touched.length, r.body.held, record(r)], [200, 0, ['novest-204'], [1, 'warning', 'novest_unknown_term']], `${name} (${status}): stored row left alone, run recorded warning`)
    eq(isStamp(r.writes.at(-1)) && idsIn(r.writes.at(-1)).includes('novest-204'), inserted, `${name}: stamped only when the row is present`)
  }
  const fresh = await sync(list)
  eq(fresh.writes[0].payload.some(x => x.external_id === 'novest-204'), inserted, `${name}: a new listing is inserted as before`)
}
{
  const r = await sync([listing(201, BASIC), listing(202, BASIC), listing(203, { ...BASIC, city: ['bilinmeyen'] })],
    { dbRows: [201, 202, 203].map(id => ({ external_id: `novest-${id}`, status: 'active', content_hash: 'old' })) })
  eq([r.body.held, r.body.updates, record(r)], [[], 3, [1, 'ok', null]], 'an unmatched city is not unknown')
  const gone = await sync([listing(201, BASIC), listing(202, BASIC), listing(203, BASIC), listing(205), listing(206, BASIC), listing(207, BASIC)],
    { dbRows: [201, 202, 203, 204, 205, 206, 207].map(id => ({ external_id: `novest-${id}`, status: 'active', content_hash: 'old' })) })
  eq(gone.writes.filter(w => w.values?.status === 'delisted').map(idsIn), [['novest-204', 'novest-205']], 'a removed or untagged listing is still delisted')
  const ten = Array.from({ length: 10 }, (_, i) => ({ external_id: `novest-${300 + i}`, status: 'active', content_hash: 'x' }))
  await refused('delist floor', [300, 301, 302].map(id => listing(id, BASIC)), 'delist_floor', { dbRows: ten })
  await refused('held listings do not count towards the floor',
    Array.from({ length: 10 }, (_, i) => listing(300 + i, i < 6 ? BASIC : { ...BASIC, type: ['yeni-tip'] })), 'delist_floor', { dbRows: ten })
}

// A type we do not know beside the generic 'konut': the apartment fallback must not overwrite a stored row.
const FACTS_OF_BASIC = { intent: 'sale', property_type: 'villa', district: 'kyrenia', area: 'alsancak' }
const stored = (ids, over = {}) => ids.map(id => ({ external_id: `novest-${id}`, status: 'active', content_hash: 'old', ...FACTS_OF_BASIC, ...over[id] }))
const updated = r => r.writes.filter(w => w.kind === 'upsert').flatMap(w => w.payload).map(x => x.external_id)
const touching = (r, id) => r.writes.filter(w => !isStamp(w) && JSON.stringify(w).includes(id))
{
  const list = [listing(201, { ...BASIC, type: ['konut'] }), listing(202, { ...BASIC, type: ['konut', 'villa', 'yeni-tip'] }),
    listing(204, { ...BASIC, type: ['konut', 'yeni-tip'] })]
  for (const status of ['active', 'delisted']) {
    const r = await sync(list, { dbRows: stored([201, 202, 204], { 204: { status } }) })
    eq([touching(r, 'novest-204').length, r.body.held, r.body.updates, r.body.unchanged, r.body.relist, record(r)],
      [0, ['novest-204'], 2, 0, 0, [1, 'warning', 'novest_unknown_term']], `unknown type beside konut (${status}): held`)
    eq(updated(r), ['novest-201', 'novest-202'], `konut alone and a known type beside konut still update (${status})`)
  }
  const fresh = await sync(list)
  eq(fresh.writes[0].payload.find(x => x.external_id === 'novest-204')?.property_type, 'apartment', 'unknown type beside konut: a new listing is inserted as before')
  eq(record(fresh), [1, 'warning', 'novest_unknown_term'], 'unknown type beside konut on a new listing: recorded warning')
}

// A city term that no longer matches: the stored area must not be blanked.
{
  const lost = { ...BASIC, city: ['bilinmeyen'] }
  const list = [listing(201, BASIC), listing(202, { ...lost, state: ['gazimagusa'] }), listing(203, { ...BASIC, city: [] }),
    listing(204, lost), listing(205, lost)]
  const place = { district: 'kyrenia', area: 'alsancak' }
  const over = { 201: place, 202: place, 203: place, 204: place, 205: { district: 'kyrenia', area: null } }
  for (const status of ['active', 'delisted']) {
    const r = await sync(list, { dbRows: stored([201, 202, 203, 204, 205], { ...over, 204: { ...place, status } }) })
    eq([touching(r, 'novest-204').length, r.body.held, r.body.updates, r.body.unchanged, r.body.relist, r.body.delist, record(r)],
      [0, ['novest-204'], 4, 0, 0, 0, [1, 'warning', 'novest_unknown_term']], `unmatched city over a stored area (${status}): held`)
    eq(updated(r), ['novest-201', 'novest-202', 'novest-203', 'novest-205'], `matched city, changed district, no city term, no stored area still update (${status})`)
    check(idsIn(r.writes.at(-1)).includes('novest-204'), `unmatched city (${status}): still stamped`)
  }
  const fresh = await sync(list)
  eq([fresh.writes[0].payload.length, fresh.body.held, record(fresh)], [5, [], [1, 'ok', null]], 'unmatched city on new listings is normal')
}

// Karpaz villages sit under the İskele state in their feed; only the city term moves them to karpaz.
{
  const lost = { ...BASIC, city: ['bilinmeyen'] }
  const list = [listing(206, { ...lost, state: ['iskele'] }), listing(207, { ...lost, state: ['gazimagusa'] }),
    listing(208, { ...lost, state: ['iskele'] })]
  const karpaz = { district: 'karpaz', area: 'yenierenkoy' }
  const r = await sync(list, { dbRows: stored([206, 207, 208], { 206: karpaz, 207: karpaz, 208: { district: 'famagusta', area: 'sakarya' } }) })
  eq([touching(r, 'novest-206').length, r.body.held, record(r)], [0, ['novest-206'], [1, 'warning', 'novest_unknown_term']], 'unmatched city under İskele over a stored karpaz area: held')
  eq(updated(r), ['novest-207', 'novest-208'], 'karpaz to another district, and another district to İskele, still update')
}

// One run at a time in a worker, and one request limiter for all of them.
{
  const good = feedServer(LISTINGS)
  const busy = { status: 409, body: { ok: false, caller: 'exact', error: 'already running' } }
  let second
  const r = await sync(LISTINGS, { novest: async (url, n, _signal, send) => { if (n === 1) second = await send(); return good(url) } })
  eq([second, r.status, r.calls.length, r.records.length, r.writes.length], [busy, 200, 1, 1, 2], 'a second request during a run: refused, nothing asked, written or recorded')

  const slow = await sync(LISTINGS, {
    again: 1,
    novest: (url, n, _signal, send) => (n > 1 ? good(url) : new Promise(done => setTimeout(async () => { second = await send(); done(good(url)) }, 60_000))),
  })
  eq([slow.status, second, slow.later[0]?.status], [202, busy, 200], 'still refused after the 202; accepted once the run has finished')

  const failed = await sync(LISTINGS, { again: 1, novest: (url, n) => (n === 1 ? new Response('', { status: 403 }) : good(url)) })
  eq([failed.status, failed.later[0]?.status, failed.records.map(x => x.p_outcome)], [500, 200, ['failed', 'ok']], 'accepted after a failed run')

  const pages = url => {
    const n = Number(url.searchParams.get('page'))
    return new Response(JSON.stringify([listing(n, BASIC)]), { headers: { 'x-wp-total': '4', 'x-wp-totalpages': '4' } })
  }
  const two = await sync([], { novest: pages, again: 1 })
  eq(two.calls.map(c => c.at), [0, 0, 0, 0, 65_000, 65_000, 65_000, 65_000], 'two runs in one worker share the 4-starts-per-65-s limit')
}

// pg_net has stopped listening: 202 at 50 s, then the run finishes and records itself.
{
  const good = feedServer(LISTINGS)
  const later = (ms, answer) => new Promise(r => setTimeout(() => r(answer()), ms))
  const r = await sync(LISTINGS, { novest: (url, n) => later(40_000, () => (n === 1 ? new Response('', { status: 503 }) : good(url))) })
  eq([r.status, r.body.ok, r.body.running, r.body.see, r.answeredAt], [202, null, true, 'data_job_runs', 50_000], 'slow run: 202 at 50 s')
  eq([r.writesAtAnswer, r.recordsAtAnswer, r.background, record(r)], [0, 0, 1, [1, 'ok', null]], 'slow run: kept alive, written and recorded after the answer')
  check(isStamp(r.writes.at(-1)), 'slow run: stamp last')
  const bad = await sync([], { novest: () => later(40_000, () => new Response('', { status: 503 })) })
  eq([bad.status, record(bad)], [202, [1, 'failed', 'novest_site_down_outside_ada']], 'slow failure is still recorded')
}

// A renamed term beside a known one, and a renamed flag feature.
{
  const price = { fave_property_price: ['123000'] }
  const row = (id, over) => stored([id], { [id]: over })[0]
  for (const [name, type, was] of [['land beside commercial', ['ticari', 'yeni-tip'], 'land'],
    ['studio beside apartment', ['apartman-dairesi', 'yeni-tip'], 'studio'], ['villa beside apartment', ['konut', 'yeni-tip', 'apartman'], 'villa']]) {
    const r = await sync([listing(201, { ...BASIC, type })], { dbRows: [row(201, { property_type: was })] })
    eq([touching(r, 'novest-201').length, r.body.held, record(r)], [0, ['novest-201'], [1, 'warning', 'novest_unknown_term']], `renamed ${name}: held`)
  }
  const same = await sync([listing(201, { ...BASIC, type: ['villa', 'yeni-tip'], meta: price })], { dbRows: [row(201, { property_type: 'villa' })] })
  eq([same.body.held, same.writes[0].payload?.[0].price, record(same)], [[], 123000, [1, 'ok', null]], 'same type beside an unknown term: price still updates')
  const dbRows = [row(201, { furnished: true }), row(202, { furnished: true })]
  const one = await sync([listing(201, BASIC), listing(202, { ...BASIC, features: [['esyali']] })], { dbRows })
  eq([one.body.held, one.writes[0].payload?.map(x => x.furnished), record(one)], [[], [null, true], [1, 'ok', null]], 'a flag removed from one listing while another carries it: updates')
  const pool = { features: [['havuz', 'Havuz']] }
  const last = await sync([listing(201, { ...BASIC, ...pool })],
    { dbRows: [row(201, { furnished: true, gated_community: true, amenities: ['Havuz'] })] })
  const written = last.writes[0].payload?.[0]
  eq([last.body.held, written?.furnished, written?.gated_community, record(last)], [[], null, null, [1, 'ok', null]], 'a flag removed from its last carrier: updates')
}

// The whole class: rename each slug the mapping relies on, everywhere in the feed. A stored listing must be held or keep its facts.
{
  const types = [...TYPE_PRIORITY.flatMap(([, slugs]) => slugs), KONUT]
  const statuses = Object.keys(INTENT_BY_STATUS)
  const states = Object.keys(DISTRICT_BY_STATE)
  const flags = Object.keys(FEATURE_TO_COLUMN)
  const stateOf = region => states.find(s => DISTRICT_BY_STATE[s] === (region === 'karpaz' ? 'iskele' : region))
  const places = Object.entries(AREAS_BY_REGION).flatMap(([region, names]) => names.flatMap(n => {
    const area = areaSlug(n)
    return [area, ...Object.keys(AREA_ALIASES).filter(a => AREA_ALIASES[a] === area)].map(city => ({ state: stateOf(region), city, area }))
  }))
  const cities = [...new Set(places.map(p => p.city))]
  const pairs = list => list.flatMap((a, i) => list.slice(i + 1).map(b => [a, b]))
  const base = { type: ['villa'], status: ['satilik'], state: ['girne'], city: [], features: [] }
  // Each city beside the next one under its state, so each is once first and once second.
  const cityPairs = states.flatMap(state => {
    const own = places.filter(p => p.state === state).map(p => p.city)
    return own.map((city, i) => ({ state: [state], city: [city, own[(i + 1) % own.length]] }))
  })
  const specs = [
    ...types.map(t => ({ type: [t] })), ...pairs(types).map(type => ({ type })),
    ...pairs(types.filter(t => t !== KONUT)).map(type => ({ type: [KONUT, ...type] })),
    ...[...statuses.map(s => [s]), ...pairs(statuses), ...pairs(statuses).map(p => [...p].reverse())].map(status => ({ status })),
    ...[...states.map(s => [s]), ...pairs(states), ...pairs(states).map(p => [...p].reverse())].map(state => ({ state })),
    ...places.map(p => ({ state: [p.state], city: [p.city] })), ...cityPairs,
    ...[...flags.map(f => [f]), flags].map(features => ({ features })),
  ].map(spec => ({ ...base, ...spec }))
  const tables = { type: types, status: statuses, state: states, city: cities, features: flags }
  const build = (spec, i, gone = new Set(), toEnd = false) => {
    const renamed = (key, slug) => gone.has(`${key}/${slug}`)
    const t = Object.fromEntries(Object.keys(tables).map(k => {
      const list = toEnd ? [...spec[k]].sort((a, b) => renamed(k, a) - renamed(k, b)) : spec[k]
      return [k, list.map(s => (renamed(k, s) ? `x-${s}` : s))]
    }))
    return listing(1000 + i, { ...t, features: t.features.map(f => [f]) })
  }
  const onePage = list => () => new Response(JSON.stringify(list), { headers: { 'x-wp-total': String(list.length), 'x-wp-totalpages': '1' } })
  const run = (list, dbRows) => runSync({ indexPath: INDEX, novest: onePage(list), dbRows })
  const first = await run(specs.map((s, i) => build(s, i)))
  const rows = first.writes[0].payload.map(r => ({ ...r, status: 'active' }))
  eq([first.status, rows.length, first.body.held], [200, specs.length, []], 'class: every listing is stored as the current mapping gives it')
  const byId = new Map(rows.map(r => [r.external_id, r]))
  const stored = (i, field) => byId.get(`novest-${1000 + i}`)?.[field]
  for (const p of places) {
    const i = specs.findIndex(s => s.city[0] === p.city && s.state[0] === p.state)
    eq(stored(i, 'area'), p.area, `class: ${p.city} under ${p.state} is stored with its area`)
  }
  check(rows.some(r => r.district === 'karpaz' && r.area), 'class: Karpaz villages are among them')

  // Slugs no listing shares are renamed in the same run.
  const batches = []
  for (const [key, slugs] of Object.entries(tables)) {
    check(slugs.length > 0, `class: no ${key} slugs derived`)
    for (const slug of slugs) {
      const ids = specs.flatMap((s, i) => (s[key].includes(slug) ? [i] : []))
      check(ids.length > 0, `class: no listing carries ${key}/${slug}`)
      let b = batches.find(x => ids.every(i => !x.ids.has(i)))
      if (!b) batches.push(b = { gone: new Set(), ids: new Set() })
      b.gone.add(`${key}/${slug}`)
      ids.forEach(i => b.ids.add(i))
    }
  }
  const FACTS = ['intent', 'property_type', 'district', 'area', 'furnished', 'gated_community', 'status']
  const changed = new Map()
  let toKarpaz = 0
  for (const { gone, toEnd } of batches.flatMap(b => [b, { ...b, toEnd: true }])) {
    const unused = (key, list) => list.find(s => !gone.has(`${key}/${s}`))
    const other = { ...base, type: [unused('type', types)], status: [unused('status', statuses)], state: [unused('state', states)] }
    // Never stored, so a rename that skips many listings cannot trip the delist floor.
    const filler = Array.from({ length: Math.ceil(specs.length * 0.7) }, (_, i) => build(other, 5000 + i))
    const r = await run([...specs.map((s, i) => build(s, i, gone, toEnd)), ...filler], rows)
    const how = toEnd ? 'moved to the end' : 'in place'
    eq(r.status, 200, `class: run without ${[...gone][0]} (${how}) finished`)
    const held = new Set(r.body.held)
    const after = new Map(rows.map(x => [x.external_id, { ...x }]))
    for (const w of r.writes) {
      if (w.kind === 'upsert') for (const x of w.payload) after.has(x.external_id) && Object.assign(after.get(x.external_id), x)
      else for (const id of idsIn(w)) after.has(id) && Object.assign(after.get(id), w.values)
    }
    for (const [id, was] of byId) {
      const fields = FACTS.filter(f => after.get(id)[f] !== was[f])
      if (!fields.length) continue
      const i = Number(id.slice('novest-'.length)) - 1000
      const slug = [...gone].find(g => { const [key, s] = g.split('/'); return specs[i][key].includes(s) })
      // Updates by rule: the city term that is left is a Karpaz village, so an İskele listing moves there.
      if (!held.has(id) && specs[i].city.length > 1 && was.district === 'iskele' && after.get(id).district === 'karpaz') { toKarpaz++; continue }
      const what = `${slug} ${how}`
      if (held.has(id)) check(false, `class: ${id} is held but was written`)
      else changed.set(what, [...(changed.get(what) ?? []), `${fields.join('+')} (${['type', 'status', 'state', 'city'].map(k => specs[i][k].join(',')).join(' | ')})`])
    }
  }
  check(toKarpaz > 0, 'class: an İskele listing with a Karpaz village left over moves to karpaz')
  for (const [slug, list] of changed) check(false, `class: without ${slug}, ${list.length} stored listing(s) changed unheld, e.g. ${list[0]}`)
  console.log(`class: ${Object.entries(tables).map(([k, v]) => `${k} ${v.length}`).join(', ')} slugs renamed, ${specs.length} listings, ${batches.length * 2} runs`)
}

if (problems.length) {
  console.error(`sync-novest feed check FAILED (${problems.length} of ${checks}):`)
  for (const p of problems) console.error('  ✗ ' + p)
  process.exit(1)
}
console.log(`sync-novest feed check: OK (${checks} checks)`)
