// Preview for 20261253_daily_health_item_names.sql: the REAL push texts the Data jobs alert will carry once a partner is named.
//   node scripts/migration-preview.mjs 20261253_daily_health_item_names.sql     (the dry run of supabase-migrate prints this)
// Everything below is FIXTURE data (two invented-in-the-fixture partner rows). No production data, no network: the chain
// 20261205 -> 20261210 -> 20261211 -> 20261218 -> 20261250 -> 20261253 is applied to a throwaway Supabase-shaped Postgres
// (PGlite, PostgreSQL 18; scripts/lib/daily-health-chain.mjs) and the REAL data_jobs_watchdog(p_now) renders each notice.
import { build, ADMIN } from '../lib/daily-health-chain.mjs'

const db = await build(5)
await db.exec(`INSERT INTO public.eatery_partners (slug, name, is_active) VALUES ('gated-partner', 'Gated Cafe', true), ('mention-cafe', 'Cafe @x https://evil.example/y', true), ('bidi-cafe', 'Blue' || chr(8238) || 'Moon' || chr(8232) || 'Grill', true)`)
const rows = async sql => (await db.query(sql)).rows
const at = ms => new Date(ms).toISOString()
let bad = 0
const reset = () => db.exec('DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls; DELETE FROM data_job_runs; DELETE FROM data_jobs_alert_state')
const failedRun = (when, checks) => db.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, error_class, source, checks) VALUES ('daily-health', '${at(when - 60e3)}', '${at(when)}', 'failed', 'x', 'github', '${JSON.stringify(checks)}'::jsonb)`)
const tick = async when => {
  await db.exec('DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls')
  await db.exec(`INSERT INTO data_job_runs (job_key, started_at, finished_at, outcome, source) SELECT key, '${at(when - 120e3)}', '${at(when - 60e3)}', 'ok', 'github' FROM data_jobs WHERE key <> 'daily-health'`)
  await db.exec(`DELETE FROM cron.job_run_details; INSERT INTO cron.job_run_details (jobid, status, start_time, end_time, return_message) SELECT jobid, 'succeeded', '${at(when - 120e3)}', '${at(when - 60e3)}', '1 row' FROM cron.job WHERE active`)
  await db.exec(`SELECT public.data_jobs_watchdog('${at(when)}'::timestamptz)`)
  return rows(`SELECT title, body FROM notifications WHERE user_id = '${ADMIN}' ORDER BY created_at, id`)
}
const T1 = Date.parse('2026-12-01T05:07:00Z')
const T2 = Date.parse('2026-12-02T05:07:00Z')
const menu = extra => [{ check: 'eatery_menu', code: 'eatery_menu_old', kind: 'ada', at: '2026-10-30', ...extra }]
const show = (when, label, got, want) => {
  console.log(`  ${label} (fixture clock ${at(when).slice(0, 16).replace('T', ' ')} UTC)`)
  if (want === null) {
    if (got.length) { bad++; console.log('    SENT SOMETHING, but this step must stay silent: preview failure') } else console.log('    (no notification: silent by design, the same set is not re-sent)')
    return
  }
  if (!got.length) { bad++; console.log('    NO NOTIFICATION: preview failure'); return }
  for (const n of got) {
    const ok = n.body === want
    if (!ok) bad++
    console.log(`    title: ${n.title}\n    body : ${n.body}   [${[...n.body].length} chars]${ok ? '' : `   WANT body ${want}`}`)
  }
}
const scenario = async (name, steps) => { console.log(`\n${name}`); await reset(); for (const s of steps) { await s[1](); show(s[0], s[2], await tick(s[0]), s[3]) } }

console.log('FIXTURES ONLY. No production data, no network. Rendered by data_jobs_watchdog() from supabase/migrations/20261253_daily_health_item_names.sql')
console.log('in PGlite (PostgreSQL 18). Fixture partners: five active, one inactive. One fixture admin. Titles and bodies exactly as stored.')

await scenario('a. an ACTIVE partner whose menu is old: the push names it', [
  [T1, () => failedRun(T1 - 5 * 60e3, menu({ item: 'bidda-badadez' })), 'first alert', 'daily-health: failed · ADA: Eatery: Bidda Badadez menu 32 days old'],
  [T2, () => failedRun(T2 - 5 * 60e3, menu({ item: 'bidda-badadez' })), 'the next day, same partner and same set: nothing is re-sent (the first alert already named it)', null]])

await scenario('b. an INACTIVE partner (not live in the app): the generic text, no name', [
  [T1, () => failedRun(T1 - 5 * 60e3, menu({ item: 'shut-partner' })), 'first alert', 'daily-health: failed · ADA: Eatery: menu check overdue']])

await scenario('c. no item sent (an old recorder): the generic text, exactly as today', [
  [T1, () => failedRun(T1 - 5 * 60e3, menu({})), 'first alert', 'daily-health: failed · ADA: Eatery: menu check overdue']])

await scenario('d. the list gains the item while still red: one "changed" notice (the accepted cost of the first day)', [
  [T1 - 3600e3, () => failedRun(T1 - 3600e3 - 5 * 60e3, menu({})), 'before: no item', 'daily-health: failed · ADA: Eatery: menu check overdue'],
  [T1, () => failedRun(T1 - 5 * 60e3, menu({ item: 'bidda-badadez' })), 'after: the item is named', 'daily-health: changed · ADA: Eatery: Bidda Badadez menu 32 days old']])

await scenario('e. an ACTIVE partner whose app gate is not yet in the production OTA: daily-health sends NO item for it, so no name is printed', [
  [T1, () => failedRun(T1 - 5 * 60e3, menu({})), 'first alert (the payload carries no item; the partner row Gated Cafe is active, and the database cannot see the app gate)', 'daily-health: failed · ADA: Eatery: menu check overdue']])

await scenario('f. a name with a mention and a URL: the push shows the stripped name (no @, no ://, no dots)', [
  [T1, () => failedRun(T1 - 5 * 60e3, menu({ item: 'mention-cafe' })), 'first alert', 'daily-health: failed · ADA: Eatery: Cafe x https evil example y menu 32 days old']])

await scenario('g. a direction-change and a line-separator character in the name: stripped to spaces', [
  [T1, () => failedRun(T1 - 5 * 60e3, menu({ item: 'bidi-cafe' })), 'first alert', 'daily-health: failed · ADA: Eatery: Blue Moon Grill menu 32 days old']])

console.log(bad ? `\nPREVIEW FAILED: ${bad} scenario(s) behaved wrongly (see above)` : '\nPreview ok: all 7 scenarios behaved as shown.')
process.exit(bad ? 1 : 0)
