// 20261274 (the KTFF score check's codes in the daily-health vocabulary) against the 20261205 ... 20261253 chain on PGlite
// (PostgreSQL 18; prod is older). By hand (CPU-heavy: take the suite lock):  node scripts/test-ktff-scores-codes-sql.mjs
// RED-FIRST: every observation is taken BEFORE the file (today's database) and AFTER it, and both are printed.
// Evidence of: validator and renderer answers for the new item, what record_data_job_run stores when a daily-health run arrives
// before the apply (the "unlisted_check" marker) and after it, the watchdog line, the spec function's ACL, the file's own assertions.
// NOT evidence of: PG 17 renderings, pg_cron / pg_net (stubs), the workflow, the check script (scripts/check-ktff-scores.mjs --self).
import { readFileSync, readdirSync } from 'node:fs'
import { freshDb, asRole } from './migration-harness.mjs'
import { SEED, ADMIN, read, run, build } from './lib/daily-health-chain.mjs'
import { fileURLToPath } from 'node:url'
const VS = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')

const MIGDIR = fileURLToPath(new URL('../supabase/migrations/', import.meta.url))
const NEW = readdirSync(MIGDIR).find(f => /^\d+_daily_health_ktff_scores\.sql$/.test(f))
if (!NEW) throw new Error('daily_health_ktff_scores migration not found')
const strip = s => s.replace(/^NOTIFY pgrst.*$/m, '')

let fail = 0
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  ${ok ? '✓' : '✗'} ${name}: ${JSON.stringify(got)}${ok ? '' : `  WANT ${JSON.stringify(want)}`}`)
}
const sqlj = v => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`
const KT = [{ check: 'ktff_scores', code: 'ktff_score_missing', kind: 'ada' }]
const MARKER = [{ code: 'unlisted_check', kind: 'ada', check: 'setup' }]
const NOW = '2026-12-14 05:07:00+00'

const observe = async db => {
  const q = async sql => (await db.query(sql)).rows
  const o = {}
  o.valid = (await q(`SELECT public.data_job_checks_valid(${sqlj(KT)}) ok`))[0].ok
  o.validOldItem = (await q(`SELECT public.data_job_checks_valid(${sqlj([{ check: 'hotels', code: 'hotels_list_old', kind: 'ada' }])}) ok`))[0].ok
  o.validUnknownCode = (await q(`SELECT public.data_job_checks_valid(${sqlj([{ check: 'ktff_scores', code: 'ktff_score_gone', kind: 'ada' }])}) ok`))[0].ok
  o.text = (await q(`SELECT public.data_job_checks_text(${sqlj(KT)}, '${NOW}'::timestamptz, 300) t`))[0].t
  o.specChecksEndWithSetup = (await q(`SELECT (public.data_job_check_spec()->'checks'->>(jsonb_array_length(public.data_job_check_spec()->'checks') - 1)) s`))[0].s
  o.specHasKtff = (await q(`SELECT jsonb_exists(public.data_job_check_spec()->'checks', 'ktff_scores') a, jsonb_exists(public.data_job_check_spec()->'codes', 'ktff_score_missing') b, jsonb_exists(public.data_job_check_spec()->'codes', 'ktff_scores_could_not_run') c`))[0]
  o.labelRows = (await q(`SELECT string_agg(code || '=' || label, ' / ' ORDER BY code) s FROM data_job_check_labels WHERE code LIKE 'ktff%'`))[0].s
  o.labelItemRows = (await q(`SELECT count(*)::int n FROM data_job_check_labels WHERE label_item IS NOT NULL`))[0].n
  o.vocabEqual = (await q(`SELECT (SELECT count(*) FROM jsonb_object_keys(public.data_job_check_spec()->'codes'))::int = (SELECT count(*) FROM data_job_check_labels)::int ok`))[0].ok
  // a daily-health run arrives: what is stored
  await db.exec(`DELETE FROM data_job_runs WHERE error_class = 'probe'`)
  await asRole(db, 'service_role', null, `SELECT public.record_data_job_run('daily-health', 'failed', 'probe', NULL, 'github', NULL, ${sqlj(KT)})`)
  o.stored = (await q(`SELECT checks c FROM data_job_runs WHERE error_class = 'probe' ORDER BY id DESC LIMIT 1`))[0].c
  await db.exec(`DELETE FROM data_job_runs WHERE error_class = 'probe'`)
  // the watchdog line the admins read
  const tick = async () => { await db.exec(`DELETE FROM notifications; DELETE FROM push_log; DELETE FROM net.calls`); await db.exec(`SELECT public.data_jobs_watchdog(now())`) }
  await tick(); await tick()
  await db.exec(`DELETE FROM data_job_runs WHERE error_class = 'probe'`)
  await asRole(db, 'service_role', null, `SELECT public.record_data_job_run('daily-health', 'failed', 'probe', NULL, 'github', NULL, ${sqlj(KT)})`)
  await tick()
  o.watchdogLine = (await q(`SELECT l FROM notifications n, regexp_split_to_table(n.body, E'\\n') l WHERE n.user_id = '${ADMIN}' AND l LIKE 'daily-health%'`)).map(r => r.l)
  await db.exec(`DELETE FROM data_job_runs WHERE error_class = 'probe'`)
  // who can call the spec, with a positive control
  const msg = r => (r.ok ? 'ALLOWED' : r.msg.startsWith('permission denied') ? 'permission denied' : r.msg)
  const SP = `SELECT public.data_job_check_spec()`
  o.specExecute = { service_role: msg(await asRole(db, 'service_role', null, SP)), anon: msg(await asRole(db, 'anon', null, SP)), authenticated: msg(await asRole(db, 'authenticated', ADMIN, SP)) }
  return o
}

console.log('── BEFORE: the chain up to 20261253 (today)')
const before = await observe(await build(5))
console.log(JSON.stringify(before, null, 1))
const BEFORE_WANT = {
  valid: false, validOldItem: true, validUnknownCode: false, text: 'ADA: Unlisted check', specChecksEndWithSetup: 'setup',
  specHasKtff: { a: false, b: false, c: false }, labelRows: null, labelItemRows: 6, vocabEqual: true, stored: MARKER,
  watchdogLine: ['daily-health: failed · ADA: Unlisted check'],
  specExecute: { service_role: 'ALLOWED', anon: 'permission denied', authenticated: 'permission denied' },
}
for (const k of Object.keys(BEFORE_WANT)) t(`before ${k}`, before[k], BEFORE_WANT[k])

console.log('── AFTER: + ' + NEW + ' (its own assertions run inside the transaction)')
const db = await build(5)
const r = await run(db, strip(read(NEW)))
if (!r.ok) { console.log('  ✗ the migration refused: ' + r.msg); process.exit(1) }
const after = await observe(db)
console.log(JSON.stringify(after, null, 1))
const AFTER_WANT = {
  valid: true, validOldItem: true, validUnknownCode: false, text: 'ADA: KTFF: match without score 6 h+', specChecksEndWithSetup: 'setup',
  specHasKtff: { a: true, b: true, c: true }, labelRows: 'ktff_score_missing=KTFF: match without score 6 h+ / ktff_scores_could_not_run=KTFF scores: check could not run',
  labelItemRows: 6, vocabEqual: true, stored: [{ code: 'ktff_score_missing', kind: 'ada', check: 'ktff_scores' }],
  watchdogLine: ['daily-health: failed · ADA: KTFF: match without score 6 h+'],
  specExecute: { service_role: 'ALLOWED', anon: 'permission denied', authenticated: 'permission denied' },
}
for (const k of Object.keys(AFTER_WANT)) {
  const got = k === 'stored' ? after[k].map(x => ({ code: x.code, kind: x.kind, check: x.check })) : after[k]
  t(`after ${k}`, got, AFTER_WANT[k])
}

console.log('── re-run: the file is re-runnable (second apply, same state)')
const r2 = await run(db, strip(read(NEW)))
t('second apply', r2.ok, true)
t('label rows after second apply', (await db.query(`SELECT count(*)::int n FROM data_job_check_labels WHERE code LIKE 'ktff%'`)).rows[0].n, 2)

console.log('── red-first: mutants of the file must refuse (nothing applied)')
const MUT = [
  ['a label row dropped', ",\n  ('ktff_scores_could_not_run', 'KTFF scores: check could not run')", ''],
  ['the check key left out of the spec', '"watchdog","ktff_scores","setup"', '"watchdog","setup"'],
  ['a wrong label word', "'KTFF: match without score 6 h+'),\n  ('ktff_scores", "'KTFF: score missing'),\n  ('ktff_scores"],
  ['PUBLIC left able to execute the spec', 'REVOKE ALL ON FUNCTION public.data_job_check_spec() FROM PUBLIC, anon, authenticated;', 'GRANT EXECUTE ON FUNCTION public.data_job_check_spec() TO PUBLIC;'],
]
for (const [name, from, to] of MUT) {
  const src = strip(read(NEW))
  if (!src.includes(from)) { fail++; console.log(`  ✗ mutant anchor missing: ${name}`); continue }
  const m = await run(await build(5), src.replace(from, to))
  t(`mutant "${name}" refused`, m.ok, false)
  if (!m.ok) console.log(`      -> ${m.msg.slice(0, 110)}`)
}

console.log('── supabase/verify_schema.sql 1274 H token, evaluated as the file writes it')
{
  const x = VS.indexOf('    -- 1274-BEGIN'), y = VS.indexOf('    -- 1274-END', x + 1)
  if (x < 0 || y < x) throw new Error('verify_schema 1274 anchors missing')
  const tok = `SELECT ok FROM (SELECT ''::text m, ''::text label, false ok WHERE false\n${VS.slice(x, y)}) z`
  const oks = async d => (await d.query(tok)).rows.map(r => r.ok)
  t('token BEFORE the file: one row, false, no error', await oks(await build(5)), [false])
  t('token AFTER the file: one row, true', await oks(db), [true])
  const d2 = await build(5)
  await run(d2, strip(read(NEW)))
  await d2.exec(`UPDATE data_job_check_labels SET label = 'KTFF: score missing' WHERE code = 'ktff_score_missing'`)
  t('MUTANT label word changed after apply: token false', await oks(d2), [false])
}

if (fail) { console.error(`\n✗ ${fail} observation(s) wrong`); process.exit(1) }
console.log('\n✓ before/after observations all as expected')
