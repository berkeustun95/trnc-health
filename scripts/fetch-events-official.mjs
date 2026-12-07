#!/usr/bin/env node
// ─── Events round 2, Part 2: official event sources → public.events (source='official') + event_sources ────────────
//
//   node scripts/fetch-events-official.mjs                    fetch + parse + report. No secrets, no database. Dedupe
//                                                             is previewed against the committed Gişe seed snapshot.
//   node scripts/fetch-events-official.mjs --with-db          also read production (service key, CI only): live dedupe + plan
//   node scripts/fetch-events-official.mjs --apply            write (CI only: events-official workflow, apply=true)
//   options: --only=gazimagusa,girne,arucad,eul,ciu   --report=path.json
//
// Five sources only (scripts/events-official/sources.mjs), each with Berke's 2026-12-07 rule. Per source it prints
// reachable / items seen / candidates kept / skipped by reason, then the venues that matched no map pin.
// EXIT 1 when any source is unreachable or its parser broke (the page answered but the expected structure is missing):
// that is the health alert (red runs email). A healthy source is still written in an --apply run; the run ends red.
//
// STATUS. New rows land 'draft' while EVENTS_FIND_LIVE is false (constants/flags.js): invisible to the public, readable in
// ADA Preview through preview_official_events(). When it is true they land 'approved' and earlier drafts are promoted.
// Rows are never deleted. Rows with source <> 'official' are never touched, except that an event_sources row may be
// inserted pointing at a Gişe row (an official source that mentions an event Gişe already sells).
//
// THIS REPO IS PUBLIC, SO THE LOGS ARE PUBLIC: stdout carries counts, source keys and venue names. Titles, URLs and
// error detail go to the --report file (a workflow artifact).

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { prodWriteGuard, serviceRoleKey } from './lib/prod-write-guard.mjs'

const args = process.argv.slice(2)
const flag = n => args.includes(n)
const opt = n => (args.find(a => a.startsWith(`${n}=`)) || '').slice(n.length + 1)
const APPLY = flag('--apply')
const WITH_DB = APPLY || flag('--with-db')

prodWriteGuard({ wouldWrite: APPLY, workflow: 'events-official', dryHint: 'node scripts/fetch-events-official.mjs   (fetch-only, no secrets)' })

const unknown = args.filter(a => !['--apply', '--with-db'].includes(a) && !/^--(only|report)=/.test(a))
if (unknown.length) { console.error(`Unknown argument(s): ${unknown.join(' ')}. Nothing was run.`); process.exit(1) }

const { SOURCE_KEYS } = await import('./events-official/sources.mjs')
const { makeVenueIndex, loadVenues, unmatchedVenues, planImport, eventRow, MUTABLE } = await import('./events-official/plan.mjs')
const { fetchSources } = await import('./events-official/fetch.mjs')

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const LIVE = (readFileSync(`${ROOT}constants/flags.js`, 'utf8').match(/export const EVENTS_FIND_LIVE\s*=\s*(true|false)/) || [])[1] === 'true'
const keys = opt('--only') ? opt('--only').split(',').map(s => s.trim()) : SOURCE_KEYS
const bad = keys.filter(k => !SOURCE_KEYS.includes(k))
if (bad.length) { console.error(`Unknown source key(s): ${bad.join(', ')}`); process.exit(1) }

const idx = makeVenueIndex(loadVenues())
console.log(`events-official: sources=${keys.join(',')} EVENTS_FIND_LIVE=${LIVE} -> new rows land ${LIVE ? 'approved' : 'draft'}; mode=${APPLY ? 'APPLY' : WITH_DB ? 'dry (reads production)' : 'fetch-only'}`)

const results = await fetchSources(keys, idx)
const cands = results.flatMap(r => r.cands)
let failed = 0
console.log('\nper source')
for (const r of results) {
  if (r.error) failed++
  const skipped = Object.entries(r.tally.skipped).map(([k, v]) => `${k}=${v}`).join(' ') || 'none'
  console.log(`  ${r.key.padEnd(11)} reachable=${r.reachable ? 'yes' : 'NO '} seen=${r.seen} kept=${r.cands.length} skipped: ${skipped}` +
    (r.extra ? ` extra=${JSON.stringify(r.extra)}` : '') + (r.error ? `  FAIL ${r.error.kind}: ${r.error.why}` : ''))
}

const unmatched = unmatchedVenues(cands, idx)
console.log(`\nunmatched venues (kept candidates with no map pin; lat/lng stay NULL): ${unmatched.length}`)
for (const v of unmatched) console.log(`  - ${v}`)

// ─── Gişe rows to dedupe against ─────────────────────────────────────────────
let gise, existing = [], existingSources = [], sb = null, giseFrom
if (WITH_DB) {
  const { createClient } = await import('@supabase/supabase-js')
  const { readAllResult } = await import('./lib/read-all-rows.mjs')
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL
  if (!url) { console.error('EXPO_PUBLIC_SUPABASE_URL is not set'); process.exit(1) }
  sb = createClient(url, serviceRoleKey(), { auth: { persistSession: false, autoRefreshToken: false } })
  const probe = await sb.from('event_sources').select('id', { head: true, count: 'exact' })
  if (probe.error) { console.error(`event_sources is not readable (migration not applied yet?): ${probe.error.code || 'error'}. Nothing was written.`); process.exit(1) }
  const read = async (label, q) => { const { data, error } = await readAllResult(q); if (error) { console.error(`read ${label} failed: ${error.code || 'error'}`); process.exit(1) } return data }
  gise = (await read('gisekibris events', (a, b) => sb.from('events').select('id, title, organizer_name, start_date', { count: 'exact' })
    .eq('source', 'gisekibris').eq('status', 'approved').order('id').range(a, b))).map(r => ({ id: r.id, title: r.title, venueKey: r.organizer_name, start: new Date(r.start_date) }))
  // Every row holding an 'off-' id in ANY source, with organizer_id: planImport treats only source='official' + organizer_id NULL as ours.
  existing = await read('off- events', (a, b) => sb.from('events').select(`id, external_id, source, organizer_id, status, ${MUTABLE.join(', ')}`, { count: 'exact' })
    .like('external_id', 'off-%').order('id').range(a, b))
  existingSources = await read('event_sources', (a, b) => sb.from('event_sources').select('event_id, source, external_id, url, title_i18n', { count: 'exact' }).order('id').range(a, b))
  giseFrom = 'production'
} else {
  const seed = JSON.parse(readFileSync(`${ROOT}supabase/seed/gisekibris-events-clean.json`, 'utf8'))
  gise = seed.events.map(e => ({ id: e.external_id, title: e.title, venueKey: e.venue, start: new Date(e.start_date) }))
  giseFrom = 'committed seed snapshot (not live)'
}

const plan = planImport({ cands, existing, gise, existingSources, live: LIVE, idx })
console.log(`\ndedupe vs ${gise.length} Gişe events (${giseFrom}): duplicates=${plan.duplicates} (no own row; an event_sources row goes on the Gişe row)`)
console.log(`plan: insert=${plan.inserts.length} update=${plan.updates.length} unchanged=${plan.unchanged} left_rejected=${plan.leftRejected} foreign_id_skipped=${plan.foreign} (foreign off- rows seen: ${plan.foreignRows}) withdraw=${plan.withdraw.length} promote=${plan.promote.length} event_sources=${plan.sources.length + plan.attach.length}`)
const own = plan.inserts.length + plan.updates.length + plan.unchanged
console.log(`in: candidates=${cands.length}   out: own rows=${own} + duplicates=${plan.duplicates} + left_rejected=${plan.leftRejected} + foreign_id_skipped=${plan.foreign} = ${own + plan.duplicates + plan.leftRejected + plan.foreign}`)
if (own + plan.duplicates + plan.leftRejected + plan.foreign !== cands.length) { console.error('candidates in does not equal rows out'); process.exit(1) }

const report = {
  at: new Date().toISOString(), live: LIVE, mode: APPLY ? 'apply' : WITH_DB ? 'dry' : 'fetch-only',
  sources: results.map(r => ({ key: r.key, reachable: r.reachable, seen: r.seen, kept: r.cands.length, skipped: r.tally.skipped, error: r.error ?? null,
    skippedItems: r.tally.details, keptItems: r.cands.map(c => ({ title: c.title, url: c.url, location: c.location, start: c.start.toISOString(), dayOnly: c.dayOnly })) })),
  unmatched, plan: { insert: plan.inserts.length, update: plan.updates.length, unchanged: plan.unchanged, foreignSkipped: plan.foreign, foreignRows: plan.foreignRows, withdraw: plan.withdraw.length, promote: plan.promote.length },
}

if (APPLY) {
  const now = new Date().toISOString()
  const chunks = (a, n = 50) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n))
  const must = (label, { error }) => { if (error) { console.error(`WRITE FAILED at ${label}: ${error.code || 'error'}`); report.writeError = label; writeFileSync(opt('--report') || 'events-official-report.json', JSON.stringify(report, null, 1)); process.exit(1) } }
  const idByExt = new Map(existing.filter(r => r.source === 'official' && r.organizer_id == null).map(r => [r.external_id, r.id]))
  const oursBefore = idByExt.size
  const ours = q => q.eq('source', 'official').is('organizer_id', null)
  const live = LIVE

  // 1) New events: plain INSERT (a conflict on external_id fails the run, never overwrites). Always as draft; when live they
  //    are promoted only AFTER their event_sources are written, so a failed source write cannot leave a visible row without one.
  const insertedIds = []
  for (const ch of chunks(plan.inserts)) {
    const res = await sb.from('events').insert(ch.map(r => ({ ...r, status: 'draft', updated_at: now }))).select('id, external_id')
    must('insert events', res); for (const r of res.data) { idByExt.set(r.external_id, r.id); insertedIds.push(r.id) }
  }
  // 2) Updates of rows proven ours (id + source + organizer_id IS NULL), one row at a time.
  for (const u of plan.updates) must('update events', await ours(sb.from('events').update({ ...u.row, updated_at: now }).eq('id', u.id)))
  for (const w of plan.withdraw) must('withdraw duplicate', await ours(sb.from('events').update({ status: 'rejected', rejection_reason: 'duplicate:gisekibris', updated_at: now }).eq('id', w.id)))

  // 3) event_sources. A failure here goes red and the report lists how many new rows have no source yet; a re-run repairs it
  //    (every non-duplicate candidate re-plans its source row, whether its event is new or unchanged).
  const srcRows = [
    ...plan.sources.map(s => ({ event_id: idByExt.get(s.externalId), ...s.source })),
    ...plan.attach.map(a => ({ event_id: a.eventId, ...a.source })),
  ]
  if (srcRows.some(r => !r.event_id)) { report.writeError = 'event_sources row without event id'; writeFileSync(opt('--report') || 'events-official-report.json', JSON.stringify(report, null, 1)); console.error('an event_sources row has no event id; refusing'); process.exit(1) }
  const bySource = new Map(srcRows.map(r => [`${r.source}|${r.external_id}`, { ...r, last_seen_at: now }]))
  for (const ch of chunks([...bySource.values()])) {
    const res = await sb.from('event_sources').upsert(ch, { onConflict: 'source,external_id' })
    if (res.error) { report.strandedNewEventsWithoutSource = insertedIds.length; console.error(`event_sources write failed; ${insertedIds.length} new events rows have no source yet and stay draft (re-run to repair)`) }
    must('event_sources', res)
  }

  // 4) Only now, when live: promote earlier drafts and the new rows. Rows not ours are never matched.
  const promoteIds = live ? [...plan.promote, ...insertedIds] : []
  if (promoteIds.length) must('promote drafts', await ours(sb.from('events').update({ status: 'approved', updated_at: now }).in('id', promoteIds).eq('status', 'draft')))

  const { count: officialAfter, error: cErr } = await sb.from('events').select('id', { head: true, count: 'exact' }).eq('source', 'official').is('organizer_id', null)
  must('verify count', { error: cErr })
  console.log(`\nwritten: inserted=${plan.inserts.length} updated=${plan.updates.length} promoted=${promoteIds.length} withdrawn=${plan.withdraw.length} event_sources upserted=${bySource.size}`)
  console.log(`verify: our official rows before=${oursBefore} + inserted=${plan.inserts.length} = ${oursBefore + plan.inserts.length}; read back count=${officialAfter}`)
  if (officialAfter !== oursBefore + plan.inserts.length) { console.error('official row count does not match before + inserted'); process.exitCode = 1 }
}

if (opt('--report')) writeFileSync(opt('--report'), JSON.stringify(report, null, 1))
if (failed) { console.error(`\n${failed} source(s) failed: unreachable or parser broke. See the lines above.`); process.exit(1) }
