// 20261306 (map positions for eight Gişe events at five venues, step 2B) and its undo 20261307 on the PGlite harness (PG 18; prod is
// older), plus the one check that keeps the daily import from undoing it: the five venue name/point pairs in the migration, in the undo
// and in scripts/gisekibris-venues.json are identical, and the import's own resolver gives those points for the five venue names.
// Fixture = events with the triggers after 20261290 (bodies cut from the REAL file, as test-events-gise-hide-bottega-sql.mjs does).
// It models no RLS: the files run as the table owner (postgres), which is what the real apply does.
//
//   node scripts/test-events-venue-pins-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile } from './migration-harness.mjs'

const mig = (n) => fileURLToPath(new URL(`../supabase/migrations/${n}`, import.meta.url))
const PIN = mig('20261306_events_gise_venue_pins_5.sql'), UNDO = mig('20261307_undo_events_gise_venue_pins_5.sql')
const SQL = readFileSync(PIN, 'utf8'), USQL = readFileSync(UNDO, 'utf8')
const VENUES = JSON.parse(readFileSync(fileURLToPath(new URL('./gisekibris-venues.json', import.meta.url)), 'utf8')).venues
const PINS = (txt) => JSON.parse(txt.match(/c_pins\s+constant jsonb := '(\[[\s\S]*?\])';/)[1])

let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

console.log('the same five points everywhere (else the 06:15 import rewrites the rows)')
const FIVE = { kolektif: [35.342681, 33.2481882], 'KAPI Lefkoşa': [35.1802749, 33.3590582], 'Elizabeth Club': [35.3305554, 33.3341724],
  'Cheetah Club': [35.3217273, 33.3194], 'Red Moon': [35.1943762, 33.3475422] }
const pins = PINS(SQL), upins = PINS(USQL)
t('the migration lists 8 events', pins.length, 8)
t('the undo lists the same 8 ids, venues and points', upins.map(p => [p.id, p.external_id, p.venue, p.lat, p.lng]), pins.map(p => [p.id, p.external_id, p.venue, p.lat, p.lng]))
t('the migration uses exactly the five venues', [...new Set(pins.map(p => p.venue))].sort(), Object.keys(FIVE).sort())
t('every event carries its venue point (Berke, 16 Dec)', pins.filter(p => JSON.stringify([p.lat, p.lng]) !== JSON.stringify(FIVE[p.venue])).map(p => p.title), [])
for (const [name, pt] of Object.entries(FIVE)) {
  const v = VENUES.filter(x => x.venue === name)
  t(`venue file: exactly one "${name}" entry with the same point and no alias`, v.map(x => [x.latitude, x.longitude, x.aliases ?? null]), [[...pt, null]])
}
// KTÖS Salon, Bliss Bar, Retro Lefke: no confirmed location, so no position (Berke, 19 Dec). Bliss Bar has an empty entry since before 2B;
// it stays exactly so. Fixed expectations, not a diff against main: CI's checkout carries no origin/main.
t('venue file: KTÖS / Bliss / Retro entries', VENUES.filter(x => /KTÖS|Bliss|Retro/i.test(x.venue)),
  [{ venue: 'Bliss Bar', city: 'Girne', event_count: 0, latitude: null, longitude: null }])
t('venue file: 55 entries before 2B + the five = 60', VENUES.length, 60)
t('the five appear in the header with the same numbers', Object.entries(FIVE).every(([n, [la, lo]]) => SQL.includes(`${la}, ${lo}`)), true)
// The import's resolver, run on the real file: what the next 06:15 import will write for these venues.
const imp = readFileSync(fileURLToPath(new URL('./import-gisekibris-events.mjs', import.meta.url)), 'utf8')
t('the import still takes latitude/longitude from the venue file (toRow) and compares them as numbers',
  [/latitude:\s+coords\.latitude\s+\?\?\s+null/.test(imp), /field === 'latitude' \|\| field === 'longitude'[\s\S]{0,120}Number\(a\) === Number\(b\)/.test(imp)], [true, true])

const ORG = readFileSync(mig('20261290_events_organiser.sql'), 'utf8')
const cut = (name) => {
  const m = ORG.match(new RegExp(`CREATE OR REPLACE FUNCTION ${name.replace('.', '\\.')}\\(\\)[\\s\\S]*?FOR EACH ROW EXECUTE FUNCTION ${name.replace('.', '\\.')}\\(\\);`))
  if (!m) throw new Error(`${name} not found in 20261290`)
  return m[0]
}
const lit = (p) => `('${p.id}', '${p.external_id}', 'gisekibris', '${p.title.replace(/'/g, "''")}', '${p.venue}', '${p.start_date}', 'approved')`
const FIXTURE = `
CREATE SCHEMA private;
CREATE TABLE public.events (id uuid PRIMARY KEY, external_id text UNIQUE, source text, title text, organizer_name text, start_date timestamptz,
  status text NOT NULL, latitude numeric, longitude numeric, rejection_reason text, last_seen_at timestamptz, updated_at timestamptz DEFAULT '2026-12-01',
  category text, place_id uuid, location text, nightlife_override boolean, is_nightlife boolean NOT NULL DEFAULT false, notify_followers boolean NOT NULL DEFAULT false);
CREATE FUNCTION private.compute_is_nightlife(p_category text, p_place_id uuid, p_location text, p_override boolean) RETURNS boolean
  LANGUAGE sql IMMUTABLE AS $f$ SELECT coalesce(p_override, p_category = 'nightlife', false) $f$;
CREATE TABLE public.event_cancel_notices (recipient uuid, title text, start_date timestamptz);
CREATE TABLE public.event_deleted_tombstones (owner_id uuid);
CREATE TABLE public.event_going (event_id uuid, user_id uuid);
${cut('public.ev_guard_write')}
${cut('private.events_set_nightlife')}
${cut('private.events_before_delete')}
INSERT INTO public.events (id, external_id, source, title, organizer_name, start_date, status) VALUES
${pins.map(lit).join(',\n')};
INSERT INTO public.events (id, external_id, source, title, organizer_name, start_date, status, latitude, longitude) VALUES
 ('b0000000-0000-4000-8000-000000000001', 'gk-past-cheetah', 'gisekibris', 'PAST CHEETAH', 'Cheetah Club', '2026-11-28 21:30+00', 'approved', NULL, NULL),
 ('b0000000-0000-4000-8000-000000000002', 'gk-retro', 'gisekibris', 'STABIL X RETRO LEFKE', 'Retro', '2026-12-19 18:00+00', 'approved', NULL, NULL),
 ('b0000000-0000-4000-8000-000000000003', 'gk-cage', 'gisekibris', 'CAGE', 'Cage Club', '2026-12-20 20:00+00', 'approved', 35.3351422, 33.3654195),
 ('b0000000-0000-4000-8000-000000000004', 'gk-kolektif-rej', 'gisekibris', 'KOLEKTIF REJECTED', 'kolektif', '2026-12-24 16:30+00', 'rejected', NULL, NULL);`

const dir = mkdtempSync(join(tmpdir(), 'ev-venue-pins-'))
const mutant = (name, from, to) => {
  if (!SQL.includes(from)) throw new Error(`${name}: anchor missing`)
  const p = join(dir, name.replace(/\W+/g, '_') + '.sql'); writeFileSync(p, SQL.replace(from, () => to)); return p
}
const fresh = (extra = '') => freshDb(FIXTURE + extra)
const rows = async (d) => JSON.stringify((await d.query('SELECT * FROM public.events ORDER BY id')).rows)
const ids = pins.map(p => p.id)
const restOf = async (d) => JSON.stringify((await d.query('SELECT * FROM public.events WHERE NOT (id = ANY($1::uuid[])) ORDER BY id', [ids])).rows)
const points = async (d) => (await d.query('SELECT id::text, latitude::text AS la, longitude::text AS lo FROM public.events WHERE id = ANY($1::uuid[]) ORDER BY id', [ids])).rows
const refused = async (name, d, p, msg) => {
  const before = await rows(d), r = await applyFile(d, p)
  await d.exec('ROLLBACK; RESET ROLE;')
  t(`${name}: refused`, r.ok, false); t(`  says "${msg}"`, (r.msg || '').includes(msg), true); t('  nothing changed', await rows(d) === before, true)
}

console.log('\nfixture check')
const probe = await fresh()
t('triggers on events', (await probe.query(`SELECT string_agg(tgname, ', ' ORDER BY tgname) s FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND NOT tgisinternal`)).rows[0].s,
  'ev_guard_write, events_before_delete, events_set_nightlife')

console.log('apply')
const db = await fresh(), before = await rows(db), restBefore = await restOf(db)
const r = await applyFile(db, PIN)
t('applies', r, { ok: true, msg: null })
const want = [...pins].sort((a, b) => a.id.localeCompare(b.id)).map(p => ({ id: p.id, la: String(p.lat), lo: String(p.lng) }))
t('the eight read exactly their venue point (numeric, no rounding)', await points(db), want)
t('every other row is byte-identical (past Cheetah, Retro, Cage, the rejected kolektif row)', await restOf(db) === restBefore, true)
const changed = (await db.query(`SELECT count(*)::int n FROM public.events WHERE is_nightlife IS DISTINCT FROM false`)).rows[0].n
t('no trigger side effect: is_nightlife untouched', changed, 0)
await refused('second run', db, PIN, 'already has a position')

console.log('undo')
t('applies', (await applyFile(db, UNDO)).ok, true)
t('  the whole table is as before apply + undo', await rows(db) === before, true)
await refused('second undo', db, UNDO, 'does not carry the point 20261306 wrote')

console.log('refusals of the apply')
const one = pins.find(p => p.venue === 'Red Moon').id
await refused('one row already has a position (e.g. the import ran first)', await fresh(`UPDATE public.events SET latitude = 35.1, longitude = 33.1 WHERE id = '${one}';`), PIN, 'already has a position')
await refused('a wrong external_id', await fresh(`UPDATE public.events SET external_id = 'gk-other' WHERE id = '${one}';`), PIN, 'is not the expected gisekibris row')
await refused('a moved start_date', await fresh(`UPDATE public.events SET start_date = start_date + interval '1 day' WHERE id = '${one}';`), PIN, 'is not the expected gisekibris row')
await refused('a renamed venue', await fresh(`UPDATE public.events SET organizer_name = 'MOON Nicosia' WHERE id = '${one}';`), PIN, 'is not the expected gisekibris row')
await refused('another source', await fresh(`UPDATE public.events SET source = 'manual' WHERE id = '${one}';`), PIN, 'is not the expected gisekibris row')
await refused('the row is gone', await fresh(`DELETE FROM public.events WHERE id = '${one}';`), PIN, 'is not the expected gisekibris row')
await refused('rejected meanwhile', await fresh(`UPDATE public.events SET status = 'rejected' WHERE id = '${one}';`), PIN, 'not approved')
await refused('a trigger that inserts into notifications', await fresh(`CREATE FUNCTION public.n() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN INSERT INTO public.notifications DEFAULT VALUES; RETURN NEW; END $f$;
  CREATE TRIGGER zz AFTER UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.n();`), PIN, 'could notify someone (zz)')
await refused('a trigger that calls notify_admins()', await fresh(`CREATE FUNCTION public.n() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN PERFORM notify_admins('x'); RETURN NEW; END $f$;
  CREATE TRIGGER zz AFTER UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.n();`), PIN, 'could notify someone (zz)')

console.log('refusals of the undo')
const pinned = async (extra = '') => { const d = await fresh(); await applyFile(d, PIN); if (extra) await d.exec(extra); return d }
await refused('one point changed since (a later decision)', await pinned(`UPDATE public.events SET latitude = 35.2 WHERE id = '${one}';`), UNDO, 'does not carry the point')
await refused('never applied', await fresh(), UNDO, 'does not carry the point')

console.log('mutants of the apply (the guard must say so)')
await refused('an UPDATE that also hits another row', await fresh(),
  mutant('wide', `  SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) INTO v_after`, `  UPDATE public.events SET latitude = 1 WHERE title = 'CAGE';\n  SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) INTO v_after`), 'an event outside the eight changed')
await refused('a point written with the wrong number', await fresh(), mutant('point', 'SET latitude = v.lat, longitude = v.lng', 'SET latitude = round(v.lat, 4), longitude = v.lng'), 'does not read its venue point')

console.log(bad ? `\n${bad} BAD` : '\nall passed')
process.exit(bad ? 1 : 0)
