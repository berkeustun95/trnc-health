// 20261301 (hide STABİL X BOTTEGA, Gişe Kıbrıs) and its undo 20261302 on the PGlite harness (PG 18; prod is older).
// Runs the whole set in two fixtures:
//   (a) the triggers on events as they are today: ev_guard_write only;
//   (b) the triggers after 20261290: ev_guard_write v3, events_set_nightlife, events_before_delete. Their CREATE statements and function
//       bodies are cut out of the REAL supabase/migrations/20261290_events_organiser.sql (not retyped); only what they call is stubbed
//       (private.compute_is_nightlife, the tables events_before_delete writes to). The whole of 20261290 is not applied: it needs
//       dozens of tables, roles and extensions this fixture does not have.
// It models no RLS: the files run as the table owner (postgres), which is what the real apply does.
//
//   node scripts/test-events-gise-hide-bottega-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile } from './migration-harness.mjs'

const path = (n) => fileURLToPath(new URL(`../supabase/migrations/${n}`, import.meta.url))
const HIDE_NAME = '20261301_events_gise_hide_bottega.sql', UNDO_NAME = '20261302_undo_events_gise_hide_bottega_18dec.sql'
// Fixed clock: 17 Dec 2026 07:00 Cyprus, the day the facts were read. The live clock would turn this red after the show.
const NOW = `timestamptz '2026-12-17 05:00:00+00'`
const REAL = readFileSync(path(HIDE_NAME), 'utf8')
if (REAL.split('x.start_date > now()').length !== 3) throw new Error('expected the clock in exactly two places of 20261301')
const SQL = REAL.replaceAll('x.start_date > now()', `x.start_date > ${NOW}`)
const dir = mkdtempSync(join(tmpdir(), 'ev-bottega-'))
const HIDE = join(dir, 'hide.sql'); writeFileSync(HIDE, SQL)
const UNDO = path(UNDO_NAME)
const REASON = 'Gişe page gone, hidden 17 Dec'
const C = 'efb86fde-9398-4ade-a8a0-263db7afd8a4'
const FEED = `timestamptz '2026-12-17 04:16:08+00'`

const ORG = readFileSync(path('20261290_events_organiser.sql'), 'utf8')
const cut = (name) => {
  const m = ORG.match(new RegExp(`CREATE OR REPLACE FUNCTION ${name.replace('.', '\\.')}\\(\\)[\\s\\S]*?FOR EACH ROW EXECUTE FUNCTION ${name.replace('.', '\\.')}\\(\\);`))
  if (!m) throw new Error(`${name} not found in 20261290`)
  return m[0]
}
const AFTER_1290 = `
ALTER TABLE public.events ADD COLUMN category text, ADD COLUMN place_id uuid, ADD COLUMN location text, ADD COLUMN nightlife_override boolean,
  ADD COLUMN is_nightlife boolean NOT NULL DEFAULT false, ADD COLUMN notify_followers boolean NOT NULL DEFAULT false;
CREATE FUNCTION private.compute_is_nightlife(p_category text, p_place_id uuid, p_location text, p_override boolean) RETURNS boolean
  LANGUAGE sql IMMUTABLE AS $f$ SELECT coalesce(p_override, p_category = 'nightlife', false) $f$;
CREATE TABLE public.event_cancel_notices (recipient uuid, title text, start_date timestamptz);
CREATE TABLE public.event_deleted_tombstones (owner_id uuid);
CREATE TABLE public.event_going (event_id uuid, user_id uuid);
${cut('public.ev_guard_write')}
${cut('private.events_set_nightlife')}
${cut('private.events_before_delete')}`

const BASE = `
CREATE TABLE public.events (id uuid PRIMARY KEY, external_id text UNIQUE, source text, title text, start_date timestamptz,
  status text NOT NULL, rejection_reason text, last_seen_at timestamptz, updated_at timestamptz DEFAULT '2026-12-01');
CREATE FUNCTION public.ev_guard_write() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$;
CREATE TRIGGER ev_guard_write BEFORE INSERT OR UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.ev_guard_write();
CREATE SCHEMA private;
-- the body of 20261261
CREATE FUNCTION private.event_off_sale(e public.events) RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT e.status = 'cancelled' OR COALESCE(e.source = 'gisekibris'
     AND e.last_seen_at < (SELECT max(x.last_seen_at) FROM public.events x WHERE x.source = 'gisekibris') - interval '20 hours', false) $f$;`
const ROWS = `
INSERT INTO public.events (id, external_id, source, title, start_date, status, last_seen_at) VALUES
 ('${C}', 'gk-cmxd8fsbl00ueec0vq1wjzr5q', 'gisekibris', 'BOTTEGA 18', '2026-12-18 20:00+00', 'approved', '2026-12-16 04:16:34.36+00'),
 ('b0000000-0000-4000-8000-000000000001', 'gk-other-date', 'gisekibris', 'OTHER STABIL', '2026-12-26 18:00+00', 'approved', ${FEED}),
 ('00000000-0000-4000-8000-000000000001', 'x1', 'manual', 'other', '2026-12-30 18:00+00', 'rejected', NULL);`
const FIXTURES = { 'a: ev_guard_write only': BASE + ROWS, 'b: after 20261290 (real trigger bodies)': BASE + AFTER_1290 + ROWS }

let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const mutant = (name, from, to) => {
  if (!SQL.includes(from)) throw new Error(`${name}: anchor missing`)
  const p = join(dir, name.replace(/\W+/g, '_') + '.sql'); writeFileSync(p, SQL.replace(from, () => to)); return p
}
const others = (n, seen, tag) => `INSERT INTO public.events (id, external_id, source, title, start_date, status, last_seen_at)
  SELECT gen_random_uuid(), '${tag}' || g, 'gisekibris', '${tag}' || g, ${NOW} + interval '20 days', 'approved', ${seen} FROM generate_series(1, ${n}) g;`
const STALE = `${NOW} - interval '5 days'`
const rows = async (d) => JSON.stringify((await d.query('SELECT * FROM public.events ORDER BY id')).rows)
const restOf = async (d) => JSON.stringify((await d.query('SELECT * FROM public.events WHERE id <> $1 ORDER BY id', [C])).rows)
const target = async (d) => (await d.query(`SELECT * FROM public.events WHERE id = $1`, [C])).rows[0]
const hiddenIds = async (d) => (await d.query(`SELECT title FROM public.events WHERE status = 'rejected' AND rejection_reason = $1 ORDER BY title`, [REASON])).rows.map(r => r.title)
const refused = async (name, d, p, msg) => {
  const before = await rows(d), r = await applyFile(d, p)
  await d.exec('ROLLBACK; RESET ROLE;')
  t(`${name}: refused`, r.ok, false); t(`  says "${msg}"`, (r.msg || '').includes(msg), true); t('  nothing changed', await rows(d) === before, true)
}

for (const [label, fixture] of Object.entries(FIXTURES)) {
  // 40 more events the feed still lists, so one stale event is far from the push cap, as in production
  const fresh = (extra = '') => freshDb(fixture + others(40, FEED, 'f') + extra)
  console.log(`\n=== fixture ${label} ===`)

  console.log('fixture check')
  const probe = await fresh()
  const trg = (await probe.query(`SELECT string_agg(tgname, ', ' ORDER BY tgname) s FROM pg_trigger WHERE tgrelid = 'public.events'::regclass AND NOT tgisinternal`)).rows[0].s
  t('triggers on events', trg, label.startsWith('a') ? 'ev_guard_write' : 'ev_guard_write, events_before_delete, events_set_nightlife')
  if (!label.startsWith('a')) {
    await probe.exec(`UPDATE public.events SET category = 'nightlife' WHERE id = '${C}'`)
    t('  positive control: events_set_nightlife fires on UPDATE OF category', (await target(probe)).is_nightlife, true)
  }

  console.log('hide')
  const db = await fresh(), before = await rows(db), restBefore = await restOf(db)
  const c0 = await target(db)
  t('applies', await applyFile(db, HIDE), { ok: true, msg: null })
  t('exactly Bottega is hidden', await hiddenIds(db), ['BOTTEGA 18'])
  t('every other row is byte-identical', await restOf(db) === restBefore, true)
  const c1 = await target(db)
  const diff = Object.keys(c1).filter(k => JSON.stringify(c1[k]) !== JSON.stringify(c0[k])).sort()
  t('on Bottega only status and rejection_reason changed', diff, ['rejection_reason', 'status'])
  await refused('second run', db, HIDE, 'the event is not approved any more')

  console.log('undo')
  t('applies', (await applyFile(db, UNDO)).ok, true)
  t('  nobody is hidden', await hiddenIds(db), [])
  t('  the whole table is as before hide + undo', await rows(db) === before, true)
  await refused('second undo', db, UNDO, 'nothing to undo')

  console.log('refusals of the hide')
  await refused('a wrong external_id', await fresh(`UPDATE public.events SET external_id = 'gk-other' WHERE id = '${C}';`), HIDE, 'is not the expected gisekibris row')
  await refused('a moved start_date', await fresh(`UPDATE public.events SET start_date = start_date + interval '1 day' WHERE id = '${C}';`), HIDE, 'is not the expected gisekibris row')
  await refused('another source', await fresh(`UPDATE public.events SET source = 'manual' WHERE id = '${C}';`), HIDE, 'is not the expected gisekibris row')
  await refused('the row is gone', await fresh(`DELETE FROM public.events WHERE id = '${C}';`), HIDE, 'is not the expected gisekibris row')
  await refused('last_seen_at moved (listed again)', await fresh(`UPDATE public.events SET last_seen_at = ${FEED} WHERE id = '${C}';`), HIDE, 'listed the event again')
  await refused('last_seen_at moved by a millisecond', await fresh(`UPDATE public.events SET last_seen_at = last_seen_at + interval '1 millisecond' WHERE id = '${C}';`), HIDE, 'listed the event again')
  await refused('status cancelled meanwhile', await fresh(`UPDATE public.events SET status = 'cancelled' WHERE id = '${C}';`), HIDE, 'not approved any more')
  await refused('status rejected meanwhile', await fresh(`UPDATE public.events SET status = 'rejected', rejection_reason = 'another reason' WHERE id = '${C}';`), HIDE, 'not approved any more')
  const notifier = `CREATE FUNCTION public.n() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN INSERT INTO public.notifications DEFAULT VALUES; RETURN NEW; END $f$;
    CREATE TRIGGER zz AFTER UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.n();`
  await refused('a trigger that inserts into notifications', await fresh(notifier), HIDE, 'could notify someone (zz)')
  await refused('a trigger that calls pg_notify', await fresh(`CREATE FUNCTION public.n() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN PERFORM pg_notify('a','b'); RETURN NEW; END $f$;
    CREATE TRIGGER zz AFTER UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.n();`), HIDE, 'could notify someone (zz)')
  await refused('a trigger that calls notify_admins()', await fresh(`CREATE FUNCTION public.n() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN PERFORM notify_admins('x'); RETURN NEW; END $f$;
    CREATE TRIGGER zz AFTER UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.n();`), HIDE, 'could notify someone (zz)')
  t('a harmless extra trigger (no notify) does not block the hide', (await applyFile(await fresh(`CREATE FUNCTION public.n() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$;
    CREATE TRIGGER zz BEFORE UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.n();`), HIDE)).ok, true)

  console.log('refusals of the undo')
  const hidden = async (extra = '') => { const d = await fresh(); await applyFile(d, HIDE); if (extra) await d.exec(extra); return d }
  await refused('a trigger that notifies', await hidden(notifier), UNDO, 'could notify someone (zz)')
  await refused('a trigger that calls notify_admins()', await hidden(`CREATE FUNCTION public.n() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN PERFORM notify_admins('x'); RETURN NEW; END $f$;
    CREATE TRIGGER zz AFTER UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.n();`), UNDO, 'could notify someone (zz)')
  await refused('rejected for another reason', await hidden(`UPDATE public.events SET rejection_reason = 'another reason' WHERE id = '${C}';`), UNDO, 'nothing to undo')
  await refused('never hidden (still approved)', await fresh(), UNDO, 'nothing to undo')

  console.log('the off-sale push cap (n = other stale events, hide takes Bottega from the count)')
  await refused('5 other stale (6 → 5, no longer over 5 or 25%)', await fresh(others(5, STALE, 's')), HIDE, 'lift the off-sale push cap')
  t('6 other stale (7 → 6, still capped): applies', (await applyFile(await fresh(others(6, STALE, 's')), HIDE)).ok, true)
  t('0 other stale (1 → 0, never capped): applies', (await applyFile(await fresh(), HIDE)).ok, true)
  // 11 fresh + the other date + 4 stale: after = 4 of 16 = exactly 25%: the cap is off at 25%
  await refused('exactly 25% left (5 of 17 → 4 of 16)', await freshDb(fixture + others(11, FEED, 'f') + others(4, STALE, 's')), HIDE, 'lift the off-sale push cap')
  t('just over 25% left (5 of 16 → 4 of 15), still capped: applies', (await applyFile(await freshDb(fixture + others(10, FEED, 'f') + others(4, STALE, 's')), HIDE)).ok, true)

  console.log('mutants of the hide (the guard must say so)')
  await refused('an UPDATE that also hits another row', await fresh(),
    mutant('wide', `  RAISE NOTICE 'HIDDEN`, `  UPDATE public.events SET status = 'rejected' WHERE title = 'OTHER STABIL';\n  RAISE NOTICE 'HIDDEN`), 'an event outside the one changed')
  await refused('a wrong reason text', await fresh(), mutant('reason', `SET status = 'rejected', rejection_reason = c_reason`, `SET status = 'rejected', rejection_reason = 'x'`), 'does not read rejected with the reason')
}

console.log(bad ? `\n${bad} BAD` : '\nall passed')
process.exit(bad ? 1 : 0)
