// Data jobs alert delivery (migration 20261297_data_jobs_alert_delivery.sql) against a Supabase-shaped Postgres
// (scripts/migration-harness.mjs; PGlite = PostgreSQL 18, prod is older). By hand: node scripts/test-data-jobs-alert-delivery-sql.mjs
//   --file=<path>  run the checks against another copy of the migration text (a red-first run against an earlier commit's file)
//   --old-body   RED-FIRST MODE: the schema half of the file (table, column, marked row) is made by hand and the watchdog stays the
//                20261253 body, so every behaviour check below runs against today's behaviour and must go red.
// Chain, as supabase-migrate applies it: 20261205, 20261210, 20261211, 20261218, 20261250, 20261253 (scripts/lib/daily-health-chain.mjs),
// plus the three stand-ins in ALERT_EXTRA, then the new file. Every tick passes p_now explicitly: nothing reads the wall clock.
// Evidence of: the push texts and rows the watchdog writes for both accounts, the one-push-per-job-per-24-h rule (a change waits for the next due tick), quiet hours, the undelivered handling, the preflight
// refusals (with proof that nothing changed), the grants and cascade, the rollback, the verify_schema tokens, and that each mutant of the
// file is caught. NOT evidence of: pg_cron / pg_net on the real database, PG 17 renderings, that Expo accepted a push, a dead token.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { asRole } from './migration-harness.mjs'
import { buildAlert, buildAlertLater, run, read as readMig, ADMIN, ADMIN2, CUST, MARKED, TOKEN_ADMIN, TOKEN_CUST } from './lib/daily-health-chain.mjs'

const rel = p => fileURLToPath(new URL(p, import.meta.url))
const FILES = readdirSync(rel('../supabase/migrations/'))
const OLDMODE = process.argv.includes('--old-body')
const LATER = process.argv.includes('--later')
const opened = []
// The chain is built once per mode; every later database starts from a dump of that built chain (before any fixture), which is what
// made each of the ~70 mutants rebuild six migrations for nothing.
const snaps = {}
const buildBase = async () => {
  const k = LATER ? 'later' : 'base'
  if (!snaps[k]) {
    const d = await (LATER ? buildAlertLater() : buildAlert())
    snaps[k] = await d.dumpDataDir('none')
    opened.push(d)
    return d
  }
  const d = await PGlite.create({ loadDataDir: snaps[k] })
  opened.push(d)
  return d
}
const closeAll = async () => { for (const d of opened.splice(0)) { try { await d.close() } catch {} } }
const NEWF = FILES.find(f => /^\d+_data_jobs_alert_delivery\.sql$/.test(f))
if (!OLDMODE) assert.ok(NEWF, 'the 20261297 migration file is missing')
const FILEARG = (process.argv.find(a => a.startsWith('--file=')) || '').slice(7)
const NEWTEXT = FILEARG ? readFileSync(FILEARG, 'utf8') : NEWF ? readMig(NEWF) : ''
let CUR = NEWTEXT
const strip = s => s.replace(/^NOTIFY pgrst.*$/m, '')

// ─── results ────────────────────────────────────────────────────────────────
let results = []
let loud = true
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  results.push({ name, ok })
  if (loud) console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`)
}
const section = s => { if (loud) console.log(`── ${s}`) }
const Q = async (db, sql, params) => (await db.query(sql, params)).rows

// ─── the one-sentence fixtures ──────────────────────────────────────────────
const SCHEMA_STUB = `
CREATE TABLE public.data_jobs_alert_recipients (user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE, added_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.data_jobs_alert_state ADD COLUMN undelivered boolean NOT NULL DEFAULT false;
INSERT INTO public.data_jobs_alert_recipients (user_id) SELECT user_id FROM public.live_score_editors;
`
const applyFile = async (db, text) => {
  const r = await run(db, OLDMODE ? SCHEMA_STUB : strip(text))
  if (!r.ok) { try { await db.exec('ROLLBACK') } catch {} ; await db.exec('RESET ROLE') }
  return r
}
const makeDb = async (text = CUR) => {
  const db = await buildBase()
  await db.exec(`INSERT INTO public.eatery_partners (slug, name, is_active) VALUES ('fixture-cafe', 'Fixture Cafe', true), ('fixture-two', 'Fixture Two', true) ON CONFLICT (slug) DO NOTHING`)
  await db.exec(`INSERT INTO auth.users VALUES ('${C8}'); INSERT INTO profiles (id, role) VALUES ('${C8}', 'customer')`)
  const r = await applyFile(db, text)
  return { db, r }
}

const NAME = { [ADMIN]: 'admin', [ADMIN2]: 'admin2', [CUST]: 'everyday' }
const TOKEN_OTHER = 'ExponentPushToken[ddd]'
const TOK = { [TOKEN_ADMIN]: 'aaa', [TOKEN_CUST]: 'ccc', [TOKEN_OTHER]: 'ddd' }
const C2 = '00000000-0000-0000-0000-0000000000c2'
const C3 = '00000000-0000-0000-0000-0000000000c3'
const C8 = '00000000-0000-0000-0000-0000000000c8'

const local = (date, hms, off) => {
  const [y, m, d] = date.split('-').map(Number)
  const [h, mi, s = 0] = hms.split(':').map(Number)
  return new Date(Date.UTC(y, m - 1, d, h - off, mi, s)).toISOString()
}
const WIN = (date, hms) => local(date, hms, 2)
const SUM = (date, hms) => local(date, hms, 3)
const plus = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString()
const H = 3600e3, MIN = 60e3
const D1 = '2026-12-02', D2 = '2026-12-03', D3 = '2026-12-04'

// world per tick: spec = { jobKey: 'failed' | 'stale' | 'off' }, checks = list for daily-health's failed run
const prep = async (db, iso, spec = {}, checks = null) => {
  const w = ms => new Date(Date.parse(iso) - ms).toISOString()
  await db.exec(`DELETE FROM data_job_runs; DELETE FROM cron.job_run_details; UPDATE cron.job SET active = true WHERE jobname NOT LIKE 'live-scores-%'`)
  const jobs = await Q(db, `SELECT key, runner, cron_jobnames FROM data_jobs`)
  let sql = ''
  for (const j of jobs) {
    const st = spec[j.key] ?? 'ok'
    if (j.runner === 'cron_sql') {
      const names = `ARRAY[${j.cron_jobnames.map(n => `'${n}'`).join(',')}]`
      if (st === 'off') sql += `UPDATE cron.job SET active = false WHERE jobname = ANY (${names});`
      else if (st === 'ok' || st === 'failed') {
        sql += `INSERT INTO cron.job_run_details (jobid, status, start_time, end_time, return_message) SELECT jobid, '${st === 'ok' ? 'succeeded' : 'failed'}', '${w(120e3)}', '${w(60e3)}', '1 row' FROM cron.job WHERE jobname = ANY (${names});`
      }
    } else if (st === 'off') {
      if (j.runner === 'cron_http') sql += `UPDATE cron.job SET active = false WHERE jobname = ANY (ARRAY[${j.cron_jobnames.map(n => `'${n}'`).join(',')}]);`
    } else if (st === 'stale') {
      sql += `INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, source) VALUES ('${j.key}', '${w(40 * H + 120e3)}', '${w(40 * H + 60e3)}', 'ok', 'github');`
    } else if (st === 'failed') {
      const ck = j.key === 'daily-health' && checks ? `'${JSON.stringify(checks)}'::jsonb` : 'NULL'
      sql += `INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, error_class, source, checks) VALUES ('${j.key}', '${w(120e3)}', '${w(60e3)}', 'failed', 'x', 'github', ${ck});`
    } else {
      sql += `INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, source) VALUES ('${j.key}', '${w(120e3)}', '${w(60e3)}', 'ok', 'github');`
    }
  }
  await db.exec(sql)
}
const tick = async (db, iso, spec = {}, checks = null) => {
  await prep(db, iso, spec, checks)
  return (await Q(db, `SELECT public.data_jobs_watchdog($1::timestamptz) AS n`, [iso]))[0].n
}
const menu = (iso, item = 'fixture-cafe') => [{ check: 'eatery_menu', code: 'eatery_menu_old', kind: 'ada', item, at: new Date(Date.parse(iso) - 32 * 864e5).toISOString().slice(0, 10) }]

const reset = async db => {
  await db.exec(`
    DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls; DELETE FROM data_job_runs; DELETE FROM data_jobs_alert_state; DELETE FROM cron.job_run_details;
    UPDATE cron.job SET active = true WHERE jobname NOT LIKE 'live-scores-%';
    UPDATE data_jobs SET paused = false, paused_note = NULL, paused_by = NULL, paused_at = NULL;
    DELETE FROM public.data_jobs_alert_recipients;
    DELETE FROM public.live_score_editors;
    DELETE FROM profiles WHERE id NOT IN ('${ADMIN}', '${ADMIN2}', '${CUST}');
    DELETE FROM auth.users WHERE id NOT IN ('${ADMIN}', '${ADMIN2}', '${CUST}');
    INSERT INTO profiles (id, role) VALUES ('${ADMIN}', 'admin'), ('${ADMIN2}', 'admin'), ('${CUST}', 'customer') ON CONFLICT (id) DO NOTHING;
    UPDATE profiles SET role = 'admin', push_token = '${TOKEN_ADMIN}' WHERE id = '${ADMIN}';
    UPDATE profiles SET role = 'admin', push_token = NULL WHERE id = '${ADMIN2}';
    UPDATE profiles SET role = 'customer', push_token = '${TOKEN_CUST}' WHERE id = '${CUST}';
    INSERT INTO public.live_score_editors (user_id) VALUES ('${MARKED}');
    INSERT INTO public.data_jobs_alert_recipients (user_id) VALUES ('${MARKED}');`)
}
const setTok = (db, id, tok) => db.query(`UPDATE profiles SET push_token = $2 WHERE id = $1`, [id, tok])
const setRole = (db, id, role) => db.query(`UPDATE profiles SET role = $2 WHERE id = $1`, [id, role])
const addCustomer = async (db, id, tok, recipient = true) => {
  await db.exec(`INSERT INTO auth.users VALUES ('${id}'); INSERT INTO profiles (id, role, push_token) VALUES ('${id}', 'customer', ${tok ? `'${tok}'` : 'NULL'});`)
  if (recipient) await db.exec(`INSERT INTO public.data_jobs_alert_recipients (user_id) VALUES ('${id}')`)
}
const pause = (db, key, note, at = '2026-12-01 10:00:00+00') =>
  db.query(`UPDATE data_jobs SET paused = true, paused_note = $2, paused_by = '${ADMIN}', paused_at = $3 WHERE key = $1`, [key, note, at])
const resume = (db, key) => db.query(`UPDATE data_jobs SET paused = false, paused_note = NULL, paused_by = NULL, paused_at = NULL WHERE key = $1`, [key])

const seen = async db => ({
  notes: (await Q(db, `SELECT user_id u, title, body, type FROM notifications ORDER BY user_id, id`)).map(r => `${NAME[r.u] ?? 'other'}|${r.title}|${r.type}|${r.body}`),
  pushes: (await Q(db, `SELECT body->>'to' to_, body->>'title' title, body->>'body' body, body->'data' data, (body ? 'data') has_data, body->>'sound' sound FROM net.calls ORDER BY id`))
    .map(r => `${TOK[r.to_] ?? r.to_}|${r.title}|${r.sound}|${r.has_data ? `data=${r.data.screen}/${r.data.tab}` : 'no data key'}|${r.body}`),
  log: (await Q(db, `SELECT user_id u, kind, (request_id IS NOT NULL) has_req FROM push_log ORDER BY user_id, id`)).map(r => `${NAME[r.u] ?? 'other'}|${r.kind}|${r.has_req ? 'req' : 'null'}`),
})
const counts = async db => (await Q(db, `SELECT (SELECT count(*) FROM notifications)::int n, (SELECT count(*) FROM push_log)::int l, (SELECT count(*) FROM net.calls)::int c`))[0]
const stateAll = db => Q(db, `SELECT job_key, last_attention, last_paused, alerted_at, reminded_at, last_checks, undelivered FROM data_jobs_alert_state ORDER BY job_key`)
const stateOf = async (db, k) => (await stateAll(db)).find(r => r.job_key === k)
const flags = r => (r ? { att: r.last_attention, u: r.undelivered, al: r.alerted_at ? r.alerted_at.toISOString() : null } : null)
const clear = db => db.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls`)

const adminPush = body => `aaa|Data jobs|default|data=admin/datajobs|${body}`
const everydayPush = body => `ccc|Data jobs|default|no data key|${body}`
const adminNote = (u, body) => `${u}|Data jobs|admin_alert|${body}`

// ─── the behaviour battery ──────────────────────────────────────────────────
const battery = async db => {
  section('texts, both accounts (winter, 12:14 local)')
  const at1 = WIN(D1, '12:14')
  await reset(db)
  let n = await tick(db, at1, { 'daily-health': 'failed' })
  let s = await seen(db)
  t('first failure: n counts two admin rows and one everyday push', n, 3)
  t('first failure: admin notifications rows (both admins)', s.notes, [adminNote('admin', 'daily-health: failed'), adminNote('admin2', 'daily-health: failed')])
  t('first failure: the admin push is today\'s (data screen admin, tab datajobs); the everyday push has NO data key', s.pushes, [adminPush('daily-health: failed'), everydayPush('daily-health: failed')])
  t('first failure: push_log rows (admin, admin2 has no token, everyday)', s.log, ['admin|data_jobs_alert|req', 'admin2|data_jobs_alert|null', 'everyday|data_jobs_alert|req'])
  t('first failure: no notifications row for the everyday account', s.notes.some(x => x.startsWith('everyday')), false)
  t('first failure: state says announced', flags(await stateOf(db, 'daily-health')), { att: true, u: false, al: at1 })

  await reset(db)
  await tick(db, at1, { 'daily-health': 'failed' }, menu(at1))
  s = await seen(db)
  t('named partner: admin text and data carry the check detail, the everyday text never does', s.pushes, [adminPush('daily-health: failed · ADA: Eatery: Fixture Cafe menu 32 days old'), everydayPush('daily-health: failed')])
  t('named partner: admin notifications row carries the detail', s.notes[0], adminNote('admin', 'daily-health: failed · ADA: Eatery: Fixture Cafe menu 32 days old'))
  t('named partner: nothing of the detail reaches the everyday account', /Fixture|menu|·|ADA/.test(s.pushes[1]), false)
  const at2 = plus(at1, 30 * MIN)
  await clear(db)
  t('changed, half an hour after the announcement: nothing is sent (one push per job per 24 h)', await tick(db, at2, { 'daily-health': 'failed' }, menu(at2, 'fixture-two')), 0)
  s = await seen(db)
  t('changed inside 24 h: no push, no row', [s.pushes, s.notes, s.log], [[], [], []])
  const at3 = plus(at1, 24 * H + 30 * MIN)
  await tick(db, at3, { 'daily-health': 'failed' }, menu(at3, 'fixture-two'))
  s = await seen(db)
  t('changed, told at the first tick past 24 h: admin line with the new detail, everyday "changed" only', s.pushes, [adminPush('daily-health: changed · ADA: Eatery: Fixture Two menu 32 days old'), everydayPush('daily-health: changed')])

  await reset(db)
  await tick(db, at1, { 'daily-health': 'failed' })
  const day2 = plus(at1, 25 * H)
  await clear(db)
  await tick(db, day2, { 'daily-health': 'failed' })
  s = await seen(db)
  t('still failed after 24 h: both texts', s.pushes, [adminPush('daily-health: still failed'), everydayPush('daily-health: still failed')])
  await clear(db)
  await tick(db, plus(day2, 30 * MIN), { 'daily-health': 'ok' })
  s = await seen(db)
  t('recovered: both texts', s.pushes, [adminPush('daily-health: recovered'), everydayPush('daily-health: recovered')])
  t('recovered: state cleared', flags(await stateOf(db, 'daily-health')), { att: false, u: false, al: null })

  await reset(db)
  await tick(db, at1, { 'gisekibris-feed': 'stale' })
  s = await seen(db)
  t('stale: both texts', s.pushes, [adminPush('gisekibris-feed: stale'), everydayPush('gisekibris-feed: stale')])
  await reset(db)
  await tick(db, at1, { 'expire-vehicles': 'off' })
  s = await seen(db)
  t('off: both texts', s.pushes, [adminPush('expire-vehicles: off'), everydayPush('expire-vehicles: off')])

  await reset(db)
  await pause(db, 'novest-images', 'Harness note')
  await tick(db, at1)
  s = await seen(db)
  t('paused: admin text has the note, the everyday text has none', s.pushes, [adminPush('novest-images: paused (Harness note)'), everydayPush('novest-images: paused')])
  await resume(db, 'novest-images')
  await clear(db)
  await tick(db, plus(at1, 30 * MIN))
  s = await seen(db)
  t('resumed: both texts', s.pushes, [adminPush('novest-images: resumed'), everydayPush('novest-images: resumed')])

  await reset(db)
  await pause(db, 'novest-images', 'Harness note', '2026-12-01 10:00:00+00')
  await tick(db, WIN('2026-12-06', '12:14'))
  await clear(db)
  const mon = WIN('2026-12-07', '09:14')
  await tick(db, mon)
  s = await seen(db)
  t('Monday 09:14 local: the still-paused reminder, admin with date and note, everyday without', s.pushes, [adminPush('novest-images: still paused (01.12, Harness note)'), everydayPush('novest-images: still paused')])
  await clear(db)
  t('Monday 09:44: silent again', await tick(db, plus(mon, 30 * MIN)), 0)

  await reset(db)
  await pause(db, 'novest-images', 'Harness note')
  await tick(db, at1, { 'gisekibris-feed': 'stale', 'daily-health': 'failed', 'expire-vehicles': 'off' }, menu(at1))
  s = await seen(db)
  t('several jobs: admin text in job order with details', s.pushes[0], adminPush('gisekibris-feed: stale\nnovest-images: paused (Harness note)\ndaily-health: failed · ADA: Eatery: Fixture Cafe menu 32 days old\nexpire-vehicles: off'))
  t('several jobs: everyday text is the same lines without any detail', s.pushes[1], everydayPush('gisekibris-feed: stale\nnovest-images: paused\ndaily-health: failed\nexpire-vehicles: off'))

  await reset(db)
  const cronN = (await Q(db, `SELECT count(*)::int n FROM data_jobs WHERE runner = 'cron_sql'`))[0].n
  const spec = Object.fromEntries((await Q(db, `SELECT key FROM data_jobs WHERE runner = 'cron_sql'`)).map(r => [r.key, 'failed']))
  await tick(db, at1, spec)
  s = await seen(db)
  const adminBody = (s.pushes[0] ?? '').split('|').slice(4).join('|')
  const everyBody = (s.pushes[1] ?? '').split('|').slice(4).join('|')
  const kept = adminBody.split('\n').filter(l => /: failed$/.test(l)).length
  const more = Number((adminBody.split('\n').pop().match(/^…\+(\d+)$/) || [])[1])
  t('overflow: the admin text stays within 300 characters and ends with "…+N" counting what was left out', [[...adminBody].length <= 300, kept + more], [true, cronN])
  t('overflow: the everyday text is cut by its own count and is the same here (no details)', everyBody, adminBody)

  section('quiet hours: 22:30 up to but not including 08:00 local')
  for (const [zone, f, date, tag] of [['winter UTC+2', WIN, D1, 'w'], ['summer UTC+3', SUM, '2026-07-01', 's']]) {
    for (const [hm, quiet] of [['22:29:59', false], ['22:30:00', true], ['07:59:59', true], ['08:00:00', false], ['12:14:00', false], ['00:00:00', true], ['03:00:00', true]]) {
      await reset(db)
      const iso = f(date, hm)
      const r = await tick(db, iso, { 'daily-health': 'failed' })
      const c = await counts(db)
      t(`${zone} ${hm} local: ${quiet ? 'quiet, returns 0, writes nothing and reads/writes no state' : 'sends'}`, quiet ? [r, c.n, c.l, c.c, (await stateAll(db)).length] : [r > 0, c.c > 0], quiet ? [0, 0, 0, 0, 0] : [true, true])
    }
  }
  {
    await reset(db)
    const r2 = await tick(db, `${D1}T21:00:00Z`, { 'daily-health': 'failed' })
    t('quiet: 21:00 UTC in winter is 23:00 local, quiet (UTC reading would send)', r2, 0)
    await reset(db)
    const r3 = await tick(db, `${D1}T06:00:00Z`, { 'daily-health': 'failed' })
    t('quiet: 06:00 UTC in winter is 08:00 local, sends (UTC reading would stay quiet)', r3 > 0, true)
  }

  section('a real night: 22:14, 22:44, 07:44, 08:14')
  await reset(db)
  await tick(db, WIN(D1, '22:14'), { 'daily-health': 'failed' })
  s = await seen(db)
  t('22:14 sends the failure', s.pushes.length, 2)
  const before = JSON.stringify(await stateAll(db))
  await clear(db)
  for (const hm of ['22:44']) t(`${hm} (job recovered) is quiet`, await tick(db, WIN(D1, hm)), 0)
  t('state rows byte-identical after the 22:44 quiet tick', JSON.stringify(await stateAll(db)), before)
  t('07:44 (next day) is quiet', await tick(db, WIN(D2, '07:44')), 0)
  t('state rows byte-identical after the 07:44 quiet tick', JSON.stringify(await stateAll(db)), before)
  t('quiet ticks wrote no rows at all', await counts(db), { n: 0, l: 0, c: 0 })
  await tick(db, WIN(D2, '08:14'))
  s = await seen(db)
  t('08:14: the overnight recovery of an announced failure is sent', s.pushes, [adminPush('daily-health: recovered'), everydayPush('daily-health: recovered')])

  await reset(db)
  await tick(db, WIN(D1, '22:14'))
  await clear(db)
  const quietState = JSON.stringify(await stateAll(db))
  for (const [d, hm, sp] of [[D1, '22:44', {}], [D1, '23:14', { 'daily-health': 'failed' }], [D2, '05:14', {}], [D2, '07:44', {}]]) await tick(db, WIN(d, hm), sp)
  await tick(db, WIN(D2, '08:14'))
  s = await seen(db)
  t('fail and recover inside one night: no push, no row, no state, even at 08:14', [s.pushes, s.notes, s.log, JSON.stringify(await stateAll(db)) === quietState], [[], [], [], true])

  await reset(db)
  const first = WIN(D1, '22:14')
  await tick(db, first, { 'daily-health': 'failed' })
  await clear(db)
  t('24 h repeat: at exactly 24 h it is not yet due', await tick(db, plus(first, 24 * H), { 'daily-health': 'failed' }), 0)
  await tick(db, plus(first, 24 * H + 30 * MIN), { 'daily-health': 'failed' })
  s = await seen(db)
  t('24 h repeat: the 22:44 tick of day 2 is quiet, so nothing here either', s.pushes, [])
  await reset(db)
  await tick(db, WIN(D1, '12:14'), { 'daily-health': 'failed' })
  await clear(db)
  t('24 h repeat: 12:14 next day is not yet due', await tick(db, WIN(D2, '12:14'), { 'daily-health': 'failed' }), 0)
  await tick(db, WIN(D2, '12:44'), { 'daily-health': 'failed' })
  s = await seen(db)
  t('24 h repeat: 12:44 next day sends', s.pushes, [adminPush('daily-health: still failed'), everydayPush('daily-health: still failed')])
  t('24 h repeat: alerted_at moved to that tick', flags(await stateOf(db, 'daily-health'))?.al, WIN(D2, '12:44'))

  await reset(db)
  await tick(db, WIN(D1, '22:14'), { 'daily-health': 'failed' })
  await clear(db)
  t('24 h repeat falling due in quiet hours: 22:44 next day stays quiet', await tick(db, WIN(D2, '22:44'), { 'daily-health': 'failed' }), 0)
  await tick(db, WIN(D3, '08:14'), { 'daily-health': 'failed' })
  s = await seen(db)
  t('24 h repeat falling due in quiet hours: sent at 08:14 the morning after', s.pushes, [adminPush('daily-health: still failed'), everydayPush('daily-health: still failed')])

  section('one push per job per 24 h while it stays red: a change waits for the next due tick')
  {
    const DH = { 'daily-health': 'failed' }
    const CAFE = 'ADA: Eatery: Fixture Cafe menu 32 days old', TWO = 'ADA: Eatery: Fixture Two menu 32 days old'
    const detail = item => (item === 'fixture-two' ? TWO : CAFE)
    const lines = (word, item) => [adminPush(`daily-health: ${word}${item ? ' · ' + detail(item) : ''}`), everydayPush(`daily-health: ${word}`)]
    const go = (iso, item) => tick(db, iso, DH, item ? menu(iso, item) : null)
    const rows = async () => JSON.stringify(await stateAll(db))
    const t0 = WIN(D1, '12:14')

    await reset(db)
    await go(t0, 'fixture-cafe')
    await clear(db)
    const st0 = await rows()
    const quietTicks = [plus(t0, H), plus(t0, 6 * H), WIN(D2, '08:14'), WIN(D2, '12:14')]
    const res = []
    for (const iso of quietTicks) res.push([await go(iso, 'fixture-two'), (await seen(db)).pushes.length, (await counts(db)).n])
    t('change at +1 h: silent at +1 h, +6 h, 08:14 and at exactly 24 h (both accounts, no row either)', res, quietTicks.map(() => [0, 0, 0]))
    t('change at +1 h: the state row is byte-identical (alerted_at and last_checks untouched)', await rows(), st0)
    const due1 = WIN(D2, '12:44')
    await go(due1, 'fixture-two')
    t('first tick past 24 h: ONE "changed", both accounts', (await seen(db)).pushes, lines('changed', 'fixture-two'))
    t('after it: alerted_at is that tick and last_checks is the new reason', [flags(await stateOf(db, 'daily-health')).al, (await stateOf(db, 'daily-health')).last_checks], [due1, 'eatery_menu_old:ada:fixture-two'])
    await clear(db)
    const st1 = await rows()
    const res2 = []
    for (const [iso, item] of [[plus(due1, H), 'fixture-cafe'], [plus(due1, 7 * H), 'fixture-two'], [WIN(D3, '08:14'), 'fixture-cafe'], [WIN(D3, '12:44'), 'fixture-two']]) res2.push([await go(iso, item), (await seen(db)).pushes.length])
    t('nothing again for another 24 h, however the reason moves (up to exactly 24 h)', [res2, await rows()], [[[0, 0], [0, 0], [0, 0], [0, 0]], st1])
    await go(WIN(D3, '13:14'), 'fixture-cafe')
    t('and one "changed" at the first tick past it', (await seen(db)).pushes, lines('changed', 'fixture-cafe'))

    await reset(db)
    await go(t0, 'fixture-cafe')
    await clear(db)
    const st2 = await rows()
    const r3 = [await go(plus(t0, H), 'fixture-two'), await go(plus(t0, 2 * H), 'fixture-cafe')]
    t('change and change back before 24 h: both ticks silent, state untouched', [r3, (await seen(db)).pushes, await rows()], [[0, 0], [], st2])
    await go(WIN(D2, '12:44'), 'fixture-cafe')
    t('the reason is the one the phones were told: "still failed", never "changed"', (await seen(db)).pushes, lines('still failed', 'fixture-cafe'))

    await reset(db)
    const grid = ['08:14', '11:14', '14:14', '17:14', '20:14']
    const days = ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']
    let told = null, i = 0
    const got = [], want = [], pushedAt = []
    for (const d of days) for (const hm of grid) {
      const iso = WIN(d, hm)
      const item = i++ % 2 ? 'fixture-two' : 'fixture-cafe'
      await clear(db)
      await go(iso, item)
      const p = (await seen(db)).pushes
      got.push(`${hm} ${d}: ${p.length ? p.join(' / ').replace(/\n/g, '\\n') : '-'}`)
      if (p.length) pushedAt.push(Date.parse(iso))
      let exp = []
      if (!told || Date.parse(iso) - told.at > 24 * H) {
        exp = lines(!told ? 'failed' : told.item === item ? 'still failed' : 'changed', item)
        told = { at: Date.parse(iso), item }
      }
      want.push(`${hm} ${d}: ${exp.length ? exp.join(' / ').replace(/\n/g, '\\n') : '-'}`)
    }
    t('a different reason every 3 h for five days: exactly the lines the rule gives, one per due tick (changed or still, never both)', got, want)
    t('the gap between two pushes is always over 24 h, and there were five of them (08:14 on day 1, then 11:14, 14:14, 17:14, 20:14)', [pushedAt.length, pushedAt.slice(1).every((x, k) => x - pushedAt[k] > 24 * H)], [5, true])

    await reset(db)
    const q0 = WIN(D1, '22:14')
    await go(q0, 'fixture-cafe')
    await clear(db)
    await go(WIN(D2, '12:14'), 'fixture-two')
    t('the hold survives quiet hours: told at 22:14, the due time falls in the night; exactly 24 h later (22:14) is silent', [await go(WIN(D2, '22:14'), 'fixture-two'), (await seen(db)).pushes], [0, []])
    const stQ = await rows()
    t('22:44 and 07:44 are quiet (return 0, state byte-identical)', [await go(WIN(D2, '22:44'), 'fixture-two'), await go(WIN(D3, '07:44'), 'fixture-two'), await rows()], [0, 0, stQ])
    await go(WIN(D3, '08:14'), 'fixture-two')
    t('08:14: told once, "changed", both accounts', (await seen(db)).pushes, lines('changed', 'fixture-two'))
    t('the 08:14 line moved alerted_at and last_checks', [flags(await stateOf(db, 'daily-health')).al, (await stateOf(db, 'daily-health')).last_checks], [WIN(D3, '08:14'), 'eatery_menu_old:ada:fixture-two'])

    await reset(db)
    await go(t0, 'fixture-cafe')
    await clear(db)
    const stA = await rows()
    await setTok(db, ADMIN, null); await setTok(db, CUST, null)
    const away = [await go(plus(t0, H), 'fixture-two'), await go(plus(t0, 3 * H), 'fixture-two')]
    await setTok(db, ADMIN, TOKEN_ADMIN); await setTok(db, CUST, TOKEN_CUST)
    const back1 = await go(plus(t0, 8 * H), 'fixture-two')
    t('phone away, back before 24 h: every tick silent and the state still what the phones were told', [away, back1, (await seen(db)).pushes, await rows()], [[0, 0], 0, [], stA])
    await go(WIN(D2, '12:44'), 'fixture-two')
    t('and the first tick past 24 h tells the change once', (await seen(db)).pushes, lines('changed', 'fixture-two'))

    await reset(db)
    await go(t0, 'fixture-cafe')
    await clear(db)
    await setTok(db, ADMIN, null); await setTok(db, CUST, null)
    const away2 = [await go(plus(t0, 3 * H), 'fixture-two'), await go(plus(t0, 26 * H), 'fixture-two')]
    t('phone away across the due time: nothing is written', [away2, (await seen(db)).pushes, await rows()], [[0, 0], [], stA])
    await setTok(db, ADMIN, TOKEN_ADMIN); await setTok(db, CUST, TOKEN_CUST)
    await go(plus(t0, 27 * H), 'fixture-two')
    t('back after 24 h: one line, "changed" against what the phones were last told', (await seen(db)).pushes, lines('changed', 'fixture-two'))
    await clear(db)
    t('and silent again at the next tick', await go(plus(t0, 27 * H + 30 * MIN), 'fixture-two'), 0)

    await reset(db)
    await go(t0, null)
    t('control: told with no named reasons, last_checks is NULL', (await stateOf(db, 'daily-health')).last_checks, null)
    await clear(db)
    const stN = await rows()
    t('reasons appear 1 h later: silent, and last_checks stays NULL (the hold also holds a NULL)', [await go(plus(t0, H), 'fixture-two'), (await seen(db)).pushes, await rows()], [0, [], stN])
    await go(WIN(D2, '12:44'), 'fixture-two')
    t('after 24 h with last_checks NULL: "still failed" (there is nothing to compare), never "changed"', (await seen(db)).pushes, lines('still failed', 'fixture-two'))
    t('and last_checks is the reason now', (await stateOf(db, 'daily-health')).last_checks, 'eatery_menu_old:ada:fixture-two')

    await reset(db)
    await go(t0, 'fixture-cafe')
    await go(plus(t0, H), 'fixture-two')
    await clear(db)
    await tick(db, plus(t0, 2 * H), {})
    t('control: a recovery inside 24 h (after a held change) goes out at once', (await seen(db)).pushes, [adminPush('daily-health: recovered'), everydayPush('daily-health: recovered')])
    await clear(db)
    await go(plus(t0, 2 * H + 30 * MIN), 'fixture-two')
    t('control: a failure after that recovery is a new alert and goes out at once, inside 24 h', (await seen(db)).pushes, lines('failed', 'fixture-two'))

    await reset(db)
    await tick(db, t0, { 'gisekibris-feed': 'failed' })
    await pause(db, 'gisekibris-feed', 'Harness note')
    await tick(db, plus(t0, 2 * H), { 'gisekibris-feed': 'failed' })
    await resume(db, 'gisekibris-feed')
    await clear(db)
    await tick(db, plus(t0, 3 * H), { 'gisekibris-feed': 'failed' })
    t('control: a failure after a pause and resume is a new alert and goes out at once, inside 24 h', (await seen(db)).pushes, [adminPush('gisekibris-feed: failed\ngisekibris-feed: resumed'), everydayPush('gisekibris-feed: failed\ngisekibris-feed: resumed')])
  }

  section('no address (nobody has a push token)')
  const noTokens = async () => { await reset(db); await setTok(db, ADMIN, null); await setTok(db, CUST, null) }
  await noTokens()
  n = await tick(db, WIN(D1, '12:14'), { 'daily-health': 'failed' })
  s = await seen(db)
  t('first failure with no address: today\'s one notifications row per admin and one push_log row each with a NULL request id, no push', [n, s.notes, s.pushes, s.log],
    [2, [adminNote('admin', 'daily-health: failed'), adminNote('admin2', 'daily-health: failed')], [], ['admin|data_jobs_alert|null', 'admin2|data_jobs_alert|null']])
  t('first failure with no address: remembered as failing and NOT delivered', flags(await stateOf(db, 'daily-health')), { att: true, u: true, al: null })
  const c0 = await counts(db)
  for (let i = 1; i <= 4; i++) await tick(db, plus(WIN(D1, '12:14'), i * 30 * MIN), { 'daily-health': 'failed' })
  t('several more ticks with no address: no growth in notifications, push_log or net.calls', await counts(db), c0)
  t('still undelivered afterwards', flags(await stateOf(db, 'daily-health')), { att: true, u: true, al: null })

  await noTokens()
  await tick(db, WIN(D1, '12:14'), { 'daily-health': 'failed', 'gisekibris-feed': 'failed' })
  await tick(db, WIN(D1, '12:44'), { 'daily-health': 'failed', 'gisekibris-feed': 'stale' })
  await clear(db)
  await setTok(db, ADMIN, TOKEN_ADMIN)
  const arrive = WIN(D1, '13:14')
  n = await tick(db, arrive, { 'daily-health': 'failed', 'gisekibris-feed': 'stale' })
  s = await seen(db)
  t('address arrives on the admin: ONE combined message, each job in its CURRENT state (failed then stale shows stale)', s.pushes, [adminPush('gisekibris-feed: stale\ndaily-health: failed')])
  t('address arrives on the admin: the admins also get their notifications row', s.notes, [adminNote('admin', 'gisekibris-feed: stale\ndaily-health: failed'), adminNote('admin2', 'gisekibris-feed: stale\ndaily-health: failed')])
  t('address arrives: both jobs now delivered at that tick', [flags(await stateOf(db, 'daily-health')), flags(await stateOf(db, 'gisekibris-feed'))], [{ att: true, u: false, al: arrive }, { att: true, u: false, al: arrive }])
  await clear(db)
  t('next repeat only after 24 h from that delivery: exactly 24 h is silent', await tick(db, plus(arrive, 24 * H), { 'daily-health': 'failed', 'gisekibris-feed': 'stale' }), 0)
  await tick(db, plus(arrive, 24 * H + 30 * MIN), { 'daily-health': 'failed', 'gisekibris-feed': 'stale' })
  s = await seen(db)
  t('next repeat after 24 h: one combined "still" message', s.pushes, [adminPush('gisekibris-feed: still stale\ndaily-health: still failed')])

  await noTokens()
  await tick(db, WIN(D1, '12:14'), { 'daily-health': 'failed' })
  await clear(db)
  await setTok(db, CUST, TOKEN_CUST)
  await tick(db, WIN(D1, '12:44'), { 'daily-health': 'failed' })
  s = await seen(db)
  t('address arrives on the everyday account: it gets the everyday text, no data key', s.pushes, [everydayPush('daily-health: failed')])
  t('address arrives on the everyday account: still no notifications row for it', s.notes.some(x => x.startsWith('everyday')), false)

  await noTokens()
  await tick(db, WIN(D1, '12:14'), { 'daily-health': 'failed' })
  await tick(db, WIN(D1, '12:44'), {})
  t('a failure that ended before any address existed is dropped (state cleared)', flags(await stateOf(db, 'daily-health')), { att: false, u: false, al: null })
  await clear(db)
  await setTok(db, ADMIN, TOKEN_ADMIN)
  t('and nobody is told about it later', [await tick(db, WIN(D1, '13:14'), {}), (await seen(db)).pushes], [0, []])

  await reset(db)
  await tick(db, WIN(D1, '12:14'), { 'daily-health': 'failed' }, menu(WIN(D1, '12:14')))
  await setTok(db, ADMIN, null); await setTok(db, CUST, null)
  const quietBase = await counts(db)
  const stBase = flags(await stateOf(db, 'daily-health'))
  await tick(db, WIN(D1, '12:44'), {})
  t('announced failure recovers while there is no address: no line, state waits (still "failing")', [await counts(db), flags(await stateOf(db, 'daily-health'))], [quietBase, stBase])
  await tick(db, WIN(D1, '13:14'), { 'daily-health': 'failed' }, menu(WIN(D1, '13:14'), 'fixture-two'))
  t('announced failure changes while there is no address: no line, the remembered detail stays', [await counts(db), (await stateOf(db, 'daily-health')).last_checks], [quietBase, 'eatery_menu_old:ada:fixture-cafe'])
  await tick(db, plus(WIN(D1, '12:14'), 30 * H), { 'daily-health': 'failed' }, menu(plus(WIN(D1, '12:14'), 30 * H), 'fixture-two'))
  t('announced failure due for its 24 h repeat while there is no address: no line', await counts(db), quietBase)
  await setTok(db, ADMIN, TOKEN_ADMIN)
  await clear(db)
  const back = plus(WIN(D1, '12:14'), 31 * H)
  await tick(db, back, { 'daily-health': 'failed' }, menu(back, 'fixture-two'))
  s = await seen(db)
  t('an address exists again: told ONCE, compared with what the phones were last told (changed)', s.pushes, [adminPush('daily-health: changed · ADA: Eatery: Fixture Two menu 32 days old')])
  await clear(db)
  t('and then silent', await tick(db, plus(back, 30 * MIN), { 'daily-health': 'failed' }, menu(plus(back, 30 * MIN), 'fixture-two')), 0)

  await reset(db)
  await tick(db, WIN(D1, '12:14'), { 'daily-health': 'failed' })
  await setTok(db, ADMIN, null); await setTok(db, CUST, null)
  await tick(db, WIN(D1, '12:44'), {})
  await setTok(db, ADMIN, TOKEN_ADMIN)
  await clear(db)
  await tick(db, WIN(D1, '13:14'), {})
  t('announced failure recovered while there was no address: "recovered" is told once an address exists', (await seen(db)).pushes, [adminPush('daily-health: recovered')])

  await reset(db)
  await tick(db, WIN(D1, '12:14'), { 'gisekibris-feed': 'failed' })
  await setTok(db, ADMIN, null); await setTok(db, CUST, null)
  await pause(db, 'gisekibris-feed', 'Harness note')
  await tick(db, WIN(D1, '12:44'), {})
  t('announced failure paused while there is no address: last_attention waits, last_paused moves on', [flags(await stateOf(db, 'gisekibris-feed')).att, (await stateOf(db, 'gisekibris-feed')).last_paused], [true, true])
  s = await seen(db)
  t('the pause line itself keeps today\'s rule (admins get their row)', s.notes.filter(x => x.includes('paused')).length, 2)
  await setTok(db, ADMIN, TOKEN_ADMIN)
  await clear(db)
  await tick(db, WIN(D1, '13:14'), {})
  t('an address exists again: a paused job gets no "recovered" line, and the state catches up', [(await seen(db)).pushes, flags(await stateOf(db, 'gisekibris-feed'))], [[], { att: false, u: false, al: null }])

  section('who is addressed')
  await reset(db)
  await setTok(db, CUST, TOKEN_ADMIN)
  n = await tick(db, at1, { 'daily-health': 'failed' })
  s = await seen(db)
  t('both accounts on one token: ONE push, the admin one', [s.pushes, s.log], [[adminPush('daily-health: failed')], ['admin|data_jobs_alert|req', 'admin2|data_jobs_alert|null']])
  await reset(db)
  await setTok(db, CUST, null)
  await tick(db, at1, { 'daily-health': 'failed' })
  t('only the admin has a token: one push', (await seen(db)).pushes, [adminPush('daily-health: failed')])
  await reset(db)
  await setTok(db, ADMIN, null)
  n = await tick(db, at1, { 'daily-health': 'failed' })
  s = await seen(db)
  t('only the everyday account has a token: one everyday push, admins still get their rows', [s.pushes, s.notes.length, n], [[everydayPush('daily-health: failed')], 2, 3])
  t('only the everyday account has a token: it counts as an address (announced, not undelivered)', flags(await stateOf(db, 'daily-health')), { att: true, u: false, al: at1 })
  await reset(db)
  await db.exec(`DELETE FROM profiles WHERE role = 'admin'`)
  n = await tick(db, at1, { 'daily-health': 'failed' })
  s = await seen(db)
  t('no admin at all: the everyday account still gets the push, nobody gets a notifications row', [n, s.pushes, s.notes], [1, [everydayPush('daily-health: failed')], []])
  await reset(db)
  await db.exec(`DELETE FROM profiles WHERE role = 'admin'`)
  await setTok(db, CUST, null)
  t('no admin and no reachable recipient: returns 0 and touches nothing, state included', [await tick(db, at1, { 'daily-health': 'failed' }), await counts(db), (await stateAll(db)).length], [0, { n: 0, l: 0, c: 0 }, 0])
  await reset(db)
  await setTok(db, ADMIN, '   ')
  await setTok(db, CUST, '')
  await tick(db, at1, { 'daily-health': 'failed' })
  s = await seen(db)
  t('blank tokens count as no token (no push, undelivered, push_log row with NULL request id)', [s.pushes, s.log, flags(await stateOf(db, 'daily-health'))?.u], [[], ['admin|data_jobs_alert|null', 'admin2|data_jobs_alert|null'], true])
  await reset(db)
  await addCustomer(db, C2, TOKEN_CUST)
  await addCustomer(db, C3, TOKEN_OTHER)
  await tick(db, at1, { 'daily-health': 'failed' })
  s = await seen(db)
  t('never two recipient pushes to one token: ccc once, ddd once', s.pushes, [adminPush('daily-health: failed'), everydayPush('daily-health: failed'), `ddd|Data jobs|default|no data key|daily-health: failed`])
  await reset(db)
  await addCustomer(db, C2, TOKEN_ADMIN)
  await tick(db, at1, { 'daily-health': 'failed' })
  t('a second recipient on the admin\'s token adds nothing', (await seen(db)).pushes.length, 2)

  section('the role is read at send time')
  for (const role of ['provider', 'home_service_provider']) {
    await reset(db)
    await setRole(db, CUST, role)
    await tick(db, at1, { 'daily-health': 'failed' })
    s = await seen(db)
    t(`the marked account turned ${role}: it gets nothing (the admin push is the only one)`, [s.pushes, s.log.some(x => x.startsWith('everyday'))], [[adminPush('daily-health: failed')], false])
    await reset(db)
    await setRole(db, CUST, role)
    await setTok(db, ADMIN, null)
    await tick(db, at1, { 'daily-health': 'failed' })
    t(`the marked account turned ${role} and the admin has no token: no address at all`, [(await seen(db)).pushes, flags(await stateOf(db, 'daily-health'))?.u], [[], true])
  }
  await reset(db)
  await setRole(db, CUST, 'admin')
  await tick(db, at1, { 'daily-health': 'failed' })
  s = await seen(db)
  t('the marked account turned admin: it is an admin now, one admin push to it with the admin data, no everyday push', [s.pushes, s.notes.filter(x => x.startsWith('everyday')).length], [[adminPush('daily-health: failed'), `ccc|Data jobs|default|data=admin/datajobs|daily-health: failed`], 1])
  await reset(db)
  await addCustomer(db, '00000000-0000-0000-0000-0000000000c9', TOKEN_OTHER, false)
  await db.exec(`INSERT INTO public.live_score_editors (user_id) VALUES ('00000000-0000-0000-0000-0000000000c9')`)
  await tick(db, at1, { 'daily-health': 'failed' })
  t('a second live_score_editors row added later gets nothing (no link back to that table)', (await seen(db)).pushes.some(x => x.startsWith('ddd')), false)
  t('positive control for the line above: the marked account still gets its push', (await seen(db)).pushes.some(x => x.startsWith('ccc')), true)
}

// ─── parity: the admin side equals what the 20261253 body produces ──────────
const parity = async () => {
  section('the admin side equals the 20261253 body for the same input (winter, daytime), except the one deliberate difference: a change inside 24 h waits')
  const oldDb = await buildBase()
  await oldDb.exec(`INSERT INTO public.eatery_partners (slug, name, is_active) VALUES ('fixture-cafe', 'Fixture Cafe', true), ('fixture-two', 'Fixture Two', true) ON CONFLICT (slug) DO NOTHING`)
  const { db: newDb } = await makeDb()
  const resetOld = async d => { await d.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls; DELETE FROM data_job_runs; DELETE FROM data_jobs_alert_state; DELETE FROM cron.job_run_details; UPDATE data_jobs SET paused = false, paused_note = NULL, paused_by = NULL, paused_at = NULL; UPDATE profiles SET push_token = '${TOKEN_ADMIN}' WHERE id = '${ADMIN}'`) }
  const adminSide = async d => {
    const x = await seen(d)
    return { notes: x.notes, adminPushes: x.pushes.filter(p => p.startsWith('aaa|')), log: x.log.filter(l => !l.startsWith('everyday')) }
  }
  const steps = [
    ['first failure', (d, i) => tick(d, i, { 'daily-health': 'failed' }), WIN(D1, '12:14')],
    ['named', (d, i) => tick(d, i, { 'daily-health': 'failed' }, menu(i)), WIN(D1, '12:14')],
    ['changed (past 24 h)', (d, i) => tick(d, i, { 'daily-health': 'failed' }, menu(i, 'fixture-two')), WIN(D2, '13:14')],
    ['changed (inside 24 h)', (d, i) => tick(d, i, { 'daily-health': 'failed' }, menu(i, 'fixture-two')), WIN(D1, '12:44')],
    ['still failed', (d, i) => tick(d, i, { 'daily-health': 'failed' }), WIN(D3, '13:44')],
    ['recovered', (d, i) => tick(d, i, {}), WIN(D3, '14:14')],
    ['stale', (d, i) => tick(d, i, { 'gisekibris-feed': 'stale' }), WIN(D3, '12:14')],
    ['off', (d, i) => tick(d, i, { 'expire-vehicles': 'off' }), WIN(D3, '12:44')],
  ]
  const seqs = [['first failure', 'recovered'], ['named', 'changed (past 24 h)', 'still failed', 'recovered'], ['stale', 'off']]
  for (const sq of seqs) {
    const outs = []
    for (const d of [oldDb, newDb]) {
      await resetOld(d)
      if (d === newDb) await d.exec(`DELETE FROM public.data_jobs_alert_recipients`)
      for (const name of sq) {
        const st = steps.find(x => x[0] === name)
        const base = Date.parse(st[2])
        await clear(d)
        await st[1](d, new Date(base).toISOString())
        outs.push(JSON.stringify(await adminSide(d)))
      }
    }
    const half = outs.length / 2
    t(`parity ${sq.join(' > ')}: admin notifications rows, admin pushes (text and data) and admin push_log rows are the same`, outs.slice(half), outs.slice(0, half))
  }
  {
    const outs = []
    for (const d of [oldDb, newDb]) {
      await resetOld(d)
      if (d === newDb) await d.exec(`DELETE FROM public.data_jobs_alert_recipients`)
      const got = []
      for (const name of ['named', 'changed (inside 24 h)']) {
        const st = steps.find(x => x[0] === name)
        await clear(d)
        await st[1](d, st[2])
        got.push((await adminSide(d)).adminPushes)
      }
      outs.push(got)
    }
    t('the deliberate difference: a change 30 minutes after the announcement is pushed at once by the 20261253 body and not at all by the new one', outs, [[['aaa|Data jobs|default|data=admin/datajobs|daily-health: failed · ADA: Eatery: Fixture Cafe menu 32 days old'], ['aaa|Data jobs|default|data=admin/datajobs|daily-health: changed · ADA: Eatery: Fixture Two menu 32 days old']], [['aaa|Data jobs|default|data=admin/datajobs|daily-health: failed · ADA: Eatery: Fixture Cafe menu 32 days old'], []]])
  }
}

// ─── structure ──────────────────────────────────────────────────────────────
const SEVEN = 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'
const structure = async db => {
  section('structure, read from the catalogs')
  await reset(db)
  const one = async sql => (await Q(db, sql))[0]
  t('the table exists, owned by postgres, RLS on, zero policies', await one(`SELECT c.relrowsecurity rls, pg_get_userbyid(c.relowner) owner, (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public' AND tablename = 'data_jobs_alert_recipients') pol FROM pg_class c WHERE c.oid = to_regclass('public.data_jobs_alert_recipients')`), { rls: true, owner: 'postgres', pol: 0 })
  t('columns: user_id uuid primary key, added_at timestamptz not null default now()', (await Q(db, `SELECT a.attname n, format_type(a.atttypid, a.atttypmod) ty, a.attnotnull nn, pg_get_expr(d.adbin, d.adrelid) def FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = to_regclass('public.data_jobs_alert_recipients') AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`)),
    [{ n: 'user_id', ty: 'uuid', nn: true, def: null }, { n: 'added_at', ty: 'timestamp with time zone', nn: true, def: 'now()' }])
  t('primary key on user_id and a cascading foreign key to auth.users', (await Q(db, `SELECT contype, pg_get_constraintdef(oid) d FROM pg_constraint WHERE conrelid = to_regclass('public.data_jobs_alert_recipients') AND contype <> 'n' ORDER BY contype`)).map(r => `${r.contype}:${r.d}`),
    ['f:FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE', 'p:PRIMARY KEY (user_id)'])
  t('the table has a comment', (await one(`SELECT obj_description(to_regclass('public.data_jobs_alert_recipients'), 'pg_class') IS NOT NULL ok`)).ok, true)
  t('exactly one recipient and it is the marked account, still an everyday (customer) account', await one(`SELECT (SELECT count(*)::int FROM public.data_jobs_alert_recipients) n, (SELECT bool_and(r.user_id = e.user_id) FROM public.data_jobs_alert_recipients r, public.live_score_editors e) same, (SELECT p.role FROM profiles p WHERE p.id = '${MARKED}') role`), { n: 1, same: true, role: 'customer' })
  for (const role of ['anon', 'authenticated', 'service_role']) {
    t(`${role}: no table privilege and no column privilege on the recipients table`, await one(`SELECT has_table_privilege('${role}', to_regclass('public.data_jobs_alert_recipients'), '${SEVEN}') tbl, EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.data_jobs_alert_recipients') AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('${role}', a.attrelid, a.attnum, 'SELECT,INSERT,UPDATE,REFERENCES')) col`), { tbl: false, col: false })
    const r = await asRole(db, role, ADMIN, `SELECT count(*) FROM public.data_jobs_alert_recipients`)
    t(`${role}: a read is refused`, r.ok ? 'ALLOWED' : r.msg.startsWith('permission denied') ? 'permission denied' : r.msg, 'permission denied')
    t(`${role}: no privilege on the undelivered column`, (await one(`SELECT has_column_privilege('${role}', to_regclass('public.data_jobs_alert_state'), 'undelivered', 'SELECT,INSERT,UPDATE,REFERENCES') x`)).x, false)
  }
  t('PUBLIC holds nothing on the table', (await one(`SELECT count(*)::int n FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a WHERE c.oid = to_regclass('public.data_jobs_alert_recipients') AND a.grantee = 0`)).n, 0)
  t('positive control: the owner can read it (and a service-role read above was refused, not an empty table)', (await asRole(db, 'postgres', null, `SELECT count(*)::int n FROM public.data_jobs_alert_recipients`)).rows, [{ n: 1 }])
  t('the undelivered column: boolean NOT NULL DEFAULT false, with a comment', await one(`SELECT format_type(a.atttypid, a.atttypmod) ty, a.attnotnull nn, pg_get_expr(d.adbin, d.adrelid) def, col_description(a.attrelid, a.attnum) IS NOT NULL cm FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = to_regclass('public.data_jobs_alert_state') AND a.attname = 'undelivered' AND NOT a.attisdropped`), { ty: 'boolean', nn: true, def: 'false', cm: true })
  t('the watchdog: SECURITY DEFINER, owned by postgres, search_path public, EXECUTE for nobody but the owner', await one(`SELECT p.prosecdef def, pg_get_userbyid(p.proowner) owner, p.proconfig cfg, NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee <> p.proowner) only_owner, p.proacl IS NOT NULL has_acl FROM pg_proc p WHERE p.oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)')`),
    { def: true, owner: 'postgres', cfg: ['search_path=public'], only_owner: true, has_acl: true })
  t('the watchdog keeps exactly one notifications writer, the admin loop and the 4-column insert', await one(`SELECT (SELECT count(*)::int FROM regexp_matches(d, 'INSERT INTO notifications', 'g')) w, strpos(d, 'FOR r IN SELECT id, push_token FROM profiles WHERE role = ''admin'' LOOP') > 0 loop, strpos(d, 'INSERT INTO notifications (user_id, title, body, type) VALUES (r.id, ttl, bdy, ''admin_alert'')') > 0 ins FROM (SELECT pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) d) f`), { w: 1, loop: true, ins: true })
  const body = (await one(`SELECT prosrc b FROM pg_proc WHERE oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)')`)).b
  t('no Turkish letters in the body', /[çğıöşüÇĞİÖŞÜ]/.test(body), false)
  t('the watchdog reads the zone by name and 08:00 / 22:30 as the quiet bounds', [/Asia\/Famagusta/.test(body), /22:30/.test(body), /08:00/.test(body)], [true, true, true])
}

// ─── preflight refusals ─────────────────────────────────────────────────────
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const fingerprint = async db => ({ ...(await fingerprintCore(db)), lse: (await Q(db, `SELECT to_regclass('public.live_score_editors') IS NOT NULL ok`))[0].ok ? (await Q(db, `SELECT md5(coalesce(string_agg(user_id::text, ',' ORDER BY user_id), '')) m FROM public.live_score_editors`))[0].m : 'no table' })
const fingerprintCore = async db => (await Q(db, `SELECT
    to_regclass('public.data_jobs_alert_recipients') IS NOT NULL AS tbl,
    EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.data_jobs_alert_state'::regclass AND attname = 'undelivered' AND NOT attisdropped) AS col,
    (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)')) AS wd,
    (SELECT proacl::text FROM pg_proc WHERE oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)')) AS acl,
    (SELECT md5(coalesce(string_agg(job_key || last_attention::text, ',' ORDER BY job_key), '')) FROM public.data_jobs_alert_state) AS st,
    (SELECT md5(string_agg(id::text || role, ',' ORDER BY id)) FROM profiles) AS prof,
    (SELECT count(*)::int FROM schema_migrations_applied) AS led`))[0]
const REFUSALS = [
  ['the ledger does not record 20261253', db => db.exec(`DELETE FROM schema_migrations_applied WHERE filename = '20261253_daily_health_item_names.sql'`), /20261253.*not recorded/],
  ['the watchdog is missing', db => db.exec(`DROP FUNCTION public.data_jobs_watchdog(timestamptz)`), /data_jobs_watchdog.*missing/],
  ['the watchdog body drifted', async db => { const b = (await Q(db, `SELECT prosrc b FROM pg_proc WHERE oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)')`))[0].b; await db.query(`CREATE OR REPLACE FUNCTION public.data_jobs_watchdog(p_now timestamptz DEFAULT now()) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$${b.replace('ttl        text := \'Data jobs\';', 'ttl        text := \'Data jobs \';')}$f$`) }, /body is not the 20261253 body/],
  ['the watchdog is SECURITY INVOKER', db => db.exec(`ALTER FUNCTION public.data_jobs_watchdog(timestamptz) SECURITY INVOKER`), /not a postgres-owned SECURITY DEFINER/],
  ['the watchdog has another search_path', db => db.exec(`ALTER FUNCTION public.data_jobs_watchdog(timestamptz) SET search_path = public, pg_temp`), /not a postgres-owned SECURITY DEFINER/],
  ['the watchdog has another owner', db => db.exec(`ALTER FUNCTION public.data_jobs_watchdog(timestamptz) OWNER TO service_role`), /not a postgres-owned SECURITY DEFINER/],
  ['a role other than the owner can EXECUTE the watchdog', db => db.exec(`GRANT EXECUTE ON FUNCTION public.data_jobs_watchdog(timestamptz) TO service_role`), /can EXECUTE/],
  ['PUBLIC can EXECUTE the watchdog', db => db.exec(`GRANT EXECUTE ON FUNCTION public.data_jobs_watchdog(timestamptz) TO PUBLIC`), /can EXECUTE/],
  ['a table the file reads is missing', db => db.exec(`DROP TABLE public.live_score_editors`), /needs is missing/],
  ['no account is marked', db => db.exec(`DELETE FROM public.live_score_editors`), /exactly one marked account/],
  ['two accounts are marked', db => db.exec(`INSERT INTO auth.users VALUES ('${C2}'); INSERT INTO profiles (id, role) VALUES ('${C2}', 'customer'); INSERT INTO public.live_score_editors (user_id) VALUES ('${C2}')`), /exactly one marked account/],
  ['the marked account is not an everyday account', db => db.exec(`UPDATE profiles SET role = 'provider' WHERE id = '${MARKED}'`), /not an everyday/],
  ['the marked account is an admin', db => db.exec(`UPDATE profiles SET role = 'admin' WHERE id = '${MARKED}'`), /not an everyday/],
  ['the marked account has no profile', db => db.exec(`DELETE FROM profiles WHERE id = '${MARKED}'`), /not an everyday/],
]
const refusals = async (text = CUR) => {
  section('preflight: refuses with nothing changed')
  const out = []
  {
    const { db, r } = await makeDb(text)
    out.push(['positive control: the clean chain accepts the file', r.ok])
    t('positive control: the clean chain accepts the file', r.ok, true)
    if (r.ok) {
      const fp = await fingerprint(db)
      const again = await applyFile(db, text)
      t('a second apply refuses (the body is no longer the 20261253 body)', [again.ok, !again.ok && /body is not the 20261253 body/.test(again.msg)], OLDMODE ? [true, false] : [false, true])
      t('a refused second apply changed nothing', await fingerprint(db), fp)
    }
  }
  for (const [name, setup, re] of REFUSALS) {
    const db = await buildBase()
    await setup(db)
    const before = await fingerprint(db)
    const r = await applyFile(db, text)
    t(`refuses when ${name}`, [r.ok, !r.ok && re.test(r.msg), !r.ok && /^[^:]*REFUSING|REFUSING/.test(r.msg)], [false, true, true])
    t(`refuses when ${name}: no uuid in the message`, !r.ok && UUID.test(r.msg), false)
    t(`refuses when ${name}: schema, function and rows are exactly as before`, await fingerprint(db), before)
  }
}

// ─── the backfill ───────────────────────────────────────────────────────────
const backfill = async () => {
  section('backfill of the existing state rows, run once by the file')
  const db = await buildBase()
  await db.exec(`INSERT INTO public.eatery_partners (slug, name, is_active) VALUES ('fixture-cafe', 'Fixture Cafe', true) ON CONFLICT (slug) DO NOTHING`)
  const T0 = '2026-12-16 06:00:00+00', T2 = '2026-12-15 08:14:00+00'
  await db.exec(`
    INSERT INTO data_jobs_alert_state (job_key, last_attention, last_paused, alerted_at) VALUES
      ('daily-health', true, false, '${T0}'), ('gisekibris-feed', true, false, '${T2}'), ('novest-images', true, false, '2026-12-16 06:30:00+00'),
      ('duyurular-fetch', true, false, '2026-12-16 06:40:00+00'), ('expire-vehicles', false, false, NULL), ('sync-novest', true, false, '2026-12-16 06:50:00+00');
    INSERT INTO push_log (user_id, kind, request_id, sent_at) VALUES
      ('${ADMIN}', 'data_jobs_alert', 7, '${T0}'),
      ('${ADMIN}', 'data_jobs_alert', NULL, '${T2}'),
      ('${ADMIN}', 'duty_push', 9, '2026-12-16 06:30:00+00'),
      ('${ADMIN}', 'data_jobs_alert', 11, '2026-12-16 06:40:01+00'),
      ('${ADMIN}', 'data_jobs_alert', NULL, '2026-12-16 06:50:00+00'), ('${ADMIN2}', 'data_jobs_alert', 12, '2026-12-16 06:50:00+00')`)
  const r = await applyFile(db, CUR)
  t('the file applies on a database with those rows', r.ok, true)
  const f = async k => flags(await stateOf(db, k))
  t('delivered (a push with a request id at exactly alerted_at): kept as announced', await f('daily-health'), { att: true, u: false, al: '2026-12-16T06:00:00.000Z' })
  t('push_log row without a request id: undelivered, alerted_at cleared', await f('gisekibris-feed'), { att: true, u: true, al: null })
  t('a request id but another kind: undelivered', await f('novest-images'), { att: true, u: true, al: null })
  t('a request id but another time: undelivered', await f('duyurular-fetch'), { att: true, u: true, al: null })
  t('a row that is not failing is left alone', await f('expire-vehicles'), { att: false, u: false, al: null })
  t('two admins at the same instant, one with a request id: delivered', await f('sync-novest'), { att: true, u: false, al: '2026-12-16T06:50:00.000Z' })
  const tk = WIN('2026-12-16', '12:14')
  const spec = { 'daily-health': 'failed', 'gisekibris-feed': 'failed', 'novest-images': 'failed', 'duyurular-fetch': 'failed', 'sync-novest': 'failed' }
  await db.exec(`DELETE FROM push_log; DELETE FROM net.calls`)
  await tick(db, tk, spec)
  const s = await seen(db)
  t('the first allowed tick tells only the swallowed failures, in the current state', s.pushes, [adminPush('gisekibris-feed: failed\nduyurular-fetch: failed\nnovest-images: failed'), everydayPush('gisekibris-feed: failed\nduyurular-fetch: failed\nnovest-images: failed')])
  t('and marks them delivered at that tick', [await f('gisekibris-feed'), await f('daily-health')], [{ att: true, u: false, al: tk }, { att: true, u: false, al: '2026-12-16T06:00:00.000Z' }])
  const db2 = await buildBase()
  await db2.exec(`INSERT INTO data_jobs_alert_state (job_key, last_attention, last_paused, alerted_at) VALUES ('daily-health', true, false, '${T2}')`)
  await applyFile(db2, CUR)
  await db2.exec(`DELETE FROM push_log; DELETE FROM net.calls`)
  await tick(db2, tk, {})
  t('an undelivered failure that has ended by the first tick is dropped without a line', [(await seen(db2)).pushes, flags(await stateOf(db2, 'daily-health'))], [[], { att: false, u: false, al: null }])
}

// ─── account deletion, the other functions, rollback, tokens ────────────────
const deletion = async () => {
  section('account deletion')
  const { db } = await makeDb()
  await reset(db)
  const step = await run(db, `DELETE FROM notifications WHERE user_id = '${CUST}'; DELETE FROM profiles WHERE id = '${CUST}'; DELETE FROM auth.users WHERE id = '${CUST}'`)
  t('deleting the everyday account (the steps delete_own_account takes) succeeds', step.ok, true)
  t('its recipient row went with it', (await Q(db, `SELECT count(*)::int n FROM public.data_jobs_alert_recipients`))[0].n, 0)
  await tick(db, WIN(D1, '12:14'), { 'daily-health': 'failed' })
  t('afterwards the watchdog still works for the admin', (await seen(db)).pushes, [adminPush('daily-health: failed')])
}
const otherFunctions = async () => {
  section('the three other functions and the editors table')
  const sig = db => Q(db, `SELECT p.proname, md5(string_agg(pg_get_functiondef(p.oid), E'\\n' ORDER BY p.oid::regprocedure::text)) m FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('dovec_health_watchdog', 'marketplace_photo_review_reminder', 'notify_admins') GROUP BY p.proname ORDER BY p.proname`)
  const lse = db => Q(db, `SELECT user_id, added_at FROM public.live_score_editors ORDER BY user_id`)
  const db = await buildBase()
  const b = await sig(db), bl = await lse(db)
  await applyFile(db, CUR)
  const a = await sig(db)
  t('dovec_health_watchdog, marketplace_photo_review_reminder and notify_admins (both overloads) are identical before and after', [b.length, JSON.stringify(a)], [3, JSON.stringify(b)])
  t('live_score_editors is untouched (same rows, same added_at)', JSON.stringify(await lse(db)), JSON.stringify(bl))
  t('the marked account kept its role', (await Q(db, `SELECT role FROM profiles WHERE id = '${MARKED}'`))[0].role, 'customer')
}
const addressLock = async () => {
  section('the share lock on the address rows (the two-connection race itself is NOT reproduced: PGlite has one connection)')
  const { db, r } = await makeDb()
  if (!r.ok) { t('the file applies for the lock proof', r.ok, true); return }
  const who = id => NAME[id] ?? (id === C2 ? 'unrelated' : 'other')
  // a lock-only xmax survives the transaction, so every probe starts from a reset (fresh row versions) and a zero control
  const probe = async iso => {
    await reset(db)
    await addCustomer(db, C2, TOKEN_OTHER, false)
    await prep(db, iso)
    await db.exec('BEGIN')
    try {
      const before = (await Q(db, `SELECT id, xmax::text <> '0' l FROM profiles ORDER BY id`)).filter(x => x.l).length
      await Q(db, `SELECT public.data_jobs_watchdog($1::timestamptz)`, [iso])
      const after = (await Q(db, `SELECT id, xmax::text <> '0' l FROM profiles ORDER BY id`)).filter(x => x.l).map(x => who(x.id)).sort()
      return { before, after }
    } finally { await db.exec('ROLLBACK') }
  }
  const day = await probe(WIN(D1, '12:14'))
  t('control: before the call no profile row is locked in the transaction', day.before, 0)
  t('a daytime run locks the admins (a token-less one too) and the recipient, and nobody else', day.after, ['admin', 'admin2', 'everyday'])
  const night = await probe(WIN(D1, '23:00'))
  t('control: before the call no profile row is locked (quiet hours)', night.before, 0)
  t('a quiet-hours run locks nothing', night.after, [])
  const src = (await Q(db, `SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)')`))[0].prosrc
  const at = x => src.indexOf(x)
  const [iq, il, is, ia] = [at("'22:30'"), at('pg_advisory_xact_lock'), at('FOR SHARE'), at('v_has_addr :=')]
  t('order in the body: quiet-hours return, advisory lock, share lock, address test (one share lock)', [iq >= 0 && iq < il, il < is, is < ia, src.split('FOR SHARE').length - 1], [true, true, true, 1])
}
const rollback = async () => {
  section('rollback, executed from the file')
  const { db } = await makeDb()
  const oldBody = (await Q(await buildBase(), `SELECT prosrc b FROM pg_proc WHERE oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)')`))[0].b
  if (OLDMODE) { t('rollback is only measured against the real file', true, true); return }
  const m = CUR.match(/v_old\s+constant text := \$old\$([\s\S]*?)\$old\$/)
  assert.ok(m, 'the $old$ body is missing from the file')
  const tail = CUR.slice(CUR.lastIndexOf('-- ─── Rollback'))
  const stmts = tail.split('\n').map(l => l.match(/^--   (ALTER TABLE .*|DROP TABLE .*|DELETE FROM .*)$/)).filter(Boolean).map(x => x[1])
  t('the rollback section carries the DROP COLUMN, the DROP TABLE and the ledger DELETE as statements, then NOTIFY pgrst', [stmts.length, stmts.filter(x => /^DELETE FROM public\.schema_migrations_applied WHERE filename = '20261297_data_jobs_alert_delivery\.sql';$/.test(x)).length, /^--   NOTIFY pgrst, 'reload schema';$/m.test(tail)], [3, 1, true])
  const ledRow = d => Q(d, `SELECT count(*)::int n FROM schema_migrations_applied WHERE filename = '20261297_data_jobs_alert_delivery.sql'`)
  t('before the rollback the ledger records the file', await ledRow(db), [{ n: 1 }])
  const rb = `CREATE OR REPLACE FUNCTION public.data_jobs_watchdog(p_now timestamptz DEFAULT now()) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$${m[1]}$function$;
REVOKE ALL ON FUNCTION public.data_jobs_watchdog(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
${stmts.join('\n')}`
  const r = await run(db, rb)
  t('the rollback runs', r.ok, true)
  t('after the rollback the ledger no longer records the file', await ledRow(db), [{ n: 0 }])
  t('the body is the 20261253 body again, the column and the table are gone', await Q(db, `SELECT (SELECT prosrc = $1 FROM pg_proc WHERE oid = to_regprocedure('public.data_jobs_watchdog(timestamptz)')) same, to_regclass('public.data_jobs_alert_recipients') IS NULL no_table, NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.data_jobs_alert_state'::regclass AND attname = 'undelivered' AND NOT attisdropped) no_col`, [oldBody]), [{ same: true, no_table: true, no_col: true }])
  await db.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls; DELETE FROM data_jobs_alert_state; UPDATE profiles SET push_token = NULL WHERE id = '${ADMIN2}'`)
  await tick(db, WIN(D1, '22:44'), { 'daily-health': 'failed' })
  const s = await seen(db)
  t('after the rollback the 20261253 behaviour is back: no quiet hours, an admin-only push', [s.pushes, s.notes.length], [[adminPush('daily-health: failed')], 2])
  await db.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls; DELETE FROM data_jobs_alert_state; UPDATE profiles SET push_token = NULL`)
  await tick(db, WIN(D1, '12:14'), { 'daily-health': 'failed' })
  await clear(db)
  await tick(db, WIN(D1, '12:44'), { 'daily-health': 'failed' })
  t('after the rollback an unreachable failure is swallowed as before (nothing retried)', await counts(db), { n: 0, l: 0, c: 0 })
  const again = await applyFile(db, CUR)
  t('the file applies again cleanly after the rollback, and the ledger records it again', [again.ok, await ledRow(db)], [true, [{ n: 1 }]])
}
const tokens = async () => {
  section('verify_schema.sql: the new tokens read false without error before the file and true after; the older ones stay true')
  const VS = readFileSync(process.env.VERIFY_SCHEMA || rel('../supabase/verify_schema.sql'), 'utf8')
  const slice = n => { const x = VS.indexOf(`    -- ${n}-BEGIN`), y = VS.indexOf(`    -- ${n}-END`, x + 1); assert.ok(x >= 0 && y > x, `verify_schema anchors missing: ${n}`); return VS.slice(x, y) }
  const tokq = sl => `SELECT m, label, ok FROM (SELECT ''::text m, ''::text label, false ok WHERE false\n${sl}) z`
  const pre = await buildBase()
  const { db: post } = await makeDb()
  const num = (NEWF || '20261297_x.sql').match(/^\d{4}(\d{4})_/)[1]
  if (!VS.includes(`    -- ${num}-BEGIN`)) { t('verify_schema.sql has a section for the new file', false, true); t('no label still says "admins only" for the watchdog', /data_jobs_watchdog: admins only|still SECURITY DEFINER, owner-only, admins only/.test(VS), false); return }
  const T = tokq(slice(num))
  const n = (slice(num).match(/UNION ALL SELECT/g) || []).length
  t('the new section holds tokens', n > 0, true)
  try { t('before the file: every new token is false (and none errors)', (await Q(pre, T)).map(r => r.ok), Array(n).fill(false)) } catch (e) { t('before the file the new tokens do not error', String(e.message).split('\n')[0], 'no error') }
  try { t('after the file: every new token is true', (await Q(post, T)).map(r => r.ok), Array(n).fill(true)) } catch (e) { t('after the file the new tokens do not error', String(e.message).split('\n')[0], 'no error') }
  for (const sec of ['1210', '1250', '1253']) {
    const cnt = (slice(sec).match(/UNION ALL SELECT/g) || []).length
    try { t(`the older ${sec} tokens stay true after the file (${cnt} of them)`, (await Q(post, tokq(slice(sec)))).map(r => r.ok), Array(cnt).fill(true)) } catch (e) { t(`the ${sec} tokens do not error`, String(e.message).split('\n')[0], 'no error') }
  }
  const sl = slice(num)
  const i24 = sl.indexOf("    UNION ALL SELECT '20261297_data_jobs_alert_delivery','data_jobs_watchdog: one push per job per 24 h")
  assert.ok(i24 > 0, 'the 24 h hold token is missing from the 1297 section')
  const holdTok = tokq(sl.slice(i24))
  const def = (await Q(post, `SELECT pg_get_functiondef(to_regprocedure('public.data_jobs_watchdog(timestamptz)')) d`))[0].d
  const HOLDB = 'ELSIF v_att AND v_last_att THEN\n        v_newchk := v_lastchk;'
  assert.strictEqual(def.split(HOLDB).length, 2, 'the hold block occurs once in the live function')
  const tokOn = async d2 => { await post.exec(d2); try { return (await Q(post, holdTok)).map(r => r.ok) } finally { await post.exec(def) } }
  t('the 24 h hold token reads true on the real function', await tokOn(def), [true])
  t('the 24 h hold token reads false when the hold is replaced by NULL', await tokOn(def.replace(HOLDB, 'ELSIF v_att AND v_last_att THEN\n        NULL;')), [false])
  t('the 24 h hold token reads false when the hold also moves alerted_at', await tokOn(def.replace(HOLDB, HOLDB + '\n        v_alerted := p_now;')), [false])
  t('the real function is back after the two altered ones (token true again)', (await Q(post, holdTok)).map(r => r.ok), [true])
  t('no label still says "admins only" for the watchdog', /data_jobs_watchdog: admins only|still SECURITY DEFINER, owner-only, admins only/.test(VS), false)
}
const publicText = () => {
  section('the file is safe for a public log')
  t('no uuid, e-mail address or push token in the file', [UUID.test(CUR), /\S+@\S+\.[a-z]{2,}/i.test(CUR), /ExponentPushToken/.test(CUR)], [false, false, false])
  t('exactly one BEGIN and one COMMIT, ends with NOTIFY pgrst after RESET ROLE', [(CUR.match(/^BEGIN;$/gm) || []).length, (CUR.match(/^COMMIT;$/gm) || []).length, /RESET ROLE;\s*\n\s*NOTIFY pgrst, 'reload schema';/.test(CUR)], [1, 1, true])
}

// ─── the suite ──────────────────────────────────────────────────────────────
const suite = async text => {
  const { db, r } = await makeDb(text)
  t('the file applies on the chain (its own assertions ran inside the transaction)', r.ok, true)
  if (!r.ok) { if (loud) console.log('      ' + r.msg); return }
  await battery(db)
  await structure(db)
}
const safe = async (label, fn) => { try { await fn() } catch (e) { t(`${label} crashed: ${String(e.message).split('\n')[0].slice(0, 90)}`, false, true) } }
const fullRun = async () => {
  await safe('suite', () => suite(CUR))
  await safe('parity', parity)
  await safe('refusals', () => refusals())
  await safe('backfill', backfill)
  await safe('deletion', deletion)
  await safe('other functions', otherFunctions)
  await safe('address lock', addressLock)
  await safe('rollback', rollback)
  await safe('tokens', tokens)
  if (!OLDMODE) publicText()
  await closeAll()
}

{
  await fullRun()
  const bad = results.filter(r => !r.ok)
  console.log(bad.length ? `FAIL: ${bad.length} of ${results.length} checks red` : `ALL PASS: ${results.length} checks`)
  if (OLDMODE) { console.log('RED:\n' + bad.map(b => '  ' + b.name).join('\n')); process.exit(0) }
  if (bad.length) process.exit(1)
  if (!process.argv.includes('--no-mutants')) {
    console.log('── red-first mutants: break ONE thing in the file; at least one check (or the file itself) must go red')
    const M = []
    const m = (label, from, to, extra) => M.push([label, from, to, extra])
    // quiet hours
    m('quiet: 22:30 is no longer quiet', "::time >= time '22:30'", "::time > time '22:30'")
    m('quiet: starts at 22:00', "::time >= time '22:30'", "::time >= time '22:00'")
    m('quiet: 08:00 is still quiet', "::time < time '08:00'", "::time <= time '08:00'")
    m('quiet: ends at 07:00', "::time < time '08:00'", "::time < time '07:00'")
    m('quiet: read in UTC, not the named zone', "IF (p_now AT TIME ZONE 'Asia/Famagusta')::time >= time '22:30' OR (p_now AT TIME ZONE 'Asia/Famagusta')::time < time '08:00' THEN", "IF (p_now AT TIME ZONE 'UTC')::time >= time '22:30' OR (p_now AT TIME ZONE 'UTC')::time < time '08:00' THEN")
    m('quiet: no quiet hours at all', "THEN\n    RETURN 0;\n  END IF;\n  PERFORM pg_advisory_xact_lock", "THEN\n    NULL;\n  END IF;\n  PERFORM pg_advisory_xact_lock")
    // the address test
    m('address: recipients do not count', "\n             OR EXISTS (SELECT 1 FROM public.data_jobs_alert_recipients x JOIN profiles p ON p.id = x.user_id\n                         WHERE p.role = 'customer' AND nullif(btrim(p.push_token), '') IS NOT NULL);", ";")
    m('address: admins do not count', "v_has_addr := EXISTS (SELECT 1 FROM profiles WHERE role = 'admin' AND nullif(btrim(push_token), '') IS NOT NULL)", 'v_has_addr := false')
    m('address: a recipient counts whatever its role', "WHERE p.role = 'customer' AND nullif(btrim(p.push_token), '') IS NOT NULL);", "WHERE nullif(btrim(p.push_token), '') IS NOT NULL);")
    m('address: a blank admin token counts', "role = 'admin' AND nullif(btrim(push_token), '') IS NOT NULL)", "role = 'admin' AND push_token IS NOT NULL)")
    // undelivered handling
    m('u: an undelivered failure is never retried', 'IF v_att AND (NOT v_last_att OR v_u) THEN', 'IF v_att AND NOT v_last_att THEN')
    m('u: an undelivered failure that ended is announced as recovered', "        IF v_u THEN\n          v_nu := false;\n        ELSIF NOT v_paused THEN", "        v_nu := false;\n        IF NOT v_paused THEN")
    m('u: no waiting for an announced job without an address', "    ELSIF v_last_att THEN\n      v_att_s := v_last_att;\n      v_newchk := v_lastchk;\n    END IF;", '    END IF;')
    m('u: waiting forgets what the phones were last told', "      v_att_s := v_last_att;\n      v_newchk := v_lastchk;", '      v_att_s := v_last_att;')
    m('u: stored attention follows the world while waiting', "'a', v_att_s,", "'a', v_att,")
    m('u: a new failure without an address is marked delivered', "v_alerted := NULL;\n      v_nu := true;", "v_alerted := p_now;\n      v_nu := false;")
    m('u: a failure that ended without an address is not dropped', "    ELSIF NOT v_att AND v_u THEN\n      v_nu := false;\n    ELSIF v_last_att THEN", '    ELSIF v_last_att THEN')
    m('u: the exit rule needs an admin (a recipient alone is not enough)', 'IF NOT v_has_admin AND NOT v_has_addr THEN', 'IF NOT v_has_admin THEN')
    m('u: the state upsert forgets undelivered', "last_checks = excluded.last_checks,\n          undelivered = excluded.undelivered;", 'last_checks = excluded.last_checks;')
    // one push per job per 24 h
    const DUE = "      ELSIF v_att AND v_last_att AND (v_alerted IS NULL OR v_alerted < p_now - interval '24 hours') THEN\n        IF v_sig IS NOT NULL AND v_lastchk IS NOT NULL AND v_sig IS DISTINCT FROM v_lastchk THEN"
    const PICK = "        IF v_sig IS NOT NULL AND v_lastchk IS NOT NULL AND v_sig IS DISTINCT FROM v_lastchk THEN\n          v_line := (v_key || ': changed');\n        ELSE\n          v_line := (v_key || ': still ' || v_word);\n        END IF;"
    const HOLD = "      ELSIF v_att AND v_last_att THEN\n        v_newchk := v_lastchk;"
    m('24 h: "changed" no longer waits for the 24 h condition (the old immediate branch; the file assertions are kept satisfied by a comment, so only the behaviour checks can catch it)', DUE, "      -- v_alerted < p_now - interval '24 hours'\n      ELSIF v_att AND v_last_att AND v_sig IS NOT NULL AND v_lastchk IS NOT NULL AND v_sig IS DISTINCT FROM v_lastchk THEN\n        v_line := (v_key || ': changed');\n        v_alerted := p_now;\n" + DUE)
    const HOLDASSERT = "     OR strpos(v_fn, E'ELSIF v_att AND v_last_att THEN\\n        v_newchk := v_lastchk;\\n      ELSIF NOT v_att AND v_last_att THEN') = 0\n"
    const NOASSERT = [HOLDASSERT, '']
    m('24 h: last_checks moves during the hold (the in-file hold assertion removed, only a behaviour check can catch it)', HOLD, "      ELSIF v_att AND v_last_att THEN\n        NULL;", NOASSERT)
    m('24 h: last_checks moves during the hold when it is NULL (the in-file hold assertion removed)', HOLD, "      ELSIF v_att AND v_last_att THEN\n        v_newchk := coalesce(v_lastchk, v_sig);", NOASSERT)
    m('24 h: alerted_at moves during the hold (the in-file hold assertion removed, only a behaviour check can catch it)', HOLD, HOLD + "\n        v_alerted := p_now;", NOASSERT)
    m('24 h: alerted_at moves during the hold (the file itself must refuse)', HOLD, HOLD + "\n        v_alerted := p_now;")
    m('24 h: "changed" is never chosen at the due tick', PICK, PICK.replace('IF v_sig IS NOT NULL', 'IF false AND v_sig IS NOT NULL'))
    m('24 h: still and changed swapped (changed when nothing differs, still when it does)', PICK, "        -- (v_key || ': changed')\n        IF v_sig IS NOT NULL AND v_lastchk IS NOT NULL AND v_sig IS DISTINCT FROM v_lastchk THEN\n          v_line := (v_key || ': still ' || v_word);\n        ELSE\n          v_line := (v_key || ': changed');\n        END IF;")
    m('24 h: still is chosen before changed (the order of the two checks swapped)', PICK, "        -- (v_key || ': changed')\n        IF true THEN\n          v_line := (v_key || ': still ' || v_word);\n        ELSE\n          v_line := (v_key || ': changed');\n        END IF;")
    m('24 h: the 24 h window is closed at exactly 24 h', "      ELSIF v_att AND v_last_att AND (v_alerted IS NULL OR v_alerted < p_now - interval '24 hours') THEN\n        IF v_sig", "      -- v_alerted < p_now - interval '24 hours'\n      ELSIF v_att AND v_last_att AND (v_alerted IS NULL OR v_alerted <= p_now - interval '24 hours') THEN\n        IF v_sig")
    m('24 h: the file no longer carries the hold (its own assertion must refuse)', HOLD, "      ELSIF v_att AND v_last_att AND false THEN\n        v_newchk := v_lastchk;")
    // the send
    m('send: the role is not checked at send time', "WHERE p.role = 'customer' AND nullif(btrim(p.push_token), '') IS NOT NULL\n            ORDER BY", "WHERE nullif(btrim(p.push_token), '') IS NOT NULL\n            ORDER BY")
    m('send: one phone gets two pushes (no token de-duplication)', 'CONTINUE WHEN r.push_token = ANY (v_used);', 'CONTINUE WHEN false;')
    m('send: the admin push does not record its token', "      v_used := v_used || btrim(r.push_token);\n    END IF;", '    END IF;')
    m('send: two recipients on one token both get a push', "    v_used := v_used || r.push_token;\n    SELECT net.http_post(", '    SELECT net.http_post(')
    m('send: the everyday push carries a data key', "'body', bdy2, 'sound', 'default'),", "'body', bdy2, 'sound', 'default', 'data', jsonb_build_object('screen', 'admin')),")
    m('send: the everyday push carries the admin text (details leak)', "'body', bdy2,", "'body', bdy,")
    m('send: the everyday account also gets a notifications row', "INTO req;\n    INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'data_jobs_alert', req);\n    n := n + 1;", "INTO req;\n    INSERT INTO notifications (user_id, title, body, type) VALUES (r.id, ttl, bdy2, 'admin_alert');\n    INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'data_jobs_alert', req);\n    n := n + 1;")
    m('send: no push_log row for the everyday push', "INTO req;\n    INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'data_jobs_alert', req);\n    n := n + 1;", 'INTO req;\n    n := n + 1;')
    m('send: the everyday push is not counted', "INTO req;\n    INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'data_jobs_alert', req);\n    n := n + 1;", "INTO req;\n    INSERT INTO push_log (user_id, kind, request_id) VALUES (r.id, 'data_jobs_alert', req);")
    m('send: a blank admin token is pushed to', "IF nullif(btrim(r.push_token), '') IS NOT NULL THEN", 'IF r.push_token IS NOT NULL THEN')
    // the everyday text
    m('text: a line is missing from the everyday list', '      v_lines2 := v_lines2 || v_line;\n', '')
    m('text: the pause note leaks into the everyday text', "v_lines2 := v_lines2 || (v_key || ': paused');", "v_lines2 := v_lines2 || (v_key || ': paused (' || left(coalesce(v_note, ''), 60) || ')');")
    m('text: the still-paused date leaks into the everyday text', "v_lines2 := v_lines2 || (v_key || ': still paused');", "v_lines2 := v_lines2 || (v_key || ': still paused (' || coalesce(to_char(v_pat AT TIME ZONE 'Asia/Famagusta', 'DD.MM'), '?') || ')');")
    m('text: the everyday overflow count is off by one', "(v_total2 - v_i + 1)", '(v_total2 - v_i)')
    m('text: the everyday text is not capped at 300', 'char_length(bdy2) + 1 + char_length(v_lines2[v_i]) > 300', 'char_length(bdy2) + 1 + char_length(v_lines2[v_i]) > 3000')
    // the backfill
    m('backfill: nothing is backfilled', 'WHERE s.last_attention\n   AND NOT EXISTS', 'WHERE false AND s.last_attention\n   AND NOT EXISTS')
    m('backfill: the kind is not compared', "WHERE l.kind = 'data_jobs_alert' AND l.request_id IS NOT NULL AND l.sent_at = s.alerted_at", 'WHERE l.request_id IS NOT NULL AND l.sent_at = s.alerted_at')
    m('backfill: the request id is not required', "AND l.request_id IS NOT NULL AND l.sent_at = s.alerted_at", 'AND l.sent_at = s.alerted_at')
    m('backfill: the time is not compared', "AND l.sent_at = s.alerted_at", 'AND l.sent_at IS NOT NULL')
    m('backfill: alerted_at is kept on an undelivered row', 'SET undelivered = true, alerted_at = NULL', 'SET undelivered = true')
    m('backfill: rows that are not failing are touched too', 'WHERE s.last_attention\n   AND NOT EXISTS', 'WHERE NOT EXISTS')
    // the preflight, one refusal at a time
    m('preflight: the ledger row is not required', "IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261253_daily_health_item_names.sql') THEN", 'IF false THEN')
    m('preflight: a missing watchdog is not refused', 'IF v_oid IS NULL THEN', 'IF false THEN')
    m('preflight: a drifted body is not refused', 'IF NOT COALESCE((SELECT p.prosrc = v_old FROM pg_proc p WHERE p.oid = v_oid), false) THEN', 'IF false THEN')
    m('preflight: the flags are not checked', "IF NOT COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public']\n                     FROM", "IF false AND COALESCE((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'postgres' AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public']\n                     FROM")
    m('preflight: an extra EXECUTE grant is not refused', "IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE p.oid = v_oid AND a.grantee <> p.proowner) THEN\n    RAISE EXCEPTION 'REFUSING", "IF false THEN\n    RAISE EXCEPTION 'REFUSING")
    m('preflight: zero or two marked accounts are not refused', 'IF v_n IS DISTINCT FROM 1 THEN\n    RAISE EXCEPTION', 'IF false THEN\n    RAISE EXCEPTION')
    m('preflight: a non-customer marked account is not refused', "IF (SELECT p.role FROM public.profiles p WHERE p.id = v_marked) IS DISTINCT FROM 'customer' THEN\n    RAISE EXCEPTION 'REFUSING", "IF false THEN\n    RAISE EXCEPTION 'REFUSING")
    m('preflight: a missing profile slips through (NULL <> text)', "IF (SELECT p.role FROM public.profiles p WHERE p.id = v_marked) IS DISTINCT FROM 'customer' THEN\n    RAISE EXCEPTION 'REFUSING", "IF (SELECT p.role FROM public.profiles p WHERE p.id = v_marked) <> 'customer' THEN\n    RAISE EXCEPTION 'REFUSING")
    m('preflight: a missing table is not refused', "OR to_regclass('public.live_score_editors') IS NULL", 'OR false')
    m('preflight: the old body changed inside the file', "v_old   constant text := $old$\nDECLARE", "v_old   constant text := $old$\n-- x\nDECLARE")
    // the structure
    m('grants: the watchdog is opened to service_role', 'REVOKE ALL ON FUNCTION public.data_jobs_watchdog(timestamptz) FROM PUBLIC, anon, authenticated, service_role;', 'GRANT EXECUTE ON FUNCTION public.data_jobs_watchdog(timestamptz) TO service_role;')
    m('grants: the table keeps its default grants', 'REVOKE ALL ON TABLE public.data_jobs_alert_recipients FROM PUBLIC, anon, authenticated, service_role;', 'SELECT 1;')
    m('grants: RLS is not enabled on the table', 'ALTER TABLE public.data_jobs_alert_recipients ENABLE ROW LEVEL SECURITY;', 'SELECT 1;')
    m('cascade: the foreign key does not cascade', 'REFERENCES auth.users (id) ON DELETE CASCADE', 'REFERENCES auth.users (id)')
    m('rows: nobody is copied to the table', 'INSERT INTO public.data_jobs_alert_recipients (user_id) SELECT user_id FROM public.live_score_editors;', 'SELECT 1;')
    m('rows: every customer is copied to the table', 'INSERT INTO public.data_jobs_alert_recipients (user_id) SELECT user_id FROM public.live_score_editors;', "INSERT INTO public.data_jobs_alert_recipients (user_id) SELECT id FROM public.profiles WHERE role = 'customer';")
    m('rows: the marked account is made an admin', 'INSERT INTO public.data_jobs_alert_recipients (user_id) SELECT user_id FROM public.live_score_editors;', "INSERT INTO public.data_jobs_alert_recipients (user_id) SELECT user_id FROM public.live_score_editors;\nUPDATE public.profiles SET role = 'admin' WHERE id IN (SELECT user_id FROM public.live_score_editors);")
    m('rows: the editors table is emptied', 'INSERT INTO public.data_jobs_alert_recipients (user_id) SELECT user_id FROM public.live_score_editors;', 'INSERT INTO public.data_jobs_alert_recipients (user_id) SELECT user_id FROM public.live_score_editors;\nDELETE FROM public.live_score_editors;')
    m('functions: another function is changed (notify_admins)', 'REVOKE ALL ON FUNCTION public.data_jobs_watchdog(timestamptz) FROM PUBLIC, anon, authenticated, service_role;', "REVOKE ALL ON FUNCTION public.data_jobs_watchdog(timestamptz) FROM PUBLIC, anon, authenticated, service_role;\nCREATE OR REPLACE FUNCTION public.notify_admins(p_kind text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$ BEGIN PERFORM 1; END; $f$;")
    m('the NOTIFY pgrst line is gone', "NOTIFY pgrst, 'reload schema';\n\n-- ─── Rollback", '\n-- ─── Rollback')
    m('the rollback no longer drops the table', '--   DROP TABLE public.data_jobs_alert_recipients;', '--   (nothing)')
    const LOCK = "  PERFORM 1 FROM profiles WHERE role = 'admin' OR id IN (SELECT user_id FROM public.data_jobs_alert_recipients) ORDER BY id FOR SHARE;\n"
    const iL = NEWTEXT.indexOf(LOCK)
    const afterAddr = "IS NOT NULL);\n"
    const blkAddr = NEWTEXT.slice(iL, NEWTEXT.indexOf(afterAddr, NEWTEXT.indexOf('v_has_addr :=', iL)) + afterAddr.length)
    const quietIf = "  IF (p_now AT TIME ZONE 'Asia/Famagusta')::time >= time '22:30'"
    const iQ = NEWTEXT.indexOf(quietIf, NEWTEXT.indexOf('CREATE OR REPLACE FUNCTION public.data_jobs_watchdog(p_now'))
    const blkQuiet = NEWTEXT.slice(iQ, iL + LOCK.length)
    m('lock: removed, its text left in a comment (the file assertion is satisfied, only the test can see it)', LOCK, "  -- ORDER BY id FOR SHARE;\n")
    m('lock: removed outright', LOCK, '')
    m('lock: moved after the address test', blkAddr, blkAddr.replace(LOCK, '') + LOCK)
    m('lock: taken before the quiet-hours return', blkQuiet, LOCK + blkQuiet.replace(LOCK, ''))
    m('lock: recipients are not locked', LOCK, "  PERFORM 1 FROM profiles WHERE role = 'admin' ORDER BY id FOR SHARE;\n")
    m('lock: admins are not locked', LOCK, "  PERFORM 1 FROM profiles WHERE id IN (SELECT user_id FROM public.data_jobs_alert_recipients) ORDER BY id FOR SHARE;\n")
    m('lock: every profile is locked', LOCK, "  PERFORM 1 FROM profiles ORDER BY id FOR SHARE;\n")
    let missed = 0
    let ran = 0
    const only = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7)
    for (const [label, from, to, extra] of M.filter(x => !only || x[0].includes(only))) {
      const parts = NEWTEXT.split(from)
      assert.ok(parts.length === 2, `${label}: the anchor must occur exactly once in the file (found ${parts.length - 1}): ${from.slice(0, 80)}`)
      CUR = parts.join(to)
      if (extra) {
        const p2 = CUR.split(extra[0])
        assert.ok(p2.length === 2, `${label}: the extra anchor must occur exactly once (found ${p2.length - 1})`)
        CUR = p2.join(extra[1])
      }
      results = []
      loud = false
      await fullRun()
      const bad = results.filter(r => !r.ok)
      loud = true
      ran++
      if (!bad.length) missed++
      console.log(`  ${bad.length ? '✓' : '✗'} mutant ${label}: ${bad.length ? `caught (${bad.slice(0, 2).map(b => b.name.slice(0, 70)).join(' | ')}${bad.length > 2 ? ` | +${bad.length - 2}` : ''})` : 'NOT CAUGHT'}`)
    }
    CUR = NEWTEXT
    console.log(missed ? `MUTANTS: ${missed} of ${ran} NOT caught` : `ALL ${ran} MUTANTS RUN WERE CAUGHT (of ${M.length} defined)`)
    process.exit(missed ? 1 : 0)
  }
  process.exit(0)
}
