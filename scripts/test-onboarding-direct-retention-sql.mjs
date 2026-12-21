// 20261315_onboarding_events_direct_retention.sql on the PGlite harness, after 20261202 + 20261203 + 20261204 + 20261314
// (PostgreSQL 18; prod is 17.6, see supabase/CLAUDE.md). Run by hand:
//
//   node scripts/test-onboarding-direct-retention-sql.mjs
//
// Evidence of: the four direct_* names live 180 days and every other name 90 (at the hour, not only the day), what an explicit
// window does, who may run the purge, the file's refusals and mutants, and the verify_schema 1203 / 1315 tokens.
// NOT evidence of: pg_cron itself (a stub here) or prod's catalogs.
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { freshDb, applyFile } from './migration-harness.mjs'

const mig = f => fileURLToPath(new URL('../supabase/migrations/' + f, import.meta.url))
const BASE = ['20261202_onboarding_events.sql', '20261203_onboarding_events_retention.sql', '20261204_onboarding_events_start_choice.sql'].map(mig)
const F14 = mig('20261314_onboarding_events_push_asks.sql'), F15 = mig('20261315_onboarding_events_direct_retention.sql')
const SQL = readFileSync(F15, 'utf8')
const VS = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
const fixture = `
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid serial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, active boolean NOT NULL DEFAULT true);
CREATE FUNCTION cron.schedule(n text, s text, c text) RETURNS bigint LANGUAGE sql AS $f$ INSERT INTO cron.job (jobname, schedule, command) VALUES (n, s, c) RETURNING jobid $f$;
CREATE FUNCTION cron.unschedule(n text) RETURNS boolean LANGUAGE sql AS $f$ DELETE FROM cron.job WHERE jobname = n RETURNING true $f$;
`
let bad = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) bad++
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const build = async files => {
  const db = await freshDb(fixture)
  for (const f of files) { const r = await applyFile(db, f); if (!r.ok) return { db, err: r.msg, at: f } }
  return { db, err: null }
}
const token = n => {
  const x = VS.indexOf(`    -- ${n}-BEGIN`), y = VS.indexOf(`    -- ${n}-END`)
  if (x < 0 || y < x) throw new Error(`verify_schema anchors ${n} missing`)
  return `SELECT ok FROM (SELECT ''::text m, ''::text label, false ok WHERE false\n${VS.slice(x, y)}) z`
}
const T03 = token(1203), T15 = token(1315)
const tok = async (db, name, sql, want) => t(`verify_schema ${name}`, (await db.query(sql)).rows.map(r => r.ok), [want])

const DIRECT = ['direct_shown', 'direct_granted', 'direct_denied', 'direct_dismissed']
const OTHER = ['offer_shown', 'offer_granted', 'start_choice_guest', 'reoffer_shown', 'reoffer_direct_shown', 'reoffer_direct_granted', 'event_ask_shown', 'event_ask_granted']
const AGES = ['89 days 23 hours', '90 days 1 hour', '179 days 23 hours', '180 days 1 hour']
const seed = async db => {
  await db.exec('DELETE FROM public.onboarding_events')
  for (const e of [...DIRECT, ...OTHER]) for (const a of AGES)
    await db.query(`INSERT INTO public.onboarding_events (event, platform, runtime_version, created_at) VALUES ($1, 'android', $2::text, now() - $2::text::interval)`, [e, a])
}
const left = async db => {
  const out = {}
  for (const r of (await db.query('SELECT event, runtime_version v FROM public.onboarding_events ORDER BY event, created_at DESC')).rows) (out[r.event] ??= []).push(r.v)
  return [...DIRECT, ...OTHER].map(e => (out[e] ?? []).length)
}
const want = (d, o) => [...DIRECT.map(() => d), ...OTHER.map(() => o)]
const CMD = `(SELECT command FROM cron.job WHERE jobname = 'purge-onboarding-events')`
const purge = async (db, arg = '') => db.exec(arg ? `SELECT public.purge_onboarding_events(interval '${arg}')` : (await db.query(`SELECT ${CMD} c`)).rows[0].c)

console.log('0. tokens on an empty database: red, never an error')
{ const db = await freshDb(fixture); await tok(db, '1315', T15, false); await tok(db, '1203', T03, false) }

console.log('1. RED FIRST: without 20261315 the test counters go at 90 days too')
{
  const { db, err } = await build([...BASE, F14])
  t('the four earlier files apply', err, null)
  await tok(db, '1203 before (green)', T03, true); await tok(db, '1315 before (red)', T15, false)
  await seed(db); await purge(db)
  t('only the row under 90 days is left, for every name', await left(db), want(1, 1))
  await db.exec('DELETE FROM public.onboarding_events')
  await db.exec(`INSERT INTO public.onboarding_events (event, platform, created_at) VALUES ('offer_shown', 'ios', now() - interval '400 days')`)
  t('20261315 applies on top', (await applyFile(db, F15)).msg, null)
  t('  ...and its self-test committed no purge (the 400-day row is still there)', (await db.query('SELECT count(*)::int n FROM public.onboarding_events')).rows[0].n, 1)
}

console.log('2. after 20261315')
const { db, err } = await build([...BASE, F14, F15])
t('all five apply', err, null)
if (err) process.exit(1)
t('it applies a second time', (await applyFile(db, F15)).msg, null)
await tok(db, '1203 after', T03, true); await tok(db, '1315 after', T15, true)
t('one job, same schedule and command', (await db.query('SELECT jobname, schedule, command, active FROM cron.job')).rows,
  [{ jobname: 'purge-onboarding-events', schedule: '37 3 * * *', command: 'SELECT public.purge_onboarding_events()', active: true }])
await seed(db)
for (const role of ['anon', 'authenticated', 'service_role']) {
  let code = 'ALLOWED'
  try { await db.exec(`SET ROLE ${role}`); await db.exec('SELECT public.purge_onboarding_events()') } catch (e) { code = e.code } finally { await db.exec('RESET ROLE') }
  t(`${role} cannot run the purge`, code, '42501')
}
t('  ...and nothing was deleted', await left(db), want(4, 4))
await purge(db)
t('the stored command: direct_* keep 3 of 4 ages (180 days), the others 1 of 4 (90 days)', await left(db), want(3, 1))
await purge(db)
t('a second run changes nothing', await left(db), want(3, 1))
await seed(db); await purge(db, '2 days')
t("an explicit '2 days': others gone, direct_* still 180 days", await left(db), want(3, 0))
await seed(db); await purge(db, '200 days')
t("an explicit '200 days': everything kept", await left(db), want(4, 4))

console.log('3. refusals and mutants')
const dir = mkdtempSync(join(tmpdir(), 'onb-direct-ret-'))
const refused = async (name, files, msg) => {
  const r = await build(files)
  t(`${name}: refused by 20261315`, [r.err !== null, r.at === files[files.length - 1], (r.err || '').includes(msg)], [true, true, true])
}
await refused('without 20261314', [...BASE, F15], 'REFUSING: 20261314')
{
  const { db: d } = await build([...BASE, F14])
  await d.exec(`CREATE OR REPLACE FUNCTION public.purge_onboarding_events(p_older_than interval DEFAULT interval '90 days') RETURNS jsonb LANGUAGE sql AS $f$ SELECT '{}'::jsonb $f$`)
  const r = await applyFile(d, F15)
  t('an unknown live body: refused', [r.ok, String(r.msg).includes('REFUSING: the live purge_onboarding_events body')], [false, true])
}
const MD5 = /IS DISTINCT FROM '([0-9a-f]{32})'/.exec(SQL)[1]
// The body md5 check would catch every body mutant by itself; it is switched off so the behaviour probe has to.
const mutant = (name, from, to) => {
  const base = SQL.replace(`IS DISTINCT FROM '${MD5}'`, 'IS NULL')
  if (!base.includes(from) || base === SQL) { bad++; console.log(`  ✗ ${name}: anchor missing`); return null }
  const p = join(dir, name.replace(/\W+/g, '_') + '.sql'); writeFileSync(p, base.replace(from, () => to)); return p
}
const m = async (name, from, to, msg) => { const p = mutant(name, from, to); if (p) await refused(name, [...BASE, F14, p], msg) }
const WRONG = 'purge kept the wrong probe rows'
const LIST = "ARRAY['direct_shown','direct_granted','direct_denied','direct_dismissed']::text[]"
await m('one name forgotten', LIST, LIST.replace(",'direct_dismissed'", ''), WRONG)
await m('event_ask_shown kept long too', LIST, LIST.replace("'direct_shown'", "'direct_shown','event_ask_shown'"), WRONG)
await m('170 days', "interval '180 days');", "interval '170 days');", WRONG)
await m('direct_* never deleted', 'OR created_at < v_cut_direct', 'OR false', WRONG)
await m('everything 180 days', 'WHERE created_at < v_cut\n', 'WHERE created_at < v_cut_direct\n', WRONG)
await m('EXECUTE granted to service_role', '-- ─── Assertions.', 'GRANT EXECUTE ON FUNCTION public.purge_onboarding_events(interval) TO service_role;\n-- ─── Assertions.', 'EXECUTE held by service_role')
{
  const p = join(dir, 'md5.sql'); writeFileSync(p, SQL.replace("interval '180 days');", "interval '170 days');"))
  await refused('body differs from its md5', [...BASE, F14, p], "does not carry this file's body")
}

console.log('4. drift: the old body comes back, only the 1315 token notices')
{
  const body = /CREATE OR REPLACE FUNCTION public\.purge_onboarding_events[\s\S]*?\$function\$;/.exec(readFileSync(BASE[1], 'utf8'))[0]
  await db.exec(body)
  await tok(db, '1203', T03, true); await tok(db, '1315', T15, false)
}
console.log(bad ? `\n${bad} FAILED` : '\nALL PASS')
process.exit(bad ? 1 : 0)
