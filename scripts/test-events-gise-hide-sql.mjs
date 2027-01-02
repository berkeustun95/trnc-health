// 20261292 (hide three Gişe events) and its three per-event undo files on the PGlite harness (PG 18; prod is older).
// Fixture: an events table with the columns the files touch. It models no RLS: the files run as the table owner.
//
//   node scripts/test-events-gise-hide-sql.mjs
import { fileURLToPath } from 'node:url'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile } from './migration-harness.mjs'

const path = (n) => fileURLToPath(new URL(`../supabase/migrations/${n}`, import.meta.url))
// The clock is fixed at 16 Dec 2026 10:00 Cyprus: the real shows pass, and with the live clock this file would go red for every PR after them.
const NOW = `timestamptz '2026-12-16 08:00:00+00'`
const REAL = readFileSync(path('20261292_events_gise_hide_three.sql'), 'utf8')
if (REAL.split('x.start_date > now()').length !== 3) throw new Error('expected the clock in exactly two places of 20261292')
const SQL = REAL.replaceAll('x.start_date > now()', `x.start_date > ${NOW}`)
const dir = mkdtempSync(join(tmpdir(), 'ev-hide-'))
const HIDE = join(dir, 'hide.sql'); writeFileSync(HIDE, SQL)
const REASON = 'Left Gişe feed, hidden 15 Dec'
const Y = '0f162cc6-e417-4d62-b2ca-6e0bd156c5b0', O = 'fc57de56-2271-473f-b51f-5ca18d2427ea', M = '1a876a2d-447b-423d-99b9-5a08e3ccf12d'
const UNDO = { [Y]: '20261293_undo_events_gise_hide_yusuf_19dec.sql', [O]: '20261294_undo_events_gise_hide_oguzhan_19dec.sql', [M]: '20261295_undo_events_gise_hide_maskeliler_23dec.sql' }
const FIXTURE = `
CREATE TABLE public.events (id uuid PRIMARY KEY, external_id text UNIQUE, source text, title text, start_date timestamptz,
  status text NOT NULL, rejection_reason text, last_seen_at timestamptz, updated_at timestamptz DEFAULT '2026-12-01');
CREATE FUNCTION public.ev_guard_write() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$;
CREATE TRIGGER ev_guard_write BEFORE INSERT OR UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.ev_guard_write();
CREATE SCHEMA private;
-- the body of 20261261
CREATE FUNCTION private.event_off_sale(e public.events) RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT e.status = 'cancelled' OR COALESCE(e.source = 'gisekibris'
     AND e.last_seen_at < (SELECT max(x.last_seen_at) FROM public.events x WHERE x.source = 'gisekibris') - interval '20 hours', false) $f$;
INSERT INTO public.events (id, external_id, source, title, start_date, status, last_seen_at) VALUES
 ('${Y}', 'gk-Xz2PcM8zcsO4M9GmZFCb', 'gisekibris', 'Y 19', '2026-12-19 18:00+00', 'approved', '2026-11-18 13:04:17.174+00'),
 ('${O}', 'gk-cmwdvwt1f0090echd1lqr4l6b', 'gisekibris', 'O 19', '2026-12-19 18:00+00', 'approved', '2026-12-12 04:16:41.494+00'),
 ('${M}', 'gk-iJde8UZp2mFNErAX9Yh0', 'gisekibris', 'M 23', '2026-12-23 18:00+00', 'approved', '2026-12-01 22:39:45.018+00'),
 ('a20324d4-f534-4ae5-afd0-56c0dcc1eca3', 'gk-ZXcLMaUFAPUIKniFYjn9', 'gisekibris', 'M 16', '2026-12-16 18:00+00', 'approved', ${NOW}),
 ('fcc166ce-900c-4112-b937-71284981f903', 'gk-cmwdvxjw00091echdvb495odf', 'gisekibris', 'O 26', '2026-12-26 18:00+00', 'approved', ${NOW}),
 ('b981923d-a9d6-4874-a9f1-a3d0bbefd3e2', 'gk-cmwx5cs8h004jecucl1si0ua3', 'gisekibris', 'O 31', '2026-12-31 18:30+00', 'approved', ${NOW}),
 ('00000000-0000-4000-8000-000000000001', 'x1', 'manual', 'other', '2026-12-30 18:00+00', 'rejected', NULL);`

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
// 40 more events the feed still lists, so three stale ones are far from the push cap, as in production
const fresh = (extra = '') => freshDb(FIXTURE + others(40, NOW, 'f') + extra)
const rows = async (d) => JSON.stringify((await d.query('SELECT * FROM public.events ORDER BY id')).rows)
const hidden = async (d) => (await d.query(`SELECT title FROM public.events WHERE status = 'rejected' AND rejection_reason = $1 ORDER BY title`, [REASON])).rows.map(r => r.title)
const visible = async (d) => (await d.query(`SELECT title FROM public.events WHERE status = 'approved' AND title NOT LIKE 'f%' ORDER BY title`)).rows.map(r => r.title)
const refused = async (name, d, p, msg) => {
  const before = await rows(d), r = await applyFile(d, p)
  await d.exec('ROLLBACK; RESET ROLE;')
  t(`${name}: refused`, r.ok, false); t(`  says "${msg}"`, (r.msg || '').includes(msg), true); t('  nothing changed', await rows(d) === before, true)
}

console.log('hide')
const db = await fresh(), before = await rows(db)
t('applies', await applyFile(db, HIDE), { ok: true, msg: null })
t('exactly the three are hidden', await hidden(db), ['M 23', 'O 19', 'Y 19'])
t('the other dates still show', await visible(db), ['M 16', 'O 26', 'O 31'])
await refused('second run', db, HIDE, 'all three were skipped')

console.log('undo, one event at a time')
const left = { [Y]: ['M 23', 'O 19'], [O]: ['M 23'], [M]: [] }
for (const id of [Y, O, M]) {
  t(`${UNDO[id].slice(0, 8)} applies`, (await applyFile(db, path(UNDO[id]))).ok, true)
  t('  only that event is back', await hidden(db), left[id])
  await refused(`${UNDO[id].slice(0, 8)} again`, db, path(UNDO[id]), 'nothing to undo')
}
t('after all three undos every row is as before', await rows(db) === before, true)

console.log('skips and refusals')
const relisted = await fresh(`UPDATE public.events SET last_seen_at = ${NOW} WHERE id = '${O}';`)
t('a relisted event: file applies', (await applyFile(relisted, HIDE)).ok, true)
t('  and only the relisted one is left alone', await hidden(relisted), ['M 23', 'Y 19'])
const cancelled = await fresh(`UPDATE public.events SET status = 'cancelled' WHERE id = '${Y}';`)
t('a cancelled event: file applies', (await applyFile(cancelled, HIDE)).ok, true)
t('  and stays cancelled', (await cancelled.query(`SELECT status FROM public.events WHERE id = '${Y}'`)).rows[0].status, 'cancelled')
await refused('a moved date', await fresh(`UPDATE public.events SET start_date = start_date + interval '1 day' WHERE id = '${M}';`), HIDE, 'is not the expected gisekibris row')
await refused('the same id from another source', await fresh(`UPDATE public.events SET source = 'manual' WHERE id = '${M}';`), HIDE, 'is not the expected gisekibris row')
await refused('a protected date missing', await fresh(`DELETE FROM public.events WHERE title = 'O 26';`), HIDE, 'must stay is not as expected')
await refused('a trigger that notifies', await fresh(`CREATE FUNCTION public.n() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN INSERT INTO notifications DEFAULT VALUES; RETURN NEW; END $f$;
  CREATE TRIGGER zz AFTER UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.n();`), HIDE, 'not exactly ev_guard_write')
const undoTrig = await fresh(`CREATE FUNCTION public.n() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN INSERT INTO public.notifications DEFAULT VALUES; RETURN NEW; END $f$;`)
await applyFile(undoTrig, HIDE)
await undoTrig.exec(`CREATE TRIGGER zz AFTER UPDATE ON public.events FOR EACH ROW EXECUTE FUNCTION public.n();`)
await refused('undo with a trigger that notifies', undoTrig, path(UNDO[Y]), 'could notify someone (zz)')
for (const id of [Y, O, M]) {
  const d = await fresh()
  await applyFile(d, HIDE)
  await d.exec(`CREATE OR REPLACE FUNCTION public.ev_guard_write() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN PERFORM notify_admins('x'); RETURN NEW; END $f$;`)
  await refused(`${UNDO[id].slice(0, 8)} with a trigger that calls notify_admins()`, d, path(UNDO[id]), 'could notify someone (ev_guard_write)')
  // the organiser migration's guard compares a column named notify_followers: that notifies nobody and must not block an undo
  await d.exec(`ALTER TABLE public.events ADD COLUMN notify_followers boolean;
    CREATE OR REPLACE FUNCTION public.ev_guard_write() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
    IF false AND (NEW.notify_followers IS DISTINCT FROM OLD.notify_followers) THEN RAISE EXCEPTION 'x'; END IF; RETURN NEW; END $f$;`)
  t(`${UNDO[id].slice(0, 8)} with a guard that names the column notify_followers: applies`, await applyFile(d, path(UNDO[id])), { ok: true, msg: null })
}

console.log('the off-sale push cap (n = other upcoming events; stale or fresh)')
await refused('3 other stale events (6 → 3)', await fresh(others(3, STALE, 's')), HIDE, 'lift the off-sale push cap')
t('2 other stale events (5 → 2, never capped): applies', (await applyFile(await fresh(others(2, STALE, 's')), HIDE)).ok, true)
t('6 other stale events (9 → 6, still capped): applies', (await applyFile(await fresh(others(6, STALE, 's')), HIDE)).ok, true)
await refused('exactly 5 left (8 → 5): the cap is off at 5', await fresh(others(5, STALE, 's')), HIDE, 'lift the off-sale push cap')
// 3 protected + 9 fresh + 4 stale = 16 left, 4 of them off sale = exactly 25%: the cap is off at 25%
await refused('exactly 25% left (7 of 19 → 4 of 16)', await freshDb(FIXTURE + others(9, NOW, 'f') + others(4, STALE, 's')), HIDE, 'lift the off-sale push cap')
t('just over 25% left (7 of 18 → 4 of 15), still capped: applies', (await applyFile(await freshDb(FIXTURE + others(8, NOW, 'f') + others(4, STALE, 's')), HIDE)).ok, true)
await refused('a small feed (4 of 14 → 1 of 11)',
  await freshDb(FIXTURE + others(7, NOW, 'f') + others(1, STALE, 's')), HIDE, 'lift the off-sale push cap')
const other = await fresh(`UPDATE public.events SET status = 'rejected', rejection_reason = 'another reason' WHERE id = '${Y}';`)
await refused('undo of a rejection made for another reason', other, path(UNDO[Y]), 'nothing to undo')

console.log('mutants')
await refused('an UPDATE that also hits another row', await fresh(),
  mutant('wide', `    v_done := v_done || r.id;`, `    UPDATE public.events SET status = 'rejected' WHERE title = 'O 26';\n    v_done := v_done || r.id;`), 'an event outside the three changed')
await refused('a wrong reason text', await fresh(), mutant('reason', `rejection_reason = c_reason\n     WHERE`, `rejection_reason = 'x'\n     WHERE`), 'not every hidden event')

console.log(bad ? `\n${bad} BAD` : '\nall passed')
process.exit(bad ? 1 : 0)
