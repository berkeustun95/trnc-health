// 20261330 (event-maintenance: three work lists, two cron jobs, one Data jobs row), 20261339 (a hidden organiser event keeps its poster)
// and their held undos 20261331 / 20261340 against the PGlite harness
// (PostgreSQL 18; prod is 17.6). Fixture: scripts/lib/events-organiser-fixture.mjs (fabricated accounts only).
//
// THE QUESTION: which storage files do the lists name, and which do they leave alone? Ended, cancelled, hidden, removed and replaced posters
// are named; live and (in 5-minute mode) pending ones are not; orphans are named only when nothing needs the file. Only service_role can call.
// MAINT_FILE=<path> / POSTER_FILE=<path> run the harness against another copy of 20261330 / 20261339 (red-first runs against a broken scratch copy).
// NOT evidence of: the Storage API, pg_cron / pg_net / Vault behaviour (stubs), PostgREST, the edge function (its Deno tests), PG 17.
// Run by hand: node scripts/test-event-maintenance-sql.mjs
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
import { FIXTURE, dir, cutFn, SOC1, SOC2, P1, PC, MIG, CUST, ADMIN, U5, U6, U7 } from './lib/events-organiser-fixture.mjs'

const FILE = '20261330_event_maintenance.sql', UNDO = '20261331_undo_event_maintenance.sql'
const PATH = process.env.MAINT_FILE || dir(FILE)
const PROT = '20261339_event_poster_protection.sql', PROT_UNDO = '20261340_undo_event_poster_protection.sql'
const PPATH = process.env.POSTER_FILE || dir(PROT)
let bad = 0, nOk = 0
const ok = (name, cond, detail = '') => { if (cond) nOk++; else bad++; console.log(`  ${cond ? 'ok ' : 'BAD'} ${name}${cond || !detail ? '' : `  -- ${detail}`}`) }
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); await d.exec('RESET ROLE;'); return r }
const refused = (name, r, part) => ok(name, r.ok === false && String(r.msg).includes(part) && String(r.msg).includes('Nothing applied'), `got ${r.ok ? 'ok' : r.msg}`)
const rows = async (d, sql, params = []) => (await d.query(sql, params)).rows
const count = async (d, sql) => (await rows(d, `SELECT count(*)::int n FROM ${sql}`))[0].n

// What the harness lacks, as far as this file and its undo read it. The gate and event_listed_until are the repo's own bodies.
const EXTRA = `
CREATE SCHEMA vault;
CREATE TABLE vault.secrets (name text);
CREATE VIEW vault.decrypted_secrets AS SELECT name, 'fabricated'::text AS decrypted_secret FROM vault.secrets;
INSERT INTO vault.secrets (name) VALUES ('novest_sync_key');
DROP FUNCTION net.http_post(text, jsonb, jsonb);
CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}', headers jsonb DEFAULT '{}', timeout_milliseconds int DEFAULT 5000) RETURNS bigint LANGUAGE sql AS $f$
  INSERT INTO net.calls (url, body) VALUES (url, body) RETURNING id $f$;
CREATE TABLE public.data_job_runs (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, job_key text NOT NULL REFERENCES public.data_jobs (key), started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz, outcome text NOT NULL, error_class text, source text NOT NULL, run_ref text);
ALTER TABLE public.data_job_runs ENABLE ROW LEVEL SECURITY;
`
const fresh = async (apply = true) => {
  const d = await freshDb(FIXTURE)
  for (const f of [SOC1, SOC2, P1, PC, MIG]) { const r = await applyFile(d, dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  await d.exec(EXTRA)
  await d.exec(cutFn('20261210_data_jobs_switches.sql', 'CREATE OR REPLACE FUNCTION public.data_job_gate('))
  await d.exec(cutFn('20261261_event_going.sql', 'CREATE OR REPLACE FUNCTION public.event_listed_until('))
  if (apply) { const r = await applyFile(d, PATH); if (!r.ok) throw new Error(`${FILE}: ${r.msg}`) }
  return d
}

const protect = async d => { const r = await applyFile(d, PPATH); if (!r.ok) throw new Error(`${PROT}: ${r.msg}`) }

const uid = (p, n) => `${p}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const EV = n => uid('e', n), SUBM = n => uid('5', n)
const pub = (n, file = 'a.jpg') => `organiser/${SUBM(n)}/${file}`
const url = (n, file = 'a.jpg') => `https://x.invalid/storage/v1/object/public/event-images/${pub(n, file)}`
const obj = (d, bucket, name, { age = '2 days', etag = null } = {}) => d.query(
  `INSERT INTO storage.objects (bucket_id, name, created_at, metadata) VALUES ($1, $2, now() - $3::interval, $4::jsonb)`,
  [bucket, name, age, etag === null ? null : JSON.stringify(etag === 'none' ? {} : { eTag: etag })])
const event = (d, n, { start = '1 day', end = '2 days', status = 'approved', hidden = false, removed = false, images = [url(n)] } = {}) => d.query(
  `INSERT INTO public.events (id, organizer_id, organizer_name, title, start_date, end_date, status, source, hidden_at, removed_by_admin, images)
   VALUES ($1, $2, 'Org', 'Title', now() + $3::interval, now() + $4::interval, $5, 'organizer', CASE WHEN $6 THEN now() END, $7, $8)`,
  [EV(n), CUST, start, end, status, hidden, removed, images])
const submission = (d, n, { author = U5, state = 'approved', event: ev = null, photos = [] } = {}) => d.query(
  `INSERT INTO public.event_submissions (id, author_id, kind, state, event_id, photos) VALUES ($1, $2, 'new', $3, $4, $5)`,
  [SUBM(n), author, state, ev, photos])
const bucketSql = `INSERT INTO storage.buckets (id, name, public) VALUES ('event-submissions', 'event-submissions', false) ON CONFLICT (id) DO NOTHING`
const unwanted = async (d, pending = false, limit = 200) => (await rows(d, 'SELECT name FROM public.event_photo_unwanted($1, $2)', [pending, limit])).map(r => r.name).sort()
const orphans = async (d, limit = 500) => (await rows(d, 'SELECT bucket, name, submission_id, reason FROM public.event_photo_orphans($1)', [limit]))
const as = async (d, role, sub, sql, anonymous = false) => {
  await d.query("SELECT set_config('request.jwt.claims', $1, false)", [sub ? JSON.stringify({ sub, role: 'authenticated', ...(anonymous ? { is_anonymous: true } : {}) }) : ''])
  await d.exec(`SET ROLE ${role};`)
  try { await d.query(sql); return 'ok' } catch (e) { return String(e.message).split('\n')[0] } finally { await d.exec('RESET ROLE;'); await d.query("SELECT set_config('request.jwt.claims', '', false)") }
}
const VERIFY = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
const between = (a, b) => { const i = VERIFY.indexOf(a), j = VERIFY.indexOf(b, i); if (i < 0 || j < 0) throw new Error(`verify_schema slice missing: ${a}`); return VERIFY.slice(i, j) }
const Q1 = between('-- 1330-BEGIN', '-- 1330-END')
const Q2 = between('-- 1330-Q2-BEGIN', '-- 1330-Q2-END')
const Q3 = between('-- 1339-BEGIN', '-- 1339-END')
const posterToken = async d => (await rows(d, `SELECT NULL::text AS m, NULL::text AS d, NULL::boolean AS v WHERE false\n${Q3}`)).map(r => r.v)
// The 1205 "no row is paused" token is global: a job inserted paused must be named there, or it reads red after its apply.
const PAUSED_TOKEN = between("UNION ALL SELECT '20261205_data_jobs','data_jobs: no row is paused", '-- 1205-END')
const noOtherPaused = async d => (await rows(d, `SELECT NULL::text AS m, NULL::text AS d, NULL::boolean AS v WHERE false\n${PAUSED_TOKEN}`))[0].v
const tokens = async d => {
  const q1 = await rows(d, `SELECT NULL::text AS m, NULL::text AS d, NULL::boolean AS v WHERE false\n${Q1}`)
  const q2 = await rows(d, `SELECT NULL::text AS m, NULL::text AS d, NULL::text AS v WHERE false\n${Q2}`)
  return { q1: q1.map(r => r.v), q2: q2.map(r => r.v === 'OK') }
}

// Every statement of verify_schema.sql must parse. Postgres parses a whole multi-statement string before running any of it, so a
// stray ';' inside a UNION chain answers 42601 even on an empty database; missing tables (other codes) are expected there.
{
  const { PGlite } = await import('@electric-sql/pglite')
  const empty = new PGlite()
  let code = 'none'
  try { await empty.exec(VERIFY) } catch (e) { code = e.code }
  ok('verify_schema.sql parses as a whole (no syntax error in any statement)', code !== '42601', `got ${code}`)
  await empty.close()
}

console.log('1. apply')
{
  const d0 = await fresh(false)
  eq('before: none of the three lists exists', await count(d0, "pg_proc WHERE proname LIKE 'event\\_photo\\_%' AND proname IN ('event_photo_unwanted','event_photo_restore_due','event_photo_orphans')"), 0)
  const r = await applyFile(d0, PATH)
  ok('20261330 applies', r.ok, r.msg)
  const again = await applyFile(d0, PATH)
  ok('and applies a second time (same end state)', again.ok, again.msg)
  eq('two cron jobs, one data_jobs row covering both, PAUSED and switchable', (await rows(d0, "SELECT key, cron_jobnames, paused, switchable FROM public.data_jobs WHERE cron_jobnames && ARRAY['event-maintenance','event-maintenance-sweep']")),
    [{ key: 'event-maintenance', cron_jobnames: ['event-maintenance', 'event-maintenance-sweep'], paused: true, switchable: true }])
  eq('every cron job has exactly one data_jobs row', await count(d0, 'cron.job j WHERE (SELECT count(*) FROM public.data_jobs d WHERE j.jobname = ANY (d.cron_jobnames)) <> 1'), 0)
  eq('the sweep starts at 39 past 1 UTC, a minute the 5-minute job (2-57/5) never uses', (await rows(d0, "SELECT jobname, schedule FROM cron.job WHERE jobname LIKE 'event-maintenance%' ORDER BY jobname")).map(j => `${j.jobname} ${j.schedule}`),
    ['event-maintenance 2-57/5 * * * *', 'event-maintenance-sweep 39 1 * * *'])
  eq('the gate answers paused', (await rows(d0, "SELECT public.data_job_gate('event-maintenance', 'edge') AS g"))[0].g, 'paused')
  for (const j of await rows(d0, "SELECT command FROM cron.job WHERE jobname LIKE 'event-maintenance%' ORDER BY jobname")) await d0.exec(j.command)
  eq('both commands run and send their own body', (await rows(d0, 'SELECT body FROM net.calls ORDER BY id')).map(x => x.body), [{ apply: true }, { apply: true, sweep: true }])
  eq('verify_schema: the global "no row is paused" token stays OK with this job paused', await noOtherPaused(d0), true)
  // The fixture holds few jobs, so the control adds its own paused one.
  await d0.exec("INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, sort, switchable, paused) VALUES ('control-job', 'cron_http', 'maintenance', ARRAY['control-job'], 999, true, true)")
  eq('and still reads red for any other paused job (control)', await noOtherPaused(d0), false)
  await d0.exec("DELETE FROM public.data_jobs WHERE key = 'control-job'")
  eq('verify_schema: every new token reads OK after the apply', await tokens(d0), { q1: [true, true, true], q2: [true, true] })
  await d0.exec('DROP POLICY "public read event images" ON storage.objects')
  eq('and the storage-policy token goes false without that policy (control)', (await tokens(d0)).q1, [true, true, false])
}

console.log('\n2. public files (event_photo_unwanted)')
{
  const d = await fresh()
  await d.exec(bucketSql)
  const cases = [
    [1, 'live', {}],
    [2, 'ended', { start: '-3 days', end: '-1 day' }],
    [3, 'cancelled', { status: 'cancelled' }],
    [4, 'hidden', { hidden: true }],
    [5, 'removed', { removed: true }],
    [6, 'replaced poster', { images: [url(6, 'new.jpg')] }],
    [7, 'ended with no end date', { start: '-3 days', end: null }],
    [8, 'live, URL with a query string', { images: [`${url(8)}?v=1`] }],
    [9, 'live with no end date', { start: '1 day', end: null }],
  ]
  for (const [n, , o] of cases) {
    await event(d, n, o.end === null ? { ...o, end: null } : o)
    await submission(d, n, { event: EV(n) })
    await obj(d, 'event-images', pub(n))
  }
  await obj(d, 'event-images', pub(6, 'new.jpg'))
  await submission(d, 10, { state: 'pending' }); await obj(d, 'event-images', pub(10))
  await obj(d, 'event-images', `events/${U5}/other.jpg`)
  await obj(d, 'event-images', 'organiser/not-a-uuid/a.jpg')
  const want = [2, 3, 4, 5, 6, 7].map(n => pub(n)).sort()
  eq('5-minute mode: ended, cancelled, hidden, removed, replaced and past-cutoff are listed; live and pending are not', await unwanted(d), want)
  eq('with pending included (sweep) the pending file joins', await unwanted(d, true), [...want, pub(10)].sort())
  eq('the limit is honoured', (await unwanted(d, false, 2)).length, 2)
  eq('it returns the submission id of each file', (await rows(d, 'SELECT count(*)::int n FROM public.event_photo_unwanted(true, 200) WHERE submission_id IS DISTINCT FROM split_part(name, \'/\', 2)'))[0].n, 0)

  console.log('\n3. queued restores (event_photo_restore_due)')
  const move = (ev, direction, done = false) => d.query(`INSERT INTO public.event_photo_moves (event_id, direction, reason, done_at) VALUES ($1, $2, 'restored', CASE WHEN $3 THEN now() END)`, [ev, direction, done])
  await move(EV(1), 'to_public'); await move(EV(2), 'to_public'); await move(EV(4), 'to_public'); await move(EV(99), 'to_public')
  await move(EV(3), 'to_private'); await move(EV(9), 'to_public', true)
  eq('open to_public rows only, each with whether the event is live now', (await rows(d, 'SELECT event_id, live FROM public.event_photo_restore_due(20) ORDER BY queue_id')).map(r => [r.event_id, r.live]),
    [[EV(1), true], [EV(2), false], [EV(4), false], [EV(99), false]])
}

console.log('\n4. orphans (event_photo_orphans)')
{
  const d = await fresh()
  await d.exec(bucketSql)
  const priv = (author, n, file = 'a.jpg') => `${author}/${SUBM(n)}/${file}`
  const parked = (n, file = 'a.jpg', stamp = '1700000000') => `superseded/${SUBM(n)}/${stamp}-${file}`
  // 20: a banned account's deleted draft: no submission row, file still public
  await obj(d, 'event-images', pub(20))
  // 21: no submission, but an event still names it
  await obj(d, 'event-images', pub(21)); await event(d, 21)
  // 22: a deleted account: its submission rows cascade away, its private files stay
  await d.query('INSERT INTO auth.users (id, is_anonymous) VALUES ($1, false)', [uid('d', 1)])
  await submission(d, 22, { author: uid('d', 1), state: 'draft' })
  await obj(d, 'event-submissions', priv(uid('d', 1), 22)); await obj(d, 'event-submissions', parked(22))
  eq('before the account is deleted its files are not listed', (await orphans(d)).filter(o => o.submission_id === SUBM(22)).length, 0)
  await d.query('DELETE FROM auth.users WHERE id = $1', [uid('d', 1)])
  // 23: no submission, younger than 24 h
  await obj(d, 'event-submissions', priv(U6, 23), { age: '23 hours' })
  // 24: a live submission's private file
  await submission(d, 24); await obj(d, 'event-submissions', priv(U5, 24), { etag: '"k"' })
  // 25..29: parked copies next to a submission
  await submission(d, 25); await obj(d, 'event-submissions', priv(U5, 25), { etag: '"same"' }); await obj(d, 'event-submissions', parked(25), { etag: '"same"' })
  await submission(d, 26); await obj(d, 'event-submissions', priv(U5, 26), { etag: '"one"' }); await obj(d, 'event-submissions', parked(26), { etag: '"two"' })
  await submission(d, 27); await obj(d, 'event-submissions', parked(27), { etag: '"x"' })
  await submission(d, 28, { photos: [`${U7}/${SUBM(28)}/a.jpg`] }); await obj(d, 'event-submissions', `${U7}/${SUBM(28)}/a.jpg`, { etag: '"p"' }); await obj(d, 'event-submissions', parked(28, 'a.jpg', '1700000000-2'), { etag: '"p"' })
  await submission(d, 29); await obj(d, 'event-submissions', priv(U5, 29), { etag: 'none' }); await obj(d, 'event-submissions', parked(29), { etag: 'none' })
  // other folders are not this job's
  await obj(d, 'event-images', `events/${U5}/other.jpg`); await obj(d, 'event-images', 'loose.jpg')
  const got = await orphans(d)
  const of = n => got.filter(o => o.submission_id === SUBM(n)).map(o => `${o.reason}:${o.name}`).sort()
  eq('a public file with no submission is a public orphan', of(20), [`public_orphan:${pub(20)}`])
  eq('one a live event still names is left alone', of(21), [])
  eq('a deleted account: its private and parked files are private orphans', of(22), [`private_orphan:${priv(uid('d', 1), 22)}`, `private_orphan:${parked(22)}`])
  eq('under 24 hours is left alone', of(23), [])
  eq('a file with a submission is left alone', of(24), [])
  eq('a parked copy equal to the kept file is superseded (the kept file is not listed)', of(25), [`superseded:${parked(25)}`])
  eq('a parked copy that differs is left alone', of(26), [])
  eq('a parked copy with no kept file is left alone', of(27), [])
  eq('the kept file is found through the submission\'s photos entry', of(28), [`superseded:${parked(28, 'a.jpg', '1700000000-2')}`])
  eq('no eTag on both: left alone', of(29), [])
  eq('nothing else is listed, public first', [got.length, got[0]?.reason], [5, 'public_orphan'])
  eq('the limit is honoured', (await orphans(d, 2)).length, 2)
}

console.log('\n4b. a public file is protected only by a live event or a hidden organiser event that can be restored (place events keep their row when the ex-member deletes the account)')
{
  const d = await fresh()
  await protect(d)
  const ex = uid('d', 2), place = uid('c', 1)
  await d.query('INSERT INTO auth.users (id, is_anonymous) VALUES ($1, false)', [ex])
  await d.query("INSERT INTO public.places (id, name, status) VALUES ($1, 'Fabricated place', 'active')", [place])
  // 40 ended, 41 live: both the place's events, both with a submission by the member who then leaves and deletes the account
  for (const [n, o] of [[40, { start: '-3 days', end: '-1 day' }], [41, {}]]) {
    await event(d, n, o)
    await d.query('UPDATE public.events SET owner_place_id = $2 WHERE id = $1', [EV(n), place])
    await submission(d, n, { author: ex, event: EV(n) })
    await obj(d, 'event-images', pub(n))
  }
  await d.query('SELECT private.release_place_events($1)', [place])
  eq('before the account goes: nothing is an orphan, the ended file is for the move path', [(await orphans(d)).length, await unwanted(d)], [0, [pub(40)]])
  await d.query('DELETE FROM auth.users WHERE id = $1', [ex])
  eq('both event rows stay with no organiser, both submissions are gone', [await count(d, 'public.events WHERE organizer_id IS NULL'), await count(d, 'public.event_submissions')], [2, 0])
  eq('the ended one is now an orphan, the live one is not', (await orphans(d)).map(o => `${o.reason}:${o.name}`), [`public_orphan:${pub(40)}`])
  // no submission: 42 is hidden but restorable, the rest can never be shown again (46-49 each break one part of that rule)
  const gone = [[42, { hidden: true }], [43, { removed: true }], [44, { status: 'cancelled' }], [46, { hidden: true, removed: true }],
    [47, { hidden: true, status: 'cancelled' }], [48, { hidden: true, start: '-3 days', end: '-1 day' }], [49, { hidden: true }]]
  for (const [n, o] of gone) { await event(d, n, o); await obj(d, 'event-images', pub(n)) }
  await d.query("UPDATE public.events SET source = 'manual' WHERE id = $1", [EV(49)])
  // ended, submission still there: never an orphan, it goes back to the private bucket
  await event(d, 45, { start: '-3 days', end: '-1 day' }); await submission(d, 45, { event: EV(45) }); await obj(d, 'event-images', pub(45))
  // hidden with its submission: still listed for the move (what may BE public did not change)
  await event(d, 50, { hidden: true }); await submission(d, 50, { event: EV(50) }); await obj(d, 'event-images', pub(50))
  eq('a hidden organiser event keeps its poster; removed, cancelled, ended and hidden non-organiser ones do not', (await orphans(d)).map(o => o.name).sort(), [40, 43, 44, 46, 47, 48, 49].map(n => pub(n)))
  eq('the files with a submission are listed for the move instead, the hidden one included', await unwanted(d), [pub(45), pub(50)])
}

console.log('\n5. who can call')
{
  const d = await fresh()
  for (const call of ['public.event_photo_unwanted(false, 1)', 'public.event_photo_restore_due(1)', 'public.event_photo_orphans(1)']) {
    const sql = `SELECT * FROM ${call}`
    const res = [await as(d, 'anon', null, sql), await as(d, 'authenticated', U5, sql), await as(d, 'authenticated', U6, sql, true), await as(d, 'authenticated', ADMIN, sql)]
    ok(`${call}: anon, customer, guest and admin sessions are refused`, res.every(x => x.includes('permission denied for function')), JSON.stringify(res))
    eq(`${call}: service_role can (positive control)`, await as(d, 'service_role', null, sql), 'ok')
  }
}

console.log('\n6. preflight and undo')
{
  const d = await fresh(false)
  await d.exec('DELETE FROM vault.secrets')
  refused('no Vault key: refused', await applyFile(d, PATH), 'novest_sync_key')
  await d.exec("INSERT INTO vault.secrets (name) VALUES ('novest_sync_key')")
  await d.exec('CREATE OR REPLACE FUNCTION public.event_listed_until(e public.events) RETURNS timestamptz LANGUAGE sql STABLE SET search_path = public, pg_temp AS $fn$ SELECT e.end_date $fn$;')
  refused('a changed event_listed_until(): refused', await applyFile(d, PATH), 'event_listed_until')
  eq('nothing was left behind', [await count(d, "cron.job WHERE jobname LIKE 'event-maintenance%'"), await count(d, "public.data_jobs WHERE key = 'event-maintenance'")], [0, 0])
}
{
  const d = await fresh()
  await d.exec("UPDATE public.data_jobs SET paused = false WHERE key = 'event-maintenance'")
  refused('the undo refuses while the job is on', await applyFile(d, dir(UNDO)), 'not paused')
  eq('and changed nothing', await count(d, "cron.job WHERE jobname LIKE 'event-maintenance%'"), 2)
  await d.exec("UPDATE public.data_jobs SET paused = true WHERE key = 'event-maintenance'; SELECT public.data_job_gate('event-maintenance', 'edge')")
  const r = await applyFile(d, dir(UNDO))
  ok('paused: the undo applies, run records included', r.ok, r.msg)
  eq('no job, row, function or ledger row is left', [await count(d, "cron.job WHERE jobname LIKE 'event-maintenance%'"), await count(d, "public.data_jobs WHERE key = 'event-maintenance'"),
    await count(d, "pg_proc WHERE proname IN ('event_photo_unwanted','event_photo_restore_due','event_photo_orphans')"), await count(d, `public.schema_migrations_applied WHERE filename = '${FILE}'`)], [0, 0, 0, 0])
  eq('verify_schema: the rows of an undone state are filtered out (the policy row stays)', await tokens(d), { q1: [true], q2: [] })
  refused('a second undo refuses', await applyFile(d, dir(UNDO)), 'nothing to undo')
  const back = await applyFile(d, PATH)
  ok('20261330 applies again after the undo', back.ok, back.msg)
}

console.log('\n7. 20261339: apply, restore, preflight, undo')
const ORPHANS_OID = "to_regprocedure('public.event_photo_orphans(integer)')"
const shape = async d => (await rows(d, `SELECT md5(prosrc) AS md5, obj_description(oid, 'pg_proc') AS comment FROM pg_proc WHERE oid = ${ORPHANS_OID}`))[0]
const listed = async d => (await orphans(d)).map(o => o.name)
// a report-hidden organiser event whose submission is gone
const hiddenWorld = async d => { await d.exec(bucketSql); await event(d, 42, { hidden: true }); await obj(d, 'event-images', pub(42)) }
{
  eq('verify_schema on a database without 20261330: false, not an error', await posterToken(await fresh(false)), [false])
  const d = await fresh()
  await hiddenWorld(d)
  const before = await shape(d)
  eq('before 20261339 (control): the hidden event\'s poster is listed for deletion', await listed(d), [pub(42)])
  eq('before 20261339: the verify token is false', await posterToken(d), [false])
  const r = await applyFile(d, PPATH)
  ok('20261339 applies', r.ok, r.msg)
  const again = await applyFile(d, PPATH)
  ok('and applies a second time', again.ok, again.msg)
  eq('the poster is no longer listed', await listed(d), [])
  eq('the verify token reads OK', await posterToken(d), [true])
  for (const role of [['anon', null], ['authenticated', U5], ['authenticated', U6, true], ['authenticated', ADMIN]]) {
    const res = await as(d, role[0], role[1], 'SELECT * FROM public.event_photo_orphans(1)', role[2])
    ok(`after 20261339: ${role[0]} ${role[1] ?? ''} is refused`, res.includes('permission denied for function'), res)
  }
  eq('after 20261339: service_role can (positive control)', await as(d, 'service_role', null, 'SELECT * FROM public.event_photo_orphans(1)'), 'ok')

  eq('an admin restores the event', await as(d, 'authenticated', ADMIN, `SELECT public.restore_hidden_event('${EV(42)}')`), 'ok')
  eq('it is shown again and its poster is still not listed', [await count(d, `public.events WHERE id = '${EV(42)}' AND hidden_at IS NULL`), (await listed(d)).length], [1, 0])
  eq('with its restore queued as live', (await rows(d, 'SELECT event_id, live FROM public.event_photo_restore_due(20)')), [{ event_id: EV(42), live: true }])
  await d.query('UPDATE public.events SET hidden_at = now() WHERE id = $1', [EV(42)])

  await d.exec("UPDATE public.data_jobs SET paused = false WHERE key = 'event-maintenance'")
  refused('the undo refuses while the job is on', await applyFile(d, dir(PROT_UNDO)), 'not paused')
  eq('and changed nothing', [(await shape(d)).md5 === before.md5, await posterToken(d)], [false, [true]])
  await d.exec("UPDATE public.data_jobs SET paused = true WHERE key = 'event-maintenance'")
  const u = await applyFile(d, dir(PROT_UNDO))
  ok('paused: the undo applies', u.ok, u.msg)
  eq('the 20261330 body and comment are back exactly', await shape(d), before)
  eq('and the old behaviour', await listed(d), [pub(42)])
  eq('its ledger row is gone, 20261330\'s stays', (await rows(d, "SELECT filename FROM public.schema_migrations_applied WHERE filename IN ($1, $2)", [FILE, PROT])).map(x => x.filename), [FILE])
  eq('after the undo the 20261339 token is filtered out, the 20261330 ones stay OK', [await posterToken(d), (await tokens(d)).q1], [[], [true, true, true]])
  eq('after the undo: an app role is still refused', (await as(d, 'authenticated', U5, 'SELECT * FROM public.event_photo_orphans(1)')).includes('permission denied for function'), true)
  refused('a second undo refuses', await applyFile(d, dir(PROT_UNDO)), 'nothing to undo')
  const back = await applyFile(d, PPATH)
  ok('20261339 applies again after its undo', back.ok, back.msg)
  eq('and protects again', [await listed(d), await posterToken(d)], [[], [true]])

  const u1 = await applyFile(d, dir(PROT_UNDO)), u2 = await applyFile(d, dir(UNDO))
  ok('20261340 then 20261331 both apply', u1.ok && u2.ok, `${u1.msg ?? ''} ${u2.msg ?? ''}`)
  eq('no list function is left and the token is filtered out', [await count(d, "pg_proc WHERE proname LIKE 'event\\_photo\\_orphans'"), await posterToken(d)], [0, []])
}
{
  const d = await fresh()
  await protect(d)
  const u = await applyFile(d, dir(UNDO))
  ok('20261331 alone after 20261339 applies', u.ok, u.msg)
  eq('the function is gone, the 20261339 ledger row stays, its token is filtered out',
    [await count(d, `pg_proc WHERE proname = 'event_photo_orphans'`), await count(d, `public.schema_migrations_applied WHERE filename = '${PROT}'`), await posterToken(d)], [0, 1, []])
  refused('20261340 then refuses (nothing to restore)', await applyFile(d, dir(PROT_UNDO)), 'missing or is not the body')
  const back = await applyFile(d, PATH)
  ok('20261330 applies again', back.ok, back.msg)
  eq('with the old body the token is red although 20261339 is recorded', await posterToken(d), [false])
  const p = await applyFile(d, PPATH)
  ok('and 20261339 applies over it', p.ok, p.msg)
  eq('token OK again', await posterToken(d), [true])
}
{
  refused('without 20261330: refused', await applyFile(await fresh(false), PPATH), '20261330')
  const broken = async (name, sql, part) => {
    const d = await fresh()
    await d.exec(sql)
    const was = await shape(d)
    refused(name, await applyFile(d, PPATH), part)
    eq(`${name}: nothing changed or recorded`, [await shape(d), await count(d, `public.schema_migrations_applied WHERE filename = '${PROT}'`)], [was, 0])
  }
  const orphansStub = `CREATE OR REPLACE FUNCTION public.event_photo_orphans(p_limit int DEFAULT 500) RETURNS TABLE (bucket text, name text, submission_id text, reason text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$ SELECT ''::text, ''::text, ''::text, ''::text WHERE false $fn$;`
  await broken('another orphans body: refused', orphansStub, 'event_photo_orphans')
  await broken('no orphans function: refused', 'DROP FUNCTION public.event_photo_orphans(int)', 'event_photo_orphans')
  await broken('a changed event_listed_until(): refused', 'CREATE OR REPLACE FUNCTION public.event_listed_until(e public.events) RETURNS timestamptz LANGUAGE sql STABLE SET search_path = public, pg_temp AS $fn$ SELECT e.end_date $fn$;', 'event_listed_until')
  await broken('no restore_hidden_event: refused', 'DROP FUNCTION public.restore_hidden_event(uuid)', 'restore_hidden_event')
  await broken('a restore with another guard: refused', 'DROP FUNCTION public.restore_hidden_event(uuid); CREATE FUNCTION public.restore_hidden_event(p_event_id uuid) RETURNS jsonb LANGUAGE sql AS $fn$ SELECT NULL::jsonb $fn$;', 'restore_hidden_event')
}

console.log(`\n${bad ? 'FAILED' : 'PASSED'}: ${nOk} ok, ${bad} bad`)
process.exit(bad ? 1 : 0)
