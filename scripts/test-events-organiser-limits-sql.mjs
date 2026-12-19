// 20261308 (Events organiser: the monthly-limits switch, the own-allowance read, the Turkish + English fix note) and its undo 20261309
// against the PGlite harness (PostgreSQL 18; prod is 17.6). Fixture: scripts/lib/events-organiser-fixture.mjs (fabricated accounts only).
//
// THE QUESTION: with only 20261290 + 20261303 applied a send past the monthly number is refused and an "other" fix item needs no TR / EN note (shown red
// first below); after 20261308 the switch lifts every limit and only the limit (stored numbers kept, the daily brake still there), the account allowance
// is readable by its owner only, the fix note contract holds; the file refuses, nothing applied, when a live body or attribute is not what it was written
// against; the undo restores 20261290's bodies byte for byte; and the verify_schema.sql pieces read right in every state.
// The hashes are not trusted from the files: every md5 is recomputed here by applying 20261290 (and then 20261308) and compared with the constants the
// files carry. NOT evidence of: PostgREST / the app, PG 17 renderings of pg_get_functiondef.
// Run by hand: node scripts/test-events-organiser-limits-sql.mjs
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
import { FIXTURE, dir, SOC1, SOC2, P1, PC, MIG, UNDO, CUST, ADMIN, U5, U6, U7 } from './lib/events-organiser-fixture.mjs'

const AGE = '20261303_events_organiser_agegap.sql'
const LIM = '20261308_events_organiser_limits.sql', UNDO_LIM = '20261309_undo_events_organiser_limits.sql'
let bad = 0, nOk = 0
const ok = (name, cond, detail = '') => { if (cond) nOk++; else bad++; console.log(`  ${cond ? 'ok ' : 'BAD'} ${name}${cond || !detail ? '' : `  -- ${detail}`}`) }
const stable = v => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v
const eq = (name, got, want) => ok(name, JSON.stringify(stable(got)) === JSON.stringify(stable(want)), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }
const refused = (name, r, part) => ok(name, r.ok === false && String(r.msg).includes(part) && String(r.msg).includes('Nothing applied'), `got ${r.ok ? 'ok' : r.msg}`)
const SUB = { cust: CUST, admin: ADMIN, u5: U5, u6: U6, u7: U7, guestu5: U5, guestadmin: ADMIN, guestu6: U6 }
const q = async (d, who, sql) => {
  await d.exec('RESET ROLE;')
  if (who === 'pg') await d.query("SELECT set_config('request.jwt.claims','',false)")
  else {
    const claims = who === 'anon' ? '' : JSON.stringify({ sub: SUB[who], role: 'authenticated', ...(who.startsWith('guest') ? { is_anonymous: true } : {}) })
    await d.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
    await d.exec(`SET ROLE ${who === 'anon' ? 'anon' : 'authenticated'};`)
  }
  try { const r = await d.query(sql); return { ok: true, rows: r.rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}
const one = async (d, who, sql) => { const r = await q(d, who, sql); return r.ok ? Object.values(r.rows[0] ?? {})[0] : `ERR ${r.msg}` }
const rpc = async (d, who, call) => { const r = await q(d, who, `SELECT ${call} AS v`); return r.ok ? r.rows[0].v : { err: r.msg } }
const BASE = [SOC1, SOC2, P1, PC]
const fresh = async (...more) => {
  const d = await freshDb(FIXTURE)
  for (const f of [...BASE, MIG, AGE, ...more]) { const r = await applyFile(d, dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  return d
}
const mutant = (file, from, to) => {
  const sql = readFileSync(dir(file), 'utf8')
  if (!sql.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'limits-')), file)
  writeFileSync(p, sql.replace(from, to)); return p
}
const sq = s => String(s).replace(/'/g, "''")
const EA = 'private.event_allowance(uuid,uuid)', RF = 'public.request_event_fix(uuid,jsonb,integer)'
const prosrc = async (d, fn) => (await d.query(`SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('${fn}')`)).rows[0]?.prosrc ?? '<absent>'
const md5of = async (d, fn) => (await d.query(`SELECT md5(prosrc) m FROM pg_proc WHERE oid = to_regprocedure('${fn}')`)).rows[0]?.m ?? '<absent>'
const attrs = async (d, fn) => (await d.query(`SELECT concat_ws('|', prosecdef, provolatile, coalesce(proconfig::text,'<null>'), coalesce(proacl::text,'<null>'), pg_get_userbyid(proowner),
  prorettype::regtype::text, (SELECT lanname FROM pg_language WHERE oid = prolang), coalesce(obj_description(oid,'pg_proc'),'<null>'), pg_get_function_arguments(oid)) a FROM pg_proc WHERE oid = to_regprocedure('${fn}')`)).rows[0]?.a ?? '<absent>'
const ledger = async (d, f) => (await d.query(`SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${f}'`)).rows[0].n
const hasCol = async d => (await d.query(`SELECT count(*)::int n FROM pg_attribute WHERE attrelid = 'public.event_admin_settings'::regclass AND attname = 'limits_off' AND NOT attisdropped`)).rows[0].n === 1
const tableComment = async d => (await d.query(`SELECT obj_description('public.event_admin_settings'::regclass, 'pg_class') c`)).rows[0].c
const nFn = async (d, name) => (await d.query(`SELECT count(*)::int n FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '${name}'`)).rows[0].n

const LIM_SQL = readFileSync(dir(LIM), 'utf8'), UNDO_SQL = readFileSync(dir(UNDO_LIM), 'utf8')
const constOf = (sql, name) => new RegExp(`${name} constant text := '([0-9a-f]{32})'`).exec(sql)?.[1]
const EA_OLD = constOf(LIM_SQL, 'v_ea_old'), EA_NEW = constOf(LIM_SQL, 'v_ea_new'), RF_OLD = constOf(LIM_SQL, 'v_rf_old'), RF_NEW = constOf(LIM_SQL, 'v_rf_new')
const SL_NEW = constOf(LIM_SQL, 'v_sl_new'), MA_NEW = constOf(LIM_SQL, 'v_ma_new')
const U_EA = constOf(UNDO_SQL, 'v_ea_new'), U_RF = constOf(UNDO_SQL, 'v_rf_new')
const VERIFY = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')

// the edits, typed here independently of the file
const EA_ADD = `  -- every monthly limit off while the switch is on: the number is dropped, used is still counted\n  IF coalesce((SELECT s.limits_off FROM public.event_admin_settings s WHERE s.id), false) THEN lim := NULL; END IF;\n`
const expectEa = old => { if (!old.endsWith('  END IF;\nEND\n')) throw new Error('shape'); return old.slice(0, -'END\n'.length) + EA_ADD + 'END\n' }
const RF_CHECK = `    -- note_tr / note_en: optional JSON strings of at most 300 characters; for field 'other' both are required and not blank
    IF (v_item ? 'note_tr' AND jsonb_typeof(v_item -> 'note_tr') IS DISTINCT FROM 'string')
       OR (v_item ? 'note_en' AND jsonb_typeof(v_item -> 'note_en') IS DISTINCT FROM 'string')
       OR char_length(coalesce(v_item ->> 'note_tr', '')) > 300 OR char_length(coalesce(v_item ->> 'note_en', '')) > 300
       OR (v_field = 'other' AND (nullif(btrim(coalesce(v_item ->> 'note_tr', ''), E' \\t\\r\\n'), '') IS NULL OR nullif(btrim(coalesce(v_item ->> 'note_en', ''), E' \\t\\r\\n'), '') IS NULL)) THEN
      RAISE EXCEPTION 'BAD_ITEMS';
    END IF;\n`
const expectRf = old => {
  const a = `      RAISE EXCEPTION 'BAD_ITEMS';\n    END IF;\n    v_out := v_out ||`
  const b = `'note', nullif(v_item ->> 'note', ''),\n                                                           'before_hash'`
  const c = `WHERE i ->> 'note' IS NOT NULL LIMIT 1)));`
  for (const x of [a, b, c]) if (old.split(x).length !== 2) throw new Error('anchor ' + x)
  return old.replace(a, `      RAISE EXCEPTION 'BAD_ITEMS';\n    END IF;\n${RF_CHECK}    v_out := v_out ||`)
    .replace(b, `'note', nullif(v_item ->> 'note', ''),\n                                                           'note_tr', nullif(v_item ->> 'note_tr', ''), 'note_en', nullif(v_item ->> 'note_en', ''),\n                                                           'before_hash'`)
    .replace(c, `WHERE i ->> 'note' IS NOT NULL LIMIT 1),\n                               'note_tr', (SELECT i ->> 'note_tr' FROM jsonb_array_elements(v_out) i WHERE i ->> 'field' = 'other' LIMIT 1),\n                               'note_en', (SELECT i ->> 'note_en' FROM jsonb_array_elements(v_out) i WHERE i ->> 'field' = 'other' LIMIT 1)));`)
}

// ─── shared scenario helpers ─────────────────────────────────────────────────────────────────────────
let pn = 0
const mkPlace = async (d, name) => (await q(d, 'pg', `INSERT INTO public.places (name, category, status, latitude, longitude) VALUES ('${name} ${++pn}', 'cafe', 'active', 35.1, 33.4) RETURNING id`)).rows[0].id
const photo = async (d, uid, sub) => {
  const path = `${uid}/${sub}/0.jpg`
  await q(d, 'pg', `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${path}', '${uid}')`)
  return path
}
const FULL = { title: 'Fixture night', category: 'music', venue_name: 'Fixture hall', latitude: 35.1, longitude: 33.4, is_free: true, organizer_name: 'Org Person' }
const draft = (d, who, extra = {}) => rpc(d, who, `public.save_event_draft(NULL, '${sq(JSON.stringify({ ...FULL, start_date: new Date(Date.now() + 5 * 864e5).toISOString(), ...extra }))}'::jsonb)`)
const send = async (d, who, extra = {}) => {
  const id = await draft(d, who, extra)
  const path = await photo(d, SUB[who], id)
  await rpc(d, who, `public.save_event_draft('${id}', '${sq(JSON.stringify({ photos: [path] }))}'::jsonb)`)
  const r = await rpc(d, who, `public.submit_event('${id}')`)
  return { id, r }
}
const ver = (d, id) => one(d, 'pg', `SELECT version FROM public.event_submissions WHERE id='${id}'`)
const setS = (d, set) => q(d, 'pg', `UPDATE public.event_admin_settings SET ${set}`)
const myPlaces = (d, who) => rpc(d, who, `public.my_places()`)
const adminSettings = d => rpc(d, 'admin', `public.admin_event_settings()`)

// a database in the state "20261290 + 20261303, a linked place with a stored number of 1, one send each": returns the ids
const scenario = async d => {
  await setS(d, `write_mode = 'all', default_monthly = 1, daily_brake = 50`)
  const placeA = await mkPlace(d, 'Linked venue')
  await rpc(d, 'admin', `public.admin_link_place('${placeA}', '${U5}')`)
  await rpc(d, 'admin', `public.set_place_terms('${placeA}', false, 1, false)`)
  const s5 = await send(d, 'u5', { place_id: placeA, venue_name: null, latitude: null, longitude: null })
  const s6 = await send(d, 'u6')
  return { placeA, s5, s6 }
}

console.log('1. the hashes the files carry are the ones 20261290 / 20261308 really produce')
const d0 = await fresh()
const eaOld = await prosrc(d0, EA), rfOld = await prosrc(d0, RF), attrEaOld = await attrs(d0, EA), attrRfOld = await attrs(d0, RF), commentOld = await tableComment(d0)
eq('20261308 carries md5(prosrc) of private.event_allowance as 20261290 installs it (recomputed)', EA_OLD, await md5of(d0, EA))
eq('20261308 carries md5(prosrc) of public.request_event_fix as 20261290 installs it (recomputed)', RF_OLD, await md5of(d0, RF))
eq('the undo carries 20261308\'s two new hashes', [U_EA, U_RF], [EA_NEW, RF_NEW])
const cutBody = head => { const s = readFileSync(dir(MIG), 'utf8'); const a = s.indexOf(head); const b = s.indexOf('AS $f$', a) + 6; const c = s.indexOf('\n$f$;', b); return s.slice(b, c + 1) }
eq('20261290 carries the SAME event_allowance text the hash was taken from', cutBody('CREATE OR REPLACE FUNCTION private.event_allowance('), eaOld)
eq('20261290 carries the SAME request_event_fix text the hash was taken from', cutBody('CREATE OR REPLACE FUNCTION public.request_event_fix('), rfOld)
ok('verify_schema.sql carries the new and old hashes (the 20261308 / 20261309 tokens)', [EA_NEW, RF_NEW, EA_OLD, RF_OLD].every(h => VERIFY.includes(`'${h}'`)))

console.log('\n2. RED FIRST: with only 20261290 + 20261303 the limit holds, the switch / read do not exist, an "other" item needs no TR / EN note')
{
  const d = d0
  await setS(d, `write_mode = 'all', default_monthly = 1, daily_brake = 50`)
  const first = await send(d, 'u6'); const second = await send(d, 'u6')
  eq('before: the second send past the limit of 1 is refused', [first.r.ok, second.r.ok, second.r.code], [true, false, 'LIMIT_REACHED'])
  eq('before: the switch RPC and the allowance read do not exist', [await nFn(d, 'set_event_limits_off'), await nFn(d, 'my_event_allowance'), await hasCol(d)], [0, 0, false])
  const s = await send(d, 'u7')
  const fx = await rpc(d, 'admin', `public.request_event_fix('${s.id}', '[{"field":"other","reason_key":"other","note":"see about"}]'::jsonb, ${await ver(d, s.id)})`)
  eq('before: an "other" item with only the old note is accepted (the gap the new contract closes)', [fx.err, fx.kind], [undefined, 'fix'])
}

console.log('\n3. apply 20261308 on a database with real state (its own 16-case self-test runs inside)')
const d1 = await fresh()
const sc = await scenario(d1)
const pBefore = await myPlaces(d1, 'u5'), setBefore = await adminSettings(d1)
const termsRowBefore = (await q(d1, 'pg', `SELECT place_id, is_partner, monthly_limit FROM public.place_event_terms ORDER BY place_id`)).rows
const defBefore = await one(d1, 'pg', `SELECT default_monthly FROM public.event_admin_settings`)
eq('the scenario landed before the file: the linked account sees its place with limit 1, used 1', pBefore.map(p => [p.limit, p.used]), [[1, 1]])
const r1 = await applyFile(d1, dir(LIM))
ok('20261308 applies (pre-flight, body proof, self-test, rollback checks)', r1.ok === true, r1.msg)
eq('the ledger records it', await ledger(d1, LIM), 1)
eq('after: md5(prosrc) of both bodies are the constants the file carries', [await md5of(d1, EA), await md5of(d1, RF)], [EA_NEW, RF_NEW])
eq('after: event_allowance = 20261290\'s body + exactly the one statement (typed here, not read from the file)', await prosrc(d1, EA), expectEa(eaOld))
eq('after: request_event_fix = 20261290\'s body + exactly the note_tr / note_en edits (typed here)', await prosrc(d1, RF), expectRf(rfOld))
eq('after: md5(prosrc) of set_event_limits_off and my_event_allowance are the constants the file carries (recomputed)', [await md5of(d1, 'public.set_event_limits_off(boolean)'), await md5of(d1, 'public.my_event_allowance()')], [SL_NEW, MA_NEW])
eq('after: owner, ACL, attributes, comment, arguments of both replaced functions unchanged', [await attrs(d1, EA), await attrs(d1, RF)], [attrEaOld, attrRfOld])
eq('after: the table comment names the switch neutrally and keeps 20261290\'s text', (await tableComment(d1)).startsWith(commentOld) && /limits_off true = every monthly limit off/.test(await tableComment(d1)), true)
eq('after: the column is boolean NOT NULL DEFAULT false and the one settings row reads false', [(await q(d1, 'pg', `SELECT format_type(a.atttypid, a.atttypmod) t, a.attnotnull n, pg_get_expr(d.adbin, d.adrelid) dflt FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = 'public.event_admin_settings'::regclass AND a.attname = 'limits_off'`)).rows[0],
  await one(d1, 'pg', `SELECT limits_off FROM public.event_admin_settings`)], [{ t: 'boolean', n: true, dflt: 'false' }, false])
eq('after: set_event_admin_settings is still exactly one function, the 5-argument one; no overload of the three touched names',
  [await nFn(d1, 'set_event_admin_settings'), (await d1.query(`SELECT to_regprocedure('public.set_event_admin_settings(text,text,integer,integer,text[])') IS NOT NULL ok`)).rows[0].ok, await nFn(d1, 'request_event_fix'), await nFn(d1, 'set_event_limits_off'), await nFn(d1, 'my_event_allowance')], [1, true, 1, 1, 1])
eq('after: the new functions: no PUBLIC / anon EXECUTE, authenticated yes (catalog read)', (await q(d1, 'pg', `SELECT p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth,
    EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) pub FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('my_event_allowance', 'set_event_limits_off') ORDER BY 1`)).rows,
  [{ proname: 'my_event_allowance', anon: false, auth: true, pub: false }, { proname: 'set_event_limits_off', anon: false, auth: true, pub: false }])
eq('after: private.event_allowance is still callable by nobody (positive control: the owner can)', (await q(d1, 'pg', `SELECT has_function_privilege('anon', '${EA}', 'EXECUTE') a, has_function_privilege('authenticated', '${EA}', 'EXECUTE') b, has_function_privilege('service_role', '${EA}', 'EXECUTE') c, has_function_privilege('postgres', '${EA}', 'EXECUTE') d`)).rows[0], { a: false, b: false, c: false, d: true })
{ const r = await applyFile(d1, dir(LIM)); ok('a re-run on the already-applied database is safe (the bodies are its own)', r.ok === true, r.msg) }
eq('the self-test left no fabricated account or log row behind', [(await q(d1, 'pg', `SELECT count(*)::int n FROM auth.users WHERE email LIKE 'selftest-limits-%'`)).rows[0].n, (await q(d1, 'pg', `SELECT count(*)::int n FROM public.event_review_log WHERE action = 'limits_off'`)).rows[0].n], [0, 0])

console.log('\n4. the switch: default OFF changes nothing; ON lifts every limit and only the limit; OFF puts every number back')
{
  const d = d1
  eq('switch OFF (default): my_places for the linked account is exactly what it was before the file', await myPlaces(d, 'u5'), pBefore)
  const setNow = await adminSettings(d)
  eq('switch OFF: admin_event_settings equals the old answer plus settings.limits_off = false (no body change, proved by the key appearing)',
    [setNow.settings, setNow.terms, setNow.testers], [{ ...setBefore.settings, limits_off: false }, setBefore.terms, setBefore.testers])
  const o5 = await send(d, 'u5', { place_id: sc.placeA, venue_name: null, latitude: null, longitude: null }), o6 = await send(d, 'u6')
  eq('switch OFF: a send past the stored limit is refused for the linked place and for the unlinked account', [o5.r.code, o5.r.used, o5.r.limit, o6.r.code, o6.r.used, o6.r.limit], ['LIMIT_REACHED', 1, 1, 'LIMIT_REACHED', 1, 1])
  // who may flip it
  const before = await one(d, 'pg', `SELECT limits_off FROM public.event_admin_settings`)
  for (const [w, part] of [['u5', 'ADMIN_ONLY'], ['u7', 'ADMIN_ONLY'], ['guestadmin', 'ADMIN_ONLY'], ['guestu5', 'ADMIN_ONLY'], ['anon', 'permission denied']]) {
    const r = await q(d, w, `SELECT public.set_event_limits_off(true)`)
    ok(`${w}: cannot switch the limits off (${part})`, r.ok === false && r.msg.includes(part), JSON.stringify(r))
  }
  eq('...and nothing changed', await one(d, 'pg', `SELECT limits_off FROM public.event_admin_settings`), before)
  const bad1 = await q(d, 'admin', `SELECT public.set_event_limits_off(NULL)`)
  ok('admin with NULL: BAD_FIELDS, nothing changed', bad1.ok === false && bad1.msg.includes('BAD_FIELDS') && (await one(d, 'pg', `SELECT limits_off FROM public.event_admin_settings`)) === before, JSON.stringify(bad1))
  ok('customer cannot read the settings table or the column (no client grant)', (await q(d, 'u5', `SELECT limits_off FROM public.event_admin_settings`)).ok === false && (await q(d, 'anon', `SELECT limits_off FROM public.event_admin_settings`)).ok === false)
  const ctrl = await q(d, 'admin', `SELECT public.set_event_limits_off(true) AS v`)
  eq('POSITIVE CONTROL: the admin switches the limits off, one call, and gets {limits_off: true}', ctrl.ok ? ctrl.rows[0].v : ctrl.msg, { limits_off: true })
  eq('...the log row names the admin, on / was', (await q(d, 'pg', `SELECT actor, detail, event_id IS NULL AND submission_id IS NULL AS bare FROM public.event_review_log WHERE action = 'limits_off'`)).rows, [{ actor: ADMIN, detail: { on: true, was: false }, bare: true }])
  eq('switch ON: the stored numbers are untouched (default_monthly, the place\'s own number, its partner flag)', [await one(d, 'pg', `SELECT default_monthly FROM public.event_admin_settings`), (await q(d, 'pg', `SELECT place_id, is_partner, monthly_limit FROM public.place_event_terms ORDER BY place_id`)).rows], [defBefore, termsRowBefore])
  eq('switch ON: my_places answers left = null, limit = null, used counted (1)', (await myPlaces(d, 'u5')).map(p => [p.left, p.limit, p.used]), [[null, null, 1]])
  const on = await adminSettings(d)
  eq('switch ON: admin_event_settings shows settings.limits_off = true AND still the stored per-place number with used', [on.settings.limits_off, on.terms.map(t => [t.monthly_limit, t.used])], [true, [[1, 1]]])
  const a5 = await send(d, 'u5', { place_id: sc.placeA, venue_name: null, latitude: null, longitude: null }), a6 = await send(d, 'u6')
  eq('switch ON: a send past the old limit succeeds for the linked place (limit null in the answer)', [a5.r.ok, a5.r.used, a5.r.limit], [true, 2, null])
  eq('switch ON: ... and for the account with no place', [a6.r.ok, a6.r.used, a6.r.limit], [true, 2, null])
  await setS(d, `daily_brake = 2`)
  const br = await send(d, 'u6')
  eq('switch ON: the DAILY BRAKE still refuses (two sent today, brake 2)', [br.r.ok, br.r.code], [false, 'DAILY_BRAKE'])
  await setS(d, `daily_brake = 50`)
  const br2 = await rpc(d, 'u6', `public.submit_event('${br.id}')`)
  eq('POSITIVE CONTROL for the brake: raise it and the same draft goes through (the refusal was the brake, not the switch)', [br2.ok, br2.used], [true, 3])
  const off = await q(d, 'admin', `SELECT public.set_event_limits_off(false) AS v`)
  eq('the admin switches them back on: {limits_off: false}', off.ok ? off.rows[0].v : off.msg, { limits_off: false })
  eq('switch OFF again: my_places is the stored number again, with the new used (2): left 0 of 1', (await myPlaces(d, 'u5')).map(p => [p.left, p.limit, p.used]), [[0, 1, 2]])
  const off2 = await adminSettings(d)
  eq('switch OFF again: admin terms show the same stored number and used 2; limits_off false', [off2.terms.map(t => [t.monthly_limit, t.used]), off2.settings.limits_off], [[[1, 2]], false])
  eq('the stored numbers are exactly what they were before the whole cycle', [await one(d, 'pg', `SELECT default_monthly FROM public.event_admin_settings`), (await q(d, 'pg', `SELECT place_id, is_partner, monthly_limit FROM public.place_event_terms ORDER BY place_id`)).rows], [defBefore, termsRowBefore])
  const z6 = await send(d, 'u6')
  eq('switch OFF again: a further send is refused again (limit 1, used 3)', [z6.r.ok, z6.r.code], [false, 'LIMIT_REACHED'])
  eq('two switch calls = two log rows by the admin (on / was)', (await q(d, 'pg', `SELECT detail FROM public.event_review_log WHERE action = 'limits_off' AND actor = '${ADMIN}' ORDER BY id`)).rows.map(r => r.detail), [{ on: true, was: false }, { on: false, was: true }])
  // set_event_admin_settings keeps working
  const ses = await q(d, 'admin', `SELECT public.set_event_admin_settings(p_daily_brake => 7)`)
  ok('set_event_admin_settings: the named-argument call still works (no overload to confuse it)', ses.ok === true, JSON.stringify(ses))
  eq('...and it did not touch the switch', [await one(d, 'pg', `SELECT daily_brake FROM public.event_admin_settings`), await one(d, 'pg', `SELECT limits_off FROM public.event_admin_settings`)], [7, false])
  ok('set_event_admin_settings: the all-NULL positional call still works', (await q(d, 'admin', `SELECT public.set_event_admin_settings(NULL, NULL, NULL, NULL, NULL)`)).ok === true)
  ok('set_event_admin_settings: a customer is still refused', (await q(d, 'u5', `SELECT public.set_event_admin_settings(p_daily_brake => 9)`)).ok === false)
}

console.log('\n5. my_event_allowance: the account\'s own allowance with no place')
{
  const d = await fresh(LIM)
  await setS(d, `write_mode = 'all', default_monthly = 2, daily_brake = 50`)
  const placeA = await mkPlace(d, 'Own place')
  await rpc(d, 'admin', `public.admin_link_place('${placeA}', '${U5}')`)
  const read = async w => { const r = await rpc(d, w, `public.my_event_allowance()`); return r?.err ?? r }
  eq('a new account with no sends: left 2, limit 2, used 0', await read('u6'), { left: 2, limit: 2, used: 0 })
  await send(d, 'u6')
  eq('after one send: left 1, limit 2, used 1', await read('u6'), { left: 1, limit: 2, used: 1 })
  eq('another account\'s sends do not move it (u7 sends two; u6 still used 1)', (await (async () => { await send(d, 'u7'); await send(d, 'u7'); return read('u6') })()), { left: 1, limit: 2, used: 1 })
  eq('POSITIVE CONTROL: the other account does read its own numbers (used 2)', await read('u7'), { left: 0, limit: 2, used: 2 })
  await send(d, 'u5', { place_id: placeA, venue_name: null, latitude: null, longitude: null })
  eq('a send for a linked place does not count in the owner\'s no-place allowance (used 0 although the place used 1)', [await read('u5'), (await myPlaces(d, 'u5')).map(p => p.used)], [{ left: 2, limit: 2, used: 0 }, [1]])
  await send(d, 'u6')
  eq('at the limit: left 0 (never negative), used 2', await read('u6'), { left: 0, limit: 2, used: 2 })
  await send(d, 'u6').then(async x => { eq('...and the third send is refused (the formula matches the gate)', x.r.code, 'LIMIT_REACHED') })
  eq('the same answer as the my_places formula: left = greatest(limit - used, 0)', (await read('u6')).left, 0)
  eq('guest claim: AUTH_REQUIRED', (await q(d, 'guestu6', `SELECT public.my_event_allowance()`)).msg?.includes('AUTH_REQUIRED'), true)
  const an = await q(d, 'anon', `SELECT public.my_event_allowance()`)
  ok('anon: no EXECUTE (permission denied)', an.ok === false && /permission denied/.test(an.msg), JSON.stringify(an))
  await d.query(`SELECT set_config('request.jwt.claims', '', false)`)
  await d.exec('SET ROLE authenticated;')
  const noSess = await d.query(`SELECT public.my_event_allowance()`).then(() => 'answered', e => String(e.message).split('\n')[0]); await d.exec('RESET ROLE;')
  eq('signed-in role with no session claim: AUTH_REQUIRED', noSess, 'AUTH_REQUIRED')
  await rpc(d, 'admin', `public.set_event_limits_off(true)`)
  eq('switch ON: {left: null, limit: null, used: 2}', await read('u6'), { left: null, limit: null, used: 2 })
  eq('switch ON: a banned or under-18 check is not asked (no switch / age / ban check, like my_places): a minor-aged account still reads', await (async () => { await q(d, 'pg', `UPDATE public.profiles SET date_of_birth = (now() - interval '16 years')::date WHERE id = '${U7}'`); return read('u7') })(), { left: null, limit: null, used: 2 })
}

console.log('\n6. request_event_fix: the TR + EN note contract')
{
  const d = await fresh(LIM)
  await setS(d, `write_mode = 'all', default_monthly = 500, daily_brake = 50`)
  const sub = (await send(d, 'u6')).id
  const fix = async items => { const r = await q(d, 'admin', `SELECT public.request_event_fix('${sub}', '${sq(JSON.stringify(items))}'::jsonb, ${await ver(d, sub)}) AS v`); return r.ok ? r.rows[0].v : { err: r.msg } }
  const stateOf = () => one(d, 'pg', `SELECT state FROM public.event_submissions WHERE id = '${sub}'`)
  const O = (extra = {}) => ({ field: 'other', reason_key: 'other', ...extra })
  const T = (extra = {}) => ({ field: 'title', reason_key: 'unclear', ...extra })
  const long = 'x'.repeat(301), max = 'y'.repeat(300)
  const refuse = async (name, items) => { const r = await fix(items); ok(`${name}: BAD_ITEMS, state still pending`, r.err === 'BAD_ITEMS' && (await stateOf()) === 'pending', JSON.stringify(r)) }
  await refuse('other with neither note_tr nor note_en (only the old note)', [O({ note: 'see about' })])
  await refuse('other with no note at all', [O()])
  await refuse('other with only note_tr', [O({ note_tr: 'merhaba' })])
  await refuse('other with only note_en', [O({ note_en: 'hello' })])
  await refuse('other with note_tr blank (spaces) and note_en set', [O({ note_tr: '   ', note_en: 'hello' })])
  await refuse('other with note_tr a tab only', [O({ note_tr: '\t', note_en: 'hello' })])
  await refuse('other with note_en a newline only', [O({ note_tr: 'merhaba', note_en: '\n' })])
  await refuse('other with note_tr mixed blanks (space, tab, CR, LF)', [O({ note_tr: ' \t\r\n ', note_en: 'hello' })])
  await refuse('other with note_en tabs and newlines only', [O({ note_tr: 'merhaba', note_en: '\t\n\t' })])
  await refuse('other with note_en empty string and note_tr set', [O({ note_tr: 'merhaba', note_en: '' })])
  await refuse('other with note_tr 301 characters', [O({ note_tr: long, note_en: 'hello' })])
  await refuse('other with note_en 301 characters', [O({ note_tr: 'merhaba', note_en: long })])
  await refuse('other with note_tr a number', [O({ note_tr: 5, note_en: 'hello' })])
  await refuse('other with note_en JSON null', [O({ note_tr: 'merhaba', note_en: null })])
  await refuse('other with note_tr an object', [O({ note_tr: { a: 1 }, note_en: 'hello' })])
  await refuse('title with note_tr a number (present means a string)', [T({ note_tr: 5 })])
  await refuse('title with note_en a boolean', [T({ note_en: true })])
  await refuse('title with note_tr 301 characters', [T({ note_tr: long })])
  await refuse('title with note_en 301 characters', [T({ note_en: long })])
  await refuse('title with note 301 characters (the old limit, unchanged)', [T({ note: long })])
  await refuse('one good item and one bad "other" in the same call (the whole call is refused)', [T({ note: 'fine' }), O({ note_tr: 'merhaba' })])
  await refuse('an unknown field (old rule, unchanged)', [{ field: 'nope', reason_key: 'unclear' }])
  eq('every refusal left no fix item behind', await one(d, 'pg', `SELECT jsonb_array_length(fix_items)::int FROM public.event_submissions WHERE id = '${sub}'`), 0)
  eq('a non-admin cannot call it (positive control: the admin does below)', (await q(d, 'u6', `SELECT public.request_event_fix('${sub}', '[]'::jsonb, 1)`)).msg?.includes('ADMIN_ONLY'), true)
  // accepted
  const good = await fix([O({ note_tr: 'Merhaba, ayrıntı ekleyin', note_en: max }), T({ note: 'old path' })])
  eq('POSITIVE CONTROL: other with both notes (300 characters allowed) is accepted; the answer keeps its shape', [good.err, good.kind, good.n, good.author_id], [undefined, 'fix', 2, U6])
  eq('stored: other has note_tr / note_en and a null note; title keeps its old note and has null note_tr / note_en (note is not synthesised)',
    (await q(d, 'pg', `SELECT fix_items AS v FROM public.event_submissions WHERE id = '${sub}'`)).rows[0].v.map(i => [i.field, i.note, i.note_tr, i.note_en?.length ?? null, typeof i.before_hash]), [['other', null, 'Merhaba, ayrıntı ekleyin', 300, 'string'], ['title', 'old path', null, null, 'string']])
  eq('the log detail keeps fields / reasons / note and adds note_tr / note_en of the other item', (await q(d, 'pg', `SELECT detail FROM public.event_review_log WHERE action = 'fix' AND submission_id = '${sub}'`)).rows.map(r => ({ f: r.detail.fields, r: r.detail.reasons, n: r.detail.note, tr: r.detail.note_tr, en: r.detail.note_en?.length })), [{ f: ['other', 'title'], r: ['other', 'unclear'], n: 'old path', tr: 'Merhaba, ayrıntı ekleyin', en: 300 }])
  eq('the state is needs_fix', await stateOf(), 'needs_fix')
  eq('my_event_submissions passes fix_items through with the extra keys', (await rpc(d, 'u6', `public.my_event_submissions()`)).find(s => s.id === sub).fix_items.map(i => i.note_tr), ['Merhaba, ayrıntı ekleyin', null])
  // resend still works (submit_event reads only field / before_hash)
  await rpc(d, 'u6', `public.save_event_draft('${sub}', '{"title":"Changed after the fix request"}'::jsonb)`)
  const rs1 = await rpc(d, 'u6', `public.submit_event('${sub}')`)
  eq('submit_event: the unticked "other" is still what blocks the resend (extra keys change nothing there)', [rs1.ok, rs1.code, rs1.unfixed], [false, 'FIX_INCOMPLETE', ['other']])
  await q(d, 'pg', `UPDATE public.event_submissions SET fixed_other = true WHERE id = '${sub}'`)
  const rs2 = await rpc(d, 'u6', `public.submit_event('${sub}')`)
  eq('submit_event: with "other" ticked the resend goes through', [rs2.ok, rs2.state], [true, 'pending'])
  // optional on the other fields, and the old path untouched
  const sub2 = (await send(d, 'u7')).id
  const f2 = async items => { const r = await q(d, 'admin', `SELECT public.request_event_fix('${sub2}', '${sq(JSON.stringify(items))}'::jsonb, ${await ver(d, sub2)}) AS v`); return r.ok ? r.rows[0].v : { err: r.msg } }
  const g2 = await f2([T({ note_tr: 'Başlık net değil' }), { field: 'description', reason_key: 'unclear', note_en: 'too short' }, { field: 'category', reason_key: 'unclear' }, { field: 'start', reason_key: 'unclear', note: 'n', note_tr: '', note_en: '' }])
  eq('title with only note_tr, description with only note_en, category with none, start with empty strings: all accepted', [g2.err, g2.n], [undefined, 4])
  eq('stored: absent / empty values are null (like note), a given one is kept as given',
    (await q(d, 'pg', `SELECT fix_items AS v FROM public.event_submissions WHERE id = '${sub2}'`)).rows[0].v.map(i => [i.field, i.note, i.note_tr, i.note_en]), [['title', null, 'Başlık net değil', null], ['description', null, null, 'too short'], ['category', null, null, null], ['start', 'n', null, null]])
}

console.log('\n7. the file refuses, nothing applied, when the live objects are not what it was written against')
{
  const refuseCase = async (name, mutate, part) => {
    const d = await fresh()
    await mutate(d)
    const before = [await md5of(d, EA), await md5of(d, RF), await attrs(d, EA), await attrs(d, RF), await ledger(d, LIM), await hasCol(d)]
    refused(name, await applyFile(d, dir(LIM)), part)
    eq('  ...and nothing changed (bodies, attributes, ledger, column)', [await md5of(d, EA), await md5of(d, RF), await attrs(d, EA), await attrs(d, RF), await ledger(d, LIM), await hasCol(d)], before)
  }
  const append = (fnName, sigArgs, hdr) => async d => { const s = await prosrc(d, fnName); await q(d, 'pg', `CREATE OR REPLACE FUNCTION ${sigArgs} ${hdr} AS $f$${s}${'-- tampered\n'}$f$`) }
  await refuseCase('a changed live event_allowance body (a trailing comment)',
    append(EA, 'private.event_allowance(p_uid uuid, p_place uuid, OUT used integer, OUT lim integer)', `LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''`), 'event_allowance')
  await refuseCase('a changed live request_event_fix body (a trailing comment)',
    append(RF, 'public.request_event_fix(p_id uuid, p_items jsonb, p_version integer)', `RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'request_event_fix')
  await refuseCase('event_allowance SECURITY INVOKER', d => q(d, 'pg', `ALTER FUNCTION ${EA} SECURITY INVOKER`), 'event_allowance')
  await refuseCase('event_allowance VOLATILE', d => q(d, 'pg', `ALTER FUNCTION ${EA} VOLATILE`), 'event_allowance')
  await refuseCase('event_allowance another search_path', d => q(d, 'pg', `ALTER FUNCTION ${EA} SET search_path TO 'public'`), 'event_allowance')
  await refuseCase('event_allowance: authenticated holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${EA} TO authenticated`), 'event_allowance')
  await refuseCase('event_allowance: service_role holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${EA} TO service_role`), 'event_allowance')
  await refuseCase('event_allowance: PUBLIC holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${EA} TO PUBLIC`), 'event_allowance')
  await refuseCase('request_event_fix SECURITY INVOKER', d => q(d, 'pg', `ALTER FUNCTION ${RF} SECURITY INVOKER`), 'request_event_fix')
  await refuseCase('request_event_fix: anon holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${RF} TO anon`), 'request_event_fix')
  await refuseCase('request_event_fix: authenticated lost EXECUTE', d => q(d, 'pg', `REVOKE EXECUTE ON FUNCTION ${RF} FROM authenticated`), 'request_event_fix')
  await refuseCase('20261290 is not in the ledger', d => q(d, 'pg', `DELETE FROM public.schema_migrations_applied WHERE filename = '${MIG}'`), 'must both be recorded')
  await refuseCase('20261303 is not in the ledger', d => q(d, 'pg', `DELETE FROM public.schema_migrations_applied WHERE filename = '${AGE}'`), 'must both be recorded')
  await refuseCase('a second set_event_admin_settings overload exists', d => q(d, 'pg', `CREATE FUNCTION public.set_event_admin_settings(p_write_mode text, p_limits_off boolean) RETURNS void LANGUAGE sql AS $f$ SELECT 1 $f$`), 'set_event_admin_settings')
  await refuseCase('limits_off exists but with DEFAULT true', d => q(d, 'pg', `ALTER TABLE public.event_admin_settings ADD COLUMN limits_off boolean NOT NULL DEFAULT true`), 'limits_off')
  await refuseCase('limits_off exists but nullable', d => q(d, 'pg', `ALTER TABLE public.event_admin_settings ADD COLUMN limits_off boolean DEFAULT false`), 'limits_off')
  await refuseCase('the table comment is neither 20261290\'s nor the file\'s', d => q(d, 'pg', `COMMENT ON TABLE public.event_admin_settings IS 'something else'`), 'comment')
  await refuseCase('a stray my_event_allowance exists while the bodies are 20261290\'s', d => q(d, 'pg', `CREATE FUNCTION public.my_event_allowance() RETURNS jsonb LANGUAGE sql AS $f$ SELECT '{}'::jsonb $f$`), 'already exists')
  {
    const d = await fresh(); await d.exec(`ALTER TABLE public.event_admin_settings ADD COLUMN limits_off boolean NOT NULL DEFAULT false`)
    const r = await applyFile(d, dir(LIM)); ok('control: limits_off present with exactly boolean NOT NULL DEFAULT false (a half-applied column) does NOT refuse', r.ok === true, r.msg)
  }
  // re-run with a tampered new function: refused, nothing applied
  for (const [fn, sig, hdr, label] of [
    ['public.set_event_limits_off(boolean)', 'public.set_event_limits_off(p_on boolean)', `RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`, 'set_event_limits_off'],
    ['public.my_event_allowance()', 'public.my_event_allowance()', `RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`, 'my_event_allowance']]) {
    const d = await fresh(LIM)
    const s = await prosrc(d, fn)
    await q(d, 'pg', `CREATE OR REPLACE FUNCTION ${sig} ${hdr} AS $f$${s}-- changed\n$f$`)
    const before = [await md5of(d, EA), await md5of(d, RF), await md5of(d, fn), await ledger(d, LIM)]
    ok(`control: the changed ${label} no longer hashes to the file's constant`, before[2] !== (label === 'set_event_limits_off' ? SL_NEW : MA_NEW), before[2])
    refused(`re-run with a changed live ${label} body (a trailing comment)`, await applyFile(d, dir(LIM)), 'already exists with a body that is not this file')
    eq('  ...and nothing changed (bodies, ledger)', [await md5of(d, EA), await md5of(d, RF), await md5of(d, fn), await ledger(d, LIM)], before)
  }
  // red first for the file's own proof and self-test
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(LIM, "THEN lim := NULL; END IF;\nEND\n$f$;", "THEN lim := 0; END IF;\nEND\n$f$;"))
    ok('RED FIRST for the body proof: a CREATE whose function body differs from the proof\'s edit is stopped by the proof', r.ok === false && /LIMITS_OFF: the installed private\.event_allowance is not the previous body/.test(r.msg), r.msg)
    eq('  ...and the whole file rolled back (20261290\'s body, no ledger row, no column)', [await md5of(d, EA), await ledger(d, LIM), await hasCol(d)], [EA_OLD, 0, false])
  }
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(LIM, "RAISE EXCEPTION 'BAD_ITEMS';\n    END IF;\n    v_out := v_out ||", "RAISE EXCEPTION 'BAD_FIELDS';\n    END IF;\n    v_out := v_out ||"))
    ok('RED FIRST for the request_event_fix proof: a CREATE with a different error code is stopped', r.ok === false && /LIMITS_OFF: the installed public\.request_event_fix is not the previous body/.test(r.msg), r.msg)
  }
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(LIM, "DECLARE v_admin uuid := private.admin_gate(); v_was boolean;", "DECLARE v_admin uuid := auth.uid(); v_was boolean;"))
    ok('RED FIRST for the self-test: a switch RPC without the admin gate lets a customer in (case 2) and the whole file is rolled back', r.ok === false && /LIMITS_SELFTEST: case 2/.test(r.msg), r.msg)
    eq('  ...nothing applied', [await md5of(d, EA), await ledger(d, LIM), await hasCol(d), await nFn(d, 'set_event_limits_off')], [EA_OLD, 0, false, 0])
  }
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(LIM, "'SELECT coalesce(a.lim::text, ''null'') FROM private.event_allowance(NULL, NULL) a', NULL, 'null'),", "'SELECT coalesce(a.lim::text, ''null'') FROM private.event_allowance(NULL, NULL) a', NULL, '3'),"))
    ok('RED FIRST for the self-test table: expecting the number while the switch is on makes the file refuse (case 11)', r.ok === false && /LIMITS_SELFTEST: case 11/.test(r.msg), r.msg)
  }
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(LIM, '16 cases passed (switch refused', '16 cases ok (switch refused'))
    ok('control: an unrelated mutation (a NOTICE text) still applies', r.ok === true, r.msg)
  }
}

console.log('\n8. the undo 20261309')
const FOUR_CHECK = async d => [await md5of(d, EA), await md5of(d, RF), await hasCol(d), await nFn(d, 'set_event_limits_off'), await nFn(d, 'my_event_allowance')]
{
  const d = await fresh(LIM)
  const a = await scenario(d)
  const attrEaNew = await attrs(d, EA), attrRfNew = await attrs(d, RF)
  const r = await applyFile(d, dir(UNDO_LIM))
  ok('the undo applies (with a live switch OFF and real data)', r.ok === true, r.msg)
  eq('after the undo md5(prosrc) of both is 20261290\'s (recomputed from a database with only 20261290)', [await md5of(d, EA), await md5of(d, RF)], [EA_OLD, RF_OLD])
  eq('after the undo the body text is 20261290\'s byte for byte', [await prosrc(d, EA), await prosrc(d, RF)], [eaOld, rfOld])
  eq('after the undo owner, ACL, attributes are unchanged and equal 20261290\'s', [await attrs(d, EA), await attrs(d, RF), attrEaNew, attrRfNew], [attrEaOld, attrRfOld, attrEaOld, attrRfOld])
  eq('the column and both new functions are gone, the table comment is 20261290\'s', [await hasCol(d), await nFn(d, 'set_event_limits_off'), await nFn(d, 'my_event_allowance'), (await tableComment(d)) === commentOld], [false, 0, 0, true])
  eq('the ledger: 20261308 row gone, the undo recorded', [await ledger(d, LIM), await ledger(d, UNDO_LIM)], [0, 1])
  eq('set_event_admin_settings is still one function, and admin_event_settings has no limits_off key', [await nFn(d, 'set_event_admin_settings'), 'limits_off' in (await adminSettings(d)).settings], [1, false])
  const x6 = await send(d, 'u6'), x5 = await send(d, 'u5', { place_id: a.placeA, venue_name: null, latitude: null, longitude: null })
  eq('after the undo: the limit holds again for the account and for the linked place', [x6.r.code, x5.r.code], ['LIMIT_REACHED', 'LIMIT_REACHED'])
  eq('after the undo: the stored numbers are as before', [await one(d, 'pg', `SELECT default_monthly FROM public.event_admin_settings`), (await q(d, 'pg', `SELECT monthly_limit FROM public.place_event_terms`)).rows], [1, [{ monthly_limit: 1 }]])
  const r2 = await applyFile(d, dir(LIM)); ok('20261308 applies again after the undo', r2.ok === true, r2.msg)
  eq('...and is in force again (md5s, column, functions)', await FOUR_CHECK(d), [EA_NEW, RF_NEW, true, 1, 1])
  const r3 = await applyFile(d, dir(UNDO_LIM)); ok('and the undo applies a second time (apply, undo, re-apply, undo all clean)', r3.ok === true, r3.msg)
}
{
  const d = await fresh()
  refused('the undo refuses when 20261308 is not recorded', await applyFile(d, dir(UNDO_LIM)), 'not recorded')
  await q(d, 'pg', `INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${LIM}', 'x')`)
  refused('the undo refuses when the new functions are not there (ledger row but nothing applied)', await applyFile(d, dir(UNDO_LIM)), 'missing')
}
{
  const d = await fresh(LIM)
  await rpc(d, 'admin', `public.set_event_limits_off(true)`)
  const before = await FOUR_CHECK(d)
  refused('the undo refuses while the switch is ON (it would put every limit back silently)', await applyFile(d, dir(UNDO_LIM)), 'switch is ON')
  eq('  ...nothing changed', [await FOUR_CHECK(d), await ledger(d, LIM), await ledger(d, UNDO_LIM)], [before, 1, 0])
  await rpc(d, 'admin', `public.set_event_limits_off(false)`)
  const r = await applyFile(d, dir(UNDO_LIM)); ok('POSITIVE CONTROL: the same database undoes fine once the switch is off', r.ok === true, r.msg)
}
{
  const t = async (name, mutate, part) => {
    const d = await fresh(LIM); await mutate(d)
    const before = [await md5of(d, EA), await md5of(d, RF), await hasCol(d), await ledger(d, LIM)]
    refused(name, await applyFile(d, dir(UNDO_LIM)), part)
    eq('  ...nothing changed', [await md5of(d, EA), await md5of(d, RF), await hasCol(d), await ledger(d, LIM)], before)
  }
  const tamper = (fnName, sigArgs, hdr) => async d => { const s = await prosrc(d, fnName); await q(d, 'pg', `CREATE OR REPLACE FUNCTION ${sigArgs} ${hdr} AS $f$${s}-- later change\n$f$`) }
  await t('the undo refuses when event_allowance changed after 20261308 (a later change is never overwritten)', tamper(EA, 'private.event_allowance(p_uid uuid, p_place uuid, OUT used integer, OUT lim integer)', `LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''`), 'event_allowance')
  await t('the undo refuses when request_event_fix changed after 20261308', tamper(RF, 'public.request_event_fix(p_id uuid, p_items jsonb, p_version integer)', `RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'request_event_fix')
  await t('the undo refuses when authenticated holds EXECUTE on event_allowance', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${EA} TO authenticated`), 'event_allowance')
  await t('the undo refuses when anon holds EXECUTE on request_event_fix', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${RF} TO anon`), 'request_event_fix')
  await t('the undo refuses when set_event_admin_settings has an overload', d => q(d, 'pg', `CREATE FUNCTION public.set_event_admin_settings(p_x boolean) RETURNS void LANGUAGE sql AS $f$ SELECT 1 $f$`), 'set_event_admin_settings')
  await t('the undo refuses when request_event_fix is SECURITY INVOKER', d => q(d, 'pg', `ALTER FUNCTION ${RF} SECURITY INVOKER`), 'request_event_fix')
}
{
  const d = await fresh(LIM)
  const r = await applyFile(d, mutant(UNDO_LIM, `'${EA_OLD}'`, "'00000000000000000000000000000000'"))
  ok('RED FIRST for the undo\'s own proof: a wrong target hash aborts the whole undo', r.ok === false && /UNDO_LIMITS: the restored private\.event_allowance does not hash/.test(r.msg), r.msg)
  eq('  ...and 20261308 is still in force (bodies, column, functions, ledger)', [...(await FOUR_CHECK(d)), await ledger(d, LIM)], [EA_NEW, RF_NEW, true, 1, 1, 1])
}

console.log('\n9. 20261291 (the undo of 20261290) while 20261308 is live: what it leaves behind')
{
  const d = await fresh(LIM)
  const r = await applyFile(d, dir(UNDO))
  ok('20261291 applies with 20261308 live and no organiser data', r.ok === true, r.msg)
  eq('it drops event_allowance, request_event_fix and the settings table, but NOT the two new functions (it does not know them): they stay behind',
    [await prosrc(d, EA), await prosrc(d, RF), (await d.query(`SELECT to_regclass('public.event_admin_settings') IS NULL g`)).rows[0].g, await nFn(d, 'set_event_limits_off'), await nFn(d, 'my_event_allowance')], ['<absent>', '<absent>', true, 1, 1])
  const call = await q(d, 'u6', `SELECT public.my_event_allowance()`)
  ok('the orphan my_event_allowance now fails when called (private.event_allowance is gone)', call.ok === false, JSON.stringify(call))
  eq('the ledger row of 20261308 is stale (still recorded, 20261290 not)', [await ledger(d, LIM), await ledger(d, MIG)], [1, 0])
  refused('20261309 then refuses (its bodies are gone): the order is 20261309 FIRST, then 20261291', await applyFile(d, dir(UNDO_LIM)), 'missing')
}
{
  const d = await fresh(LIM)
  const r1 = await applyFile(d, dir(UNDO_LIM)); const r2 = await applyFile(d, dir(UNDO))
  ok('the right order works: 20261309, then 20261291, both apply', r1.ok && r2.ok, `${r1.msg} / ${r2.msg}`)
  eq('...and nothing of 20261308 is left (no function, ledger row gone)', [await nFn(d, 'set_event_limits_off'), await nFn(d, 'my_event_allowance'), await ledger(d, LIM)], [0, 0, 0])
}

console.log('\n10. verify_schema.sql pieces (cut from the real file, run in the harness)')
{
  const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
  const TOK = cut('  -- 20261308-BEGIN', '  -- 20261308-END'), TOK_U = cut('  -- 20261309-BEGIN', '  -- 20261309-END'), FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
  const rows = async (d, tok) => { const r = await q(d, 'pg', `SELECT status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${tok}\n) z`); return r.ok ? r.rows.map(x => x.status) : [`ERROR ${r.msg}`] }
  const kept = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES
      ('H','20261290_events_organiser','x','OK'),('H','20261308_events_organiser_limits','x','OK'),('B','20261308_events_organiser_limits','y','OK'),('H','20261309_undo_events_organiser_limits','x','OK'))
      ${FILTER} ORDER BY r.migration, r.section`)).rows?.map(r => r.migration.slice(0, 8) + r.section)
  ok('B, C and G each carry the new rows (column; two functions twice)', (VERIFY.match(/\('20261308_events_organiser_limits','event_admin_settings','limits_off'\)/g) || []).length === 1 && (VERIFY.match(/\('20261308_events_organiser_limits','my_event_allowance'\)/g) || []).length === 2 && (VERIFY.match(/\('20261308_events_organiser_limits','set_event_limits_off'\)/g) || []).length === 2)
  eq('the two pieces are each ONE `UNION ALL SELECT` row', [TOK.match(/^  UNION ALL SELECT /gm)?.length, TOK_U.match(/^  UNION ALL SELECT /gm)?.length], [1, 1])
  eq('RED: with 20261290 + 20261303 only the 20261308 row is false', await rows(d0, TOK), [false])
  const dA = await fresh(LIM)
  eq('with 20261308 applied it is true', await rows(dA, TOK), [true])
  eq('the undo row is green while the undo is not recorded', await rows(dA, TOK_U), [true])
  const mut = async (sql, tok = TOK) => { const d = await fresh(LIM); await q(d, 'pg', sql); return rows(d, tok) }
  eq('RED: the row notices a tampered event_allowance body', await (async () => { const d = await fresh(LIM); const s = await prosrc(d, EA); await q(d, 'pg', `CREATE OR REPLACE FUNCTION private.event_allowance(p_uid uuid, p_place uuid, OUT used integer, OUT lim integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $f$${s}-- x\n$f$`); return rows(d, TOK) })(), [false])
  eq('RED: the row notices 20261290\'s request_event_fix body', await (async () => { const d = await fresh(LIM); await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.request_event_fix(p_id uuid, p_items jsonb, p_version integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$${rfOld}$f$`); return rows(d, TOK) })(), [false])
  eq('RED: the row notices anon EXECUTE on set_event_limits_off', await mut(`GRANT EXECUTE ON FUNCTION public.set_event_limits_off(boolean) TO anon`), [false])
  eq('RED: the row notices PUBLIC EXECUTE on my_event_allowance', await mut(`GRANT EXECUTE ON FUNCTION public.my_event_allowance() TO PUBLIC`), [false])
  eq('RED: the row notices authenticated EXECUTE on private.event_allowance', await mut(`GRANT EXECUTE ON FUNCTION ${EA} TO authenticated`), [false])
  eq('RED: the row notices a second set_event_admin_settings', await mut(`CREATE FUNCTION public.set_event_admin_settings(p_x boolean) RETURNS void LANGUAGE sql AS $f$ SELECT 1 $f$`), [false])
  eq('RED: the row notices the column losing its DEFAULT', await mut(`ALTER TABLE public.event_admin_settings ALTER COLUMN limits_off DROP DEFAULT`), [false])
  eq('RED: the row notices the column becoming nullable', await mut(`ALTER TABLE public.event_admin_settings ALTER COLUMN limits_off DROP NOT NULL`), [false])
  eq('the filter keeps every row while nothing is undone', await kept(dA), ['20261290H', '20261308B', '20261308H', '20261309H'])
  {
    const d = await fresh(LIM); await applyFile(d, dir(UNDO_LIM))
    eq('after the undo: the 20261308 row reads false on 20261290\'s bodies, and the filter drops its rows', [await rows(d, TOK), await kept(d)], [[false], ['20261290H', '20261309H']])
    eq('after the undo: the undo row (end state) is true', await rows(d, TOK_U), [true])
    const d2 = await fresh(LIM); await applyFile(d2, dir(UNDO_LIM))
    await q(d2, 'pg', `CREATE OR REPLACE FUNCTION ${EA.replace('(uuid,uuid)', '(p_uid uuid, p_place uuid, OUT used integer, OUT lim integer)')} LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $f$ BEGIN used := 0; lim := 0; END $f$`)
    eq('RED: after the undo the end-state row notices a body that is not 20261290\'s', await rows(d2, TOK_U), [false])
    const d3 = await fresh(LIM); await applyFile(d3, dir(UNDO_LIM)); await q(d3, 'pg', `ALTER TABLE public.event_admin_settings ADD COLUMN limits_off boolean NOT NULL DEFAULT false`)
    eq('RED: after the undo the end-state row notices a column that is still there', await rows(d3, TOK_U), [false])
    const d4 = await fresh(LIM); await applyFile(d4, dir(UNDO_LIM)); await applyFile(d4, dir(LIM))
    eq('after the undo and a re-apply: the 20261308 row is true and required again', [await rows(d4, TOK), await kept(d4)], [[true], ['20261290H', '20261308B', '20261308H', '20261309H']])
  }
  {
    const d = await fresh(LIM)
    await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${MIG}'; INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${UNDO}', 'x')`)
    eq('after 20261291 (undo of 20261290, recorded; 20261290 not): the 20261308 rows are dropped by the filter (the settings table is gone there)', await kept(d), ['20261309H'])
    eq('and the undo-limits end-state row stays green when 20261290 is not recorded', await rows(d, TOK_U), [true])
  }
}

console.log(`\n${nOk} passed, ${bad} failed`)
process.exit(bad ? 1 : 0)
