// Preview for 20261297_data_jobs_alert_delivery.sql: the REAL push texts the Data jobs alert will send, to the admin phone and to the one
// everyday phone, once the file is applied.
//   node scripts/migration-preview.mjs 20261297_data_jobs_alert_delivery.sql     (the dry run of supabase-migrate prints this)
// FIXTURES ONLY. No production data, no network: the chain 20261205 -> 20261210 -> 20261211 -> 20261218 -> 20261250 -> 20261253 is applied
// to a throwaway Supabase-shaped Postgres (PGlite, PostgreSQL 18; scripts/lib/daily-health-chain.mjs), then this file, and the REAL
// data_jobs_watchdog(p_now) is called with an explicit fixture clock. Fixture accounts: one admin with a phone token, one admin without,
// one everyday account (customer) with its own phone token. Nothing below is a real person, partner or phone.
import { buildAlert, read, run, ADMIN, ADMIN2, CUST, TOKEN_ADMIN, TOKEN_CUST } from '../lib/daily-health-chain.mjs'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const FILE = readdirSync(fileURLToPath(new URL('../../supabase/migrations/', import.meta.url))).find(f => /^\d+_data_jobs_alert_delivery\.sql$/.test(f))
const db = await buildAlert()
await db.exec(`INSERT INTO public.eatery_partners (slug, name, is_active) VALUES ('fixture-cafe', 'Fixture Cafe', true), ('fixture-two', 'Fixture Two', true)`)
const applied = await run(db, read(FILE).replace(/^NOTIFY pgrst.*$/m, ''))
if (!applied.ok) { console.error('the file did not apply on the fixture chain: ' + applied.msg); process.exit(1) }

const Q = async (sql, params) => (await db.query(sql, params)).rows
const local = (date, hms, off = 2) => { const [y, m, d] = date.split('-').map(Number); const [h, mi] = hms.split(':').map(Number); return new Date(Date.UTC(y, m - 1, d, h - off, mi)).toISOString() }
const plus = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString()
const H = 3600e3, MIN = 60e3
let bad = 0

const prep = async (iso, spec) => {
  const w = ms => new Date(Date.parse(iso) - ms).toISOString()
  await db.exec(`DELETE FROM data_job_runs; DELETE FROM cron.job_run_details; UPDATE cron.job SET active = true WHERE jobname NOT LIKE 'live-scores-%'`)
  let sql = ''
  for (const j of await Q(`SELECT key, runner, cron_jobnames FROM data_jobs`)) {
    const st = spec.jobs?.[j.key] ?? 'ok'
    const names = `ARRAY[${j.cron_jobnames.map(n => `'${n}'`).join(',')}]`
    if (j.runner === 'cron_sql') {
      if (st === 'off') sql += `UPDATE cron.job SET active = false WHERE jobname = ANY (${names});`
      else sql += `INSERT INTO cron.job_run_details (jobid, status, start_time, end_time, return_message) SELECT jobid, 'succeeded', '${w(120e3)}', '${w(60e3)}', '1 row' FROM cron.job WHERE jobname = ANY (${names});`
    } else if (st === 'stale') sql += `INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, source) VALUES ('${j.key}', '${w(40 * H + 120e3)}', '${w(40 * H + 60e3)}', 'ok', 'github');`
    else if (st === 'failed') {
      const ck = j.key === 'daily-health' && spec.checks ? `'${JSON.stringify(spec.checks)}'::jsonb` : 'NULL'
      sql += `INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, error_class, source, checks) VALUES ('${j.key}', '${w(120e3)}', '${w(60e3)}', 'failed', 'x', 'github', ${ck});`
    } else sql += `INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, source) VALUES ('${j.key}', '${w(120e3)}', '${w(60e3)}', 'ok', 'github');`
  }
  await db.exec(sql)
}
const menu = (iso, item = 'fixture-cafe') => [{ check: 'eatery_menu', code: 'eatery_menu_old', kind: 'ada', item, at: new Date(Date.parse(iso) - 32 * 864e5).toISOString().slice(0, 10) }]
const reset = async () => {
  await db.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls; DELETE FROM data_job_runs; DELETE FROM data_jobs_alert_state; DELETE FROM cron.job_run_details;
    UPDATE data_jobs SET paused = false, paused_note = NULL, paused_by = NULL, paused_at = NULL;
    UPDATE profiles SET push_token = '${TOKEN_ADMIN}' WHERE id = '${ADMIN}'; UPDATE profiles SET push_token = '${TOKEN_CUST}' WHERE id = '${CUST}'; UPDATE profiles SET push_token = NULL WHERE id = '${ADMIN2}'`)
}
const setTok = (id, tok) => db.query(`UPDATE profiles SET push_token = $2 WHERE id = $1`, [id, tok])

// one tick; prints what each phone received. want = { admin, everyday } (null = nothing arrives on that phone)
const step = async (label, iso, spec, want) => {
  await db.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls`)
  await prep(iso, spec)
  await Q(`SELECT public.data_jobs_watchdog($1::timestamptz)`, [iso])
  const pushes = await Q(`SELECT body->>'to' to_, body->>'title' title, body->>'body' body, (body ? 'data') has_data FROM net.calls ORDER BY id`)
  const admin = pushes.filter(p => p.to_ === TOKEN_ADMIN), every = pushes.filter(p => p.to_ === TOKEN_CUST)
  const fmt = (who, rows, exp, dataWanted) => {
    const got = rows.map(r => r.body)
    const ok = exp === null ? got.length === 0 : got.length === 1 && got[0] === exp && rows[0].title === 'Data jobs' && rows[0].has_data === dataWanted
    if (!ok) bad++
    const shown = rows.length ? rows.map(r => `title: ${r.title}${r.has_data ? ' (data: screen admin, tab datajobs)' : ' (no data key)'}\n        ${r.body.split('\n').join('\n        ')}`).join('\n      ') : '(no push)'
    console.log(`    ${who}: ${shown}${ok ? '' : `\n      WANT ${exp === null ? '(no push)' : JSON.stringify(exp)}`}`)
  }
  console.log(`  ${label}  [fixture clock ${iso.slice(0, 16).replace('T', ' ')} UTC = ${new Date(Date.parse(iso) + 2 * H).toISOString().slice(11, 16)} Famagusta, winter]`)
  fmt('admin phone   ', admin, want.admin, true)
  fmt('everyday phone', every, want.everyday, false)
  const rows = await Q(`SELECT count(*)::int n FROM notifications WHERE user_id = '${CUST}'`)
  if (rows[0].n) { bad++; console.log('    the everyday account got a notifications row: preview failure') }
}
const both = text => ({ admin: text, everyday: text })
const D1 = '2026-12-02'

console.log('FIXTURES ONLY. No production data, no network. Rendered by data_jobs_watchdog() from supabase/migrations/' + FILE)
console.log('in PGlite (PostgreSQL 18). The admin phone gets the admin text; the everyday phone gets the line list only (never a partner, detail, date or pause note).\n')

console.log('a. a job fails')
await reset()
const T0 = local(D1, '12:14')
await step('first failure', T0, { jobs: { 'daily-health': 'failed' } }, both('daily-health: failed'))
console.log('b. a failure that names a partner (the admin sees who, the everyday phone does not)')
await reset()
await step('named partner failure', T0, { jobs: { 'daily-health': 'failed' }, checks: menu(T0) }, { admin: 'daily-health: failed · ADA: Eatery: Fixture Cafe menu 32 days old', everyday: 'daily-health: failed' })
console.log('c. the same job, a different partner: told only once the 24 hours since the last push are over (one push per job per 24 h)')
const T1 = plus(T0, H)
await step('changed 1 h later: nothing is sent', T1, { jobs: { 'daily-health': 'failed' }, checks: menu(T1, 'fixture-two') }, { admin: null, everyday: null })
const T1b = plus(T0, 24 * H + 30 * MIN)
await step('changed, first tick past 24 h', T1b, { jobs: { 'daily-health': 'failed' }, checks: menu(T1b, 'fixture-two') }, { admin: 'daily-health: changed · ADA: Eatery: Fixture Two menu 32 days old', everyday: 'daily-health: changed' })
console.log('c2. the partner changes and changes back inside 24 hours: the phones were told the first one, so the next push is "still"')
await reset()
await step('first failure (Fixture Cafe)', T0, { jobs: { 'daily-health': 'failed' }, checks: menu(T0) }, { admin: 'daily-health: failed · ADA: Eatery: Fixture Cafe menu 32 days old', everyday: 'daily-health: failed' })
await step('changed to Fixture Two 1 h later: nothing is sent', T1, { jobs: { 'daily-health': 'failed' }, checks: menu(T1, 'fixture-two') }, { admin: null, everyday: null })
const T1c = plus(T0, 2 * H)
await step('back to Fixture Cafe 2 h later: nothing is sent', T1c, { jobs: { 'daily-health': 'failed' }, checks: menu(T1c) }, { admin: null, everyday: null })
await step('first tick past 24 h: "still", not "changed"', T1b, { jobs: { 'daily-health': 'failed' }, checks: menu(T1b) }, { admin: 'daily-health: still failed · ADA: Eatery: Fixture Cafe menu 32 days old', everyday: 'daily-health: still failed' })
console.log('d. still failing a day later')
await reset()
await step('first failure', T0, { jobs: { 'daily-health': 'failed' } }, both('daily-health: failed'))
const T2 = plus(T0, 24 * H + 30 * MIN)
await step('still failed', T2, { jobs: { 'daily-health': 'failed' } }, both('daily-health: still failed'))
console.log('e. it recovers')
await step('recovered', plus(T2, 30 * MIN), {}, both('daily-health: recovered'))
console.log('f. a job goes stale')
await reset()
await step('stale', T0, { jobs: { 'gisekibris-feed': 'stale' } }, both('gisekibris-feed: stale'))
console.log('g. a job is switched off')
await reset()
await step('off', T0, { jobs: { 'expire-vehicles': 'off' } }, both('expire-vehicles: off'))
console.log('h. a job is paused (the admin sees the note, the everyday phone does not), then resumed')
await reset()
await db.exec(`UPDATE data_jobs SET paused = true, paused_note = 'Fixture pause note', paused_by = '${ADMIN}', paused_at = '2026-12-01 10:00:00+00' WHERE key = 'novest-images'`)
await step('paused', T0, {}, { admin: 'novest-images: paused (Fixture pause note)', everyday: 'novest-images: paused' })
await db.exec(`UPDATE data_jobs SET paused = false, paused_note = NULL, paused_by = NULL, paused_at = NULL WHERE key = 'novest-images'`)
await step('resumed', plus(T0, 30 * MIN), {}, both('novest-images: resumed'))
console.log('i. still paused on a Monday morning')
await reset()
await db.exec(`UPDATE data_jobs SET paused = true, paused_note = 'Fixture pause note', paused_by = '${ADMIN}', paused_at = '2026-12-01 10:00:00+00' WHERE key = 'novest-images'`)
await step('Sunday (the pause is seen)', local('2026-12-06', '12:14'), {}, { admin: 'novest-images: paused (Fixture pause note)', everyday: 'novest-images: paused' })
await step('Monday 09:14', local('2026-12-07', '09:14'), {}, { admin: 'novest-images: still paused (01.12, Fixture pause note)', everyday: 'novest-images: still paused' })
console.log('j. several jobs at once')
await reset()
await db.exec(`UPDATE data_jobs SET paused = true, paused_note = 'Fixture pause note', paused_by = '${ADMIN}', paused_at = '2026-12-01 10:00:00+00' WHERE key = 'novest-images'`)
await step('four lines', T0, { jobs: { 'gisekibris-feed': 'stale', 'daily-health': 'failed', 'expire-vehicles': 'off' }, checks: menu(T0) },
  { admin: 'gisekibris-feed: stale\nnovest-images: paused (Fixture pause note)\ndaily-health: failed · ADA: Eatery: Fixture Cafe menu 32 days old\nexpire-vehicles: off', everyday: 'gisekibris-feed: stale\nnovest-images: paused\ndaily-health: failed\nexpire-vehicles: off' })
console.log('k. nobody has a phone for a while, then the admin phone comes back: ONE combined message, each job as it is NOW (the feed failed, then went stale)')
await reset()
await setTok(ADMIN, null); await setTok(CUST, null)
await step('first failure, no phone anywhere', T0, { jobs: { 'daily-health': 'failed', 'gisekibris-feed': 'failed' } }, { admin: null, everyday: null })
await step('half an hour later (the feed is stale now)', T1, { jobs: { 'daily-health': 'failed', 'gisekibris-feed': 'stale' } }, { admin: null, everyday: null })
await setTok(ADMIN, TOKEN_ADMIN)
await step('the admin phone is back', plus(T0, H), { jobs: { 'daily-health': 'failed', 'gisekibris-feed': 'stale' } }, { admin: 'gisekibris-feed: stale\ndaily-health: failed', everyday: null })
console.log('l. the morning after quiet hours (22:30 to 08:00): the failure is told at night, the recovery waits for 08:14')
await reset()
await step('failure at 22:14', local(D1, '22:14'), { jobs: { 'daily-health': 'failed' } }, both('daily-health: failed'))
await step('recovered at 22:44 (quiet: nothing sent)', local(D1, '22:44'), {}, { admin: null, everyday: null })
await step('still quiet at 07:44', local('2026-12-03', '07:44'), {}, { admin: null, everyday: null })
await step('08:14', local('2026-12-03', '08:14'), {}, both('daily-health: recovered'))
console.log('m. both accounts on the same phone: one push, the admin one')
await reset()
await setTok(CUST, TOKEN_ADMIN)
await db.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls`)
await prep(T0, { jobs: { 'daily-health': 'failed' } })
await Q(`SELECT public.data_jobs_watchdog($1::timestamptz)`, [T0])
const same = await Q(`SELECT body->>'body' body, (body ? 'data') has_data FROM net.calls ORDER BY id`)
const sameOk = same.length === 1 && same[0].has_data === true && same[0].body === 'daily-health: failed'
if (!sameOk) bad++
console.log(`  same phone  [fixture clock ${T0.slice(0, 16).replace('T', ' ')} UTC]\n    pushes sent: ${same.length}${same.length ? ` (${same[0].has_data ? 'the admin push, with data screen admin / tab datajobs' : 'the everyday push'}): ${same[0].body}` : ''}${sameOk ? '' : '\n      WANT exactly one admin push'}`)

console.log(bad ? `\nPREVIEW FAILED: ${bad} line(s) read wrongly (see above)` : '\nPreview ok: every text above is what the file produces.')
process.exit(bad ? 1 : 0)
