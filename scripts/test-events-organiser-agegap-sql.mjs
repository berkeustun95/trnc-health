// 20261303 (Events organiser: private photo uploads ask for 18+) and its undo 20261304 against the PGlite harness (PostgreSQL 18; prod is 17.6).
// Fixture: scripts/lib/events-organiser-fixture.mjs (fabricated accounts only: MINOR 16 y, NODOB no birth date, ADULT 30 y).
//
// THE QUESTION: with only 20261290 applied a minor / no-DOB account CAN add a private photo to a draft (shown red first below); after 20261303 it cannot,
// an adult can, read and delete are unchanged, owner / ACL / attributes are unchanged, a tampered live body or ACL refuses the file with nothing
// applied, the undo puts back exactly 20261290's body, and the verify_schema.sql pieces read right in every state.
// The hashes are not trusted from the files: every md5 is recomputed here by applying 20261290 (and then 20261303) and compared with the constants
// the two files carry. NOT evidence of: Storage / PostgREST on the real database, PG 17 renderings of pg_get_functiondef.
// Run by hand: node scripts/test-events-organiser-agegap-sql.mjs
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
import { FIXTURE, dir, SOC1, SOC2, P1, PC, MIG, UNDO, MINOR, NODOB, ADULT, U5 } from './lib/events-organiser-fixture.mjs'

const AGE = '20261303_events_organiser_agegap.sql', UNDO_AGE = '20261304_undo_events_organiser_agegap.sql'
let bad = 0, nOk = 0
const ok = (name, cond, detail = '') => { if (cond) nOk++; else bad++; console.log(`  ${cond ? 'ok ' : 'BAD'} ${name}${cond || !detail ? '' : `  -- ${detail}`}`) }
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }
const refused = (name, r, part) => ok(name, r.ok === false && String(r.msg).includes(part) && String(r.msg).includes('Nothing applied'), `got ${r.ok ? 'ok' : r.msg}`)
const SUB = { minor: MINOR, nodob: NODOB, adult: ADULT, u5: U5 }
const q = async (d, who, sql) => {
  await d.exec('RESET ROLE;')
  if (who === 'pg') await d.query("SELECT set_config('request.jwt.claims','',false)")
  else {
    await d.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: SUB[who], role: 'authenticated' })])
    await d.exec('SET ROLE authenticated;')
  }
  try { const r = await d.query(sql); return { ok: true, rows: r.rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}
const BASE = [SOC1, SOC2, P1, PC]
const fresh = async (...more) => {
  const d = await freshDb(FIXTURE)
  for (const f of [...BASE, MIG, ...more]) { const r = await applyFile(d, dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  return d
}
const mutant = (file, from, to, all = false) => {
  const sql = readFileSync(dir(file), 'utf8')
  if (!sql.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'agegap-')), file)
  writeFileSync(p, all ? sql.replaceAll(from, to) : sql.replace(from, to)); return p
}
const FN = 'public.event_submission_path_ok(text,text)'
const prosrc = async d => (await d.query(`SELECT prosrc FROM pg_proc WHERE oid = '${FN}'::regprocedure`)).rows[0].prosrc
const md5src = async d => (await d.query(`SELECT md5(prosrc) m FROM pg_proc WHERE oid = to_regprocedure('${FN}')`)).rows[0]?.m ?? '<absent>'
const attrs = async d => (await d.query(`SELECT concat_ws('|', prosecdef, provolatile, coalesce(proconfig::text,'<null>'), coalesce(proacl::text,'<null>'), pg_get_userbyid(proowner),
  prorettype::regtype::text, (SELECT lanname FROM pg_language WHERE oid = prolang), coalesce(obj_description(oid,'pg_proc'),'<null>'), pg_get_function_arguments(oid)) a FROM pg_proc WHERE oid = to_regprocedure('${FN}')`)).rows[0]?.a ?? '<absent>'
const ledger = async (d, f) => (await d.query(`SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${f}'`)).rows[0].n

const AGE_SQL = readFileSync(dir(AGE), 'utf8'), UNDO_SQL = readFileSync(dir(UNDO_AGE), 'utf8')
const constOf = (sql, name) => new RegExp(`${name} constant text := '([0-9a-f]{32})'`).exec(sql)?.[1]
const V_OLD = constOf(AGE_SQL, 'v_old'), V_NEW = constOf(AGE_SQL, 'v_new'), U_AGE = constOf(UNDO_SQL, 'v_age')

console.log('1. the hashes the files carry are the ones 20261290 / 20261303 really produce')
const d0 = await fresh()
const md5Old = await md5src(d0), srcOld = await prosrc(d0), attrOld = await attrs(d0)
eq('20261303 carries md5(prosrc) of the body 20261290 installs (recomputed by applying 20261290)', V_OLD, md5Old)
eq('verify_schema.sql carries the same old hash (the 20261304 row)', readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8').includes(`'${md5Old}'`), true)
eq('20261290 carries the SAME body text the hash was taken from (the function in the file, between its $f$ marks)',
  (() => { const s = readFileSync(dir(MIG), 'utf8'); const a = s.indexOf('CREATE OR REPLACE FUNCTION public.event_submission_path_ok'); const b = s.indexOf('$f$', a) + 3; const c = s.indexOf('\n$f$;', b); return s.slice(b, c + 1) })(), srcOld)

console.log('\n2. RED FIRST: with only 20261290 applied, a minor and an account with no birth date CAN add a private photo')
const seed = async d => {
  await q(d, 'pg', `UPDATE public.event_admin_settings SET write_mode = 'testers'`)
  await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${MINOR}'), ('${NODOB}'), ('${ADULT}')`)
  const ids = {}
  for (const w of ['minor', 'nodob', 'adult']) ids[w] = (await q(d, 'pg', `INSERT INTO public.event_submissions (author_id, kind, state, title) VALUES ('${SUB[w]}', 'new', 'draft', 'zz fixture draft') RETURNING id`)).rows[0].id
  return ids
}
const pathOk = async (d, w, ids, mode, n = 1) => { const r = await q(d, w, `SELECT public.event_submission_path_ok('${SUB[w]}/${ids[w]}/${n}.jpg', '${mode}') v`); return r.ok ? r.rows[0].v : `ERR ${r.msg}` }
const storageIns = (d, w, ids, n) => q(d, w, `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${SUB[w]}/${ids[w]}/${n}.jpg', '${SUB[w]}')`)
const idsOld = await seed(d0)
eq('before: the adult tester may add (positive control)', await pathOk(d0, 'adult', idsOld, 'insert'), true)
eq('before: the MINOR tester may add (this is the gap: red after the fix)', await pathOk(d0, 'minor', idsOld, 'insert'), true)
eq('before: the no-birth-date tester may add (the gap)', await pathOk(d0, 'nodob', idsOld, 'insert'), true)
ok('before: the real storage policy lets the minor insert the object (the gap, end to end)', (await storageIns(d0, 'minor', idsOld, 1)).ok === true)
const readDelBefore = {}
for (const w of ['minor', 'nodob', 'adult']) readDelBefore[w] = [await pathOk(d0, w, idsOld, 'read'), await pathOk(d0, w, idsOld, 'delete')]
eq('before: read and delete answers for minor / nodob / adult', readDelBefore, { minor: [true, true], nodob: [true, true], adult: [true, true] })

console.log('\n3. apply 20261303 (its own self-test runs inside): add is refused under 18 and with no birth date, allowed for an adult')
const d1 = await fresh()
const ids1 = await seed(d1)
const r1 = await applyFile(d1, dir(AGE))
ok('20261303 applies (pre-flight, body proof, 12-case self-test, rollback checks)', r1.ok === true, r1.msg)
eq('the ledger records it', await ledger(d1, AGE), 1)
eq('after: md5(prosrc) is the constant the file carries', await md5src(d1), V_NEW)
eq('after: the body is the old body plus exactly one condition on the insert branch',
  await prosrc(d1), srcOld.replace("    WHEN 'insert' THEN v_state IN", "    WHEN 'insert' THEN public.i_am_adult() AND v_state IN"))
eq('after: owner, ACL, attributes, comment, arguments unchanged', await attrs(d1), attrOld)
eq('after: the adult tester may add (positive control)', await pathOk(d1, 'adult', ids1, 'insert'), true)
eq('after: the MINOR tester is refused', await pathOk(d1, 'minor', ids1, 'insert'), false)
eq('after: the no-birth-date tester is refused', await pathOk(d1, 'nodob', ids1, 'insert'), false)
const ins = await storageIns(d1, 'minor', ids1, 1)
ok('after: the real storage policy refuses the minor insert (RLS error, nothing stored)', ins.ok === false && /row-level security/.test(ins.msg), JSON.stringify(ins))
ok('after: the real storage policy still lets the adult insert (positive control)', (await storageIns(d1, 'adult', ids1, 1)).ok === true)
eq('after: nothing of the minor was stored', (await q(d1, 'pg', `SELECT count(*)::int n FROM storage.objects WHERE owner = '${MINOR}'`)).rows[0].n, 0)
const readDelAfter = {}
for (const w of ['minor', 'nodob', 'adult']) readDelAfter[w] = [await pathOk(d1, w, ids1, 'read'), await pathOk(d1, w, ids1, 'delete')]
eq('after: read and delete answers are exactly what they were before, for the minor too', readDelAfter, readDelBefore)
await q(d1, 'pg', `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${MINOR}/${ids1.minor}/7.jpg', '${MINOR}')`)
eq('after: the minor can still delete its own draft photo through the real storage policy', (await q(d1, 'minor', `DELETE FROM storage.objects WHERE bucket_id='event-submissions' AND name='${MINOR}/${ids1.minor}/7.jpg' RETURNING 1`)).rows?.length, 1)
await q(d1, 'pg', `UPDATE public.profiles SET date_of_birth = (now() - interval '30 years')::date WHERE id = '${MINOR}'`)
eq('after: the same account, birth date changed back to an adult one: add allowed again', await pathOk(d1, 'minor', ids1, 'insert'), true)
await q(d1, 'pg', `UPDATE public.profiles SET date_of_birth = (now() - interval '16 years')::date WHERE id = '${MINOR}'`)
eq('after: an adult who is NOT a tester is still refused by the switch (age did not replace it)', await (async () => { await q(d1, 'pg', `DELETE FROM public.event_testers WHERE user_id = '${ADULT}'`); return pathOk(d1, 'adult', ids1, 'insert', 2) })(), false)
eq('after: ... and with the switch open for everyone (all) the adult is allowed, the minor still refused', await (async () => { await q(d1, 'pg', `UPDATE public.event_admin_settings SET write_mode = 'all'`); return [await pathOk(d1, 'adult', ids1, 'insert', 3), await pathOk(d1, 'minor', ids1, 'insert', 3)] })(), [true, false])
eq('after: a guest (anonymous claim) is still refused', (await (async () => {
  await d1.exec('RESET ROLE;'); await d1.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: ADULT, role: 'authenticated', is_anonymous: true })]); await d1.exec('SET ROLE authenticated;')
  try { return (await d1.query(`SELECT public.event_submission_path_ok('${ADULT}/${ids1.adult}/4.jpg', 'insert') v`)).rows[0].v } finally { await d1.exec('RESET ROLE;') }
})()), false)
eq('the self-test left no fabricated account behind (testers, accounts: only the fixture)', (await q(d1, 'pg', `SELECT count(*)::int n FROM auth.users WHERE email LIKE 'selftest-agegap-%'`)).rows[0].n, 0)
{ const r = await applyFile(d1, dir(AGE)); ok('a re-run on the already-applied database is safe (the body is its own)', r.ok === true, r.msg) }

console.log('\n4. the file refuses, nothing applied, when the live function is not what it was written against')
const refuseCase = async (name, mutate, part) => {
  const d = await fresh()
  await mutate(d)
  const before = [await md5src(d), await attrs(d), await ledger(d, AGE)]
  refused(name, await applyFile(d, dir(AGE)), part)
  eq(`  ...and nothing changed (body, attributes, ledger)`, [await md5src(d), await attrs(d), await ledger(d, AGE)], before)
}
await refuseCase('a tampered live body (one extra comment)', d => q(d, 'pg', `CREATE OR REPLACE FUNCTION ${FN.replace('(text,text)', '(p_name text, p_mode text)')} RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$ BEGIN RETURN true; END $f$`), 'live body')
await refuseCase('the body is 20261290 plus a space', async d => { const s = await prosrc(d); await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.event_submission_path_ok(p_name text, p_mode text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$${s} $f$`) }, 'live body')
await refuseCase('SECURITY INVOKER instead of DEFINER', d => q(d, 'pg', `ALTER FUNCTION ${FN} SECURITY INVOKER`), 'SECURITY DEFINER')
await refuseCase('VOLATILE instead of STABLE', d => q(d, 'pg', `ALTER FUNCTION ${FN} VOLATILE`), 'STABLE')
await refuseCase('another search_path', d => q(d, 'pg', `ALTER FUNCTION ${FN} SET search_path TO 'public'`), 'search_path')
await refuseCase('anon holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${FN} TO anon`), 'authenticated-only')
await refuseCase('PUBLIC holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${FN} TO PUBLIC`), 'authenticated-only')
await refuseCase('authenticated lost EXECUTE', d => q(d, 'pg', `REVOKE EXECUTE ON FUNCTION ${FN} FROM authenticated`), 'authenticated-only')
await refuseCase('20261290 is not in the ledger', d => q(d, 'pg', `DELETE FROM public.schema_migrations_applied WHERE filename = '${MIG}'`), 'not recorded')
await refuseCase('the function is missing', d => d.exec(`DROP POLICY event_submissions_insert ON storage.objects; DROP POLICY event_submissions_select ON storage.objects; DROP POLICY event_submissions_delete ON storage.objects; DROP FUNCTION ${FN}`), 'missing')
{
  const d = await fresh(); await seed(d)
  await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.i_am_adult() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$ SELECT true $f$`)
  const r = await applyFile(d, dir(AGE))
  ok('RED FIRST for the self-test: with an i_am_adult() that always says yes, the self-test notices (case 4) and the whole file is rolled back', r.ok === false && /AGEGAP_SELFTEST: case 4/.test(r.msg), r.msg)
  eq('  ...and the body is still 20261290\'s, no ledger row', [await md5src(d), await ledger(d, AGE)], [md5Old, 0])
}
{
  const d = await fresh()
  const r = await applyFile(d, mutant(AGE, "WHEN 'insert' THEN public.i_am_adult() AND v_state IN ('draft', 'needs_fix') AND (storage", "WHEN 'insert' THEN v_state IN ('draft', 'needs_fix') AND (storage"))
  ok('RED FIRST for the body proof: a file whose function lacks the age condition is stopped (by the proof, before the self-test)', r.ok === false && /AGEGAP: the installed body is not/.test(r.msg), r.msg)
}
{
  const d = await fresh()
  const r = await applyFile(d, mutant(AGE, '12 cases passed (add refused', '12 cases ok (add refused'))
  ok('control: an unrelated mutation (a NOTICE text) still applies, so the refusals above are the checks', r.ok === true, r.msg)
}
{
  const d = await fresh()
  const r = await applyFile(d, mutant(AGE, "v_young, uA), 'insert', false)", "v_young, uA), 'insert', true)"))
  ok('RED FIRST for the self-test table: expecting "allowed" for the minor makes the file refuse', r.ok === false && /AGEGAP_SELFTEST: case 4/.test(r.msg), r.msg)
}

console.log('\n5. the undo 20261304')
{
  const d = await fresh(AGE); const ids = await seed(d)
  eq('state 20261303: the minor is refused', await pathOk(d, 'minor', ids, 'insert'), false)
  const aAge = await attrs(d)
  const r = await applyFile(d, dir(UNDO_AGE))
  ok('the undo applies', r.ok === true, r.msg)
  eq('the undo\'s hash constant is the body 20261303 produced', U_AGE, V_NEW)
  eq('after the undo md5(prosrc) is 20261290\'s (recomputed from a database with only 20261290)', await md5src(d), md5Old)
  eq('after the undo the body text is 20261290\'s byte for byte', await prosrc(d), srcOld)
  eq('after the undo owner, ACL and attributes are unchanged', await attrs(d), aAge)
  eq('...and equal to the ones 20261290 had', await attrs(d), attrOld)
  eq('the ledger: 20261303 row gone, the undo recorded', [await ledger(d, AGE), await ledger(d, UNDO_AGE)], [0, 1])
  eq('after the undo the minor may add again (as before 20261303)', await pathOk(d, 'minor', ids, 'insert'), true)
  eq('and the adult may (positive control)', await pathOk(d, 'adult', ids, 'insert'), true)
  const r2 = await applyFile(d, dir(AGE)); ok('20261303 applies again after the undo', r2.ok === true, r2.msg)
  eq('...and the minor is refused again', await pathOk(d, 'minor', ids, 'insert'), false)
}
{
  const d = await fresh()
  refused('the undo refuses when 20261303 is not recorded', await applyFile(d, dir(UNDO_AGE)), 'not recorded')
  await q(d, 'pg', `INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${AGE}', 'x')`)
  const before = await md5src(d)
  refused('the undo refuses when the live body is 20261290\'s (already restored)', await applyFile(d, dir(UNDO_AGE)), 'live body')
  eq('  ...and the body and the ledger are untouched', [await md5src(d), await ledger(d, AGE), await ledger(d, UNDO_AGE)], [before, 1, 0])
}
{
  const d = await fresh(AGE)
  await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.event_submission_path_ok(p_name text, p_mode text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$ BEGIN RETURN false; END $f$`)
  const before = await md5src(d)
  refused('the undo refuses when the live body changed after 20261303 (a later change is never overwritten)', await applyFile(d, dir(UNDO_AGE)), 'live body')
  eq('  ...nothing changed', [await md5src(d), await ledger(d, AGE)], [before, 1])
}
{
  const d = await fresh(AGE); await q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${FN} TO anon`)
  refused('the undo refuses when anon holds EXECUTE', await applyFile(d, dir(UNDO_AGE)), 'authenticated-only')
}
{
  const d = await fresh(AGE)
  const r = await applyFile(d, mutant(UNDO_AGE, "'e9527fd317dfaab8a50c1689d3b11d2e'", "'00000000000000000000000000000000'"))
  ok('RED FIRST for the undo\'s own proof: a wrong target hash aborts the whole undo', r.ok === false && /UNDO_AGEGAP: the restored body does not hash/.test(r.msg), r.msg)
  eq('  ...and 20261303 is still in force', [await md5src(d), await ledger(d, AGE)], [V_NEW, 1])
}

console.log('\n6. verify_schema.sql rows (cut from the real file, run in the harness)')
const VERIFY = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
const TOK = cut('  -- 20261303-BEGIN', '  -- 20261303-END'), TOK_U = cut('  -- 20261304-BEGIN', '  -- 20261304-END'), FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
const rows = async (d, tok) => { const r = await q(d, 'pg', `SELECT status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${tok}\n) z`); return r.ok ? r.rows.map(x => x.status) : [`ERROR ${r.msg}`] }
const kept = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES
    ('H','20261290_events_organiser','x','OK'),('H','20261303_events_organiser_agegap','x','OK'),('H','20261304_undo_events_organiser_agegap','x','OK'))
    ${FILTER} ORDER BY r.migration`)).rows?.map(r => r.migration.slice(0, 8))
eq('the two pieces are in the real file and each is ONE `UNION ALL SELECT` row (one status each)', [TOK.match(/^  UNION ALL SELECT /gm)?.length, TOK_U.match(/^  UNION ALL SELECT /gm)?.length], [1, 1])
eq('RED: with only 20261290 the 20261303 row is false', await rows(d0, TOK), [false])
eq('with 20261303 applied it is true', await rows(d1, TOK), [true])
eq('the undo row is green while the undo is not recorded', await rows(d1, TOK_U), [true])
eq('RED: the row notices a body without the age condition (20261290\'s own body) even when 20261303 is recorded', await (async () => { const d = await fresh(AGE); await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.event_submission_path_ok(p_name text, p_mode text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$${srcOld}$f$`); return rows(d, TOK) })(), [false])
eq('RED: the row notices an age check on the read branch too (two mentions)', await (async () => { const d = await fresh(AGE); const s = (await prosrc(d)).replace("WHEN 'read'   THEN true", "WHEN 'read'   THEN public.i_am_adult()"); await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.event_submission_path_ok(p_name text, p_mode text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$${s}$f$`); return rows(d, TOK) })(), [false])
eq('RED: the row notices anon EXECUTE', await (async () => { const d = await fresh(AGE); await q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${FN} TO anon`); return rows(d, TOK) })(), [false])
eq('the filter keeps all three rows in state 20261290 + 20261303 (nothing undone)', await kept(d1), ['20261290', '20261303', '20261304'])
{
  const d = await fresh(AGE); await applyFile(d, dir(UNDO_AGE))
  eq('after the undo: the 20261303 row reads false on the 20261290 body, and the filter drops it', [await rows(d, TOK), await kept(d)], [[false], ['20261290', '20261304']])
  eq('after the undo: the undo row (end state) is true', await rows(d, TOK_U), [true])
  await q(d, 'pg', `ALTER FUNCTION ${FN} VOLATILE`)
  eq('RED: after the undo the end-state row notices a changed attribute', await rows(d, TOK_U), [false])
  const d2 = await fresh(AGE); await applyFile(d2, dir(UNDO_AGE)); await applyFile(d2, dir(AGE))
  eq('after the undo and a re-apply: the 20261303 row is true and required again', [await rows(d2, TOK), await kept(d2)], [[true], ['20261290', '20261303', '20261304']])
  const d3 = await fresh(AGE); await applyFile(d3, dir(UNDO_AGE))
  await q(d3, 'pg', `CREATE OR REPLACE FUNCTION public.event_submission_path_ok(p_name text, p_mode text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$ BEGIN RETURN false; END $f$`)
  eq('RED: after the undo the end-state row notices a body that is not 20261290\'s', await rows(d3, TOK_U), [false])
}
{
  const d = await fresh(AGE)
  await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${MIG}'; INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${UNDO}', 'x')`)
  eq('after 20261291 (undo of 20261290, not recorded): the 20261303 row is dropped by the filter (the function is gone there)', await kept(d), ['20261304'])
  eq('and the undo-agegap end-state row stays green when 20261290 is not recorded', await rows(d, TOK_U), [true])
}

console.log(`\n${nOk} passed, ${bad} failed`)
process.exit(bad ? 1 : 0)
