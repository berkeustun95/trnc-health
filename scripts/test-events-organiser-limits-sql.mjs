// 20261308 (Events organiser: the limits-off switch, the own-allowance read, the Turkish + English fix note) and its undo 20261309
// against the PGlite harness (PostgreSQL 18; prod is 17.6). Fixture: scripts/lib/events-organiser-fixture.mjs (fabricated accounts only).
//
// THE QUESTION: with only 20261290 + 20261303 applied the count is per calendar month (a withdrawn event keeps its slot) and a needs_fix submission cannot be withdrawn;
// after 20261308 a place / an unlinked account may have at most N events ACTIVE AT ONCE (pending + needs_fix new submissions, plus approved organiser events not yet ended,
// hidden ones included), a draft -> pending send is checked against it, a withdraw (pending or needs_fix) frees the slot at once, the switch lifts every limit and only the limit
// (stored numbers kept, the daily brake still there), the account allowance is readable by its owner only, the fix note contract holds; the file refuses, nothing applied, when a
// live body or attribute is not what it was written against; the undo restores 20261290's four bodies and comments byte for byte; and the verify_schema.sql pieces read right in every state.
// The hashes are not trusted from the files: every md5 is recomputed here by applying 20261290 (and then 20261308) and compared with the constants the files carry.
// NOT evidence of: PostgREST / the app, PG 17 renderings of pg_get_functiondef.
// Run by hand: node scripts/test-events-organiser-limits-sql.mjs
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
import { FIXTURE, dir, SOC1, SOC2, P1, PC, MIG, UNDO, CUST, ADMIN, U5, U6, U7 } from './lib/events-organiser-fixture.mjs'

const AGE = '20261303_events_organiser_agegap.sql'
const OPEN_SQL = `ALTER TABLE public.event_admin_settings DROP CONSTRAINT event_admin_settings_approvals_locked; UPDATE public.event_admin_settings SET approvals_open = true WHERE id;`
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
const EA = 'private.event_allowance(uuid,uuid)', RF = 'public.request_event_fix(uuid,jsonb,integer)', SM = 'public.submit_event(uuid)', WD = 'public.withdraw_event_submission(uuid)'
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
const SM_OLD = constOf(LIM_SQL, 'v_sm_old'), SM_NEW = constOf(LIM_SQL, 'v_sm_new'), WD_OLD = constOf(LIM_SQL, 'v_wd_old'), WD_NEW = constOf(LIM_SQL, 'v_wd_new')
const SL_NEW = constOf(LIM_SQL, 'v_sl_new'), MA_NEW = constOf(LIM_SQL, 'v_ma_new')
const U_EA = constOf(UNDO_SQL, 'v_ea_new'), U_RF = constOf(UNDO_SQL, 'v_rf_new'), U_SM = constOf(UNDO_SQL, 'v_sm_new'), U_WD = constOf(UNDO_SQL, 'v_wd_new')
const VERIFY = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')

// the edits, typed here independently of the file. event_allowance is REWRITTEN: its proof is the exact md5 plus the features below (section 3).
const edit = (old, pairs) => pairs.reduce((b, [f, t]) => { if (b.split(f).length !== 2) throw new Error('anchor ' + f); return b.replace(f, t) }, old)
const expectSm = old => edit(old, [
  [`  v_first boolean;\nBEGIN\n`, `  v_first boolean; v_slot boolean; v_cplace uuid;\nBEGIN\n`],
  [`  v_first := s.kind = 'new' AND s.first_submitted_at IS NULL;\n`, `  v_first := s.kind = 'new' AND s.first_submitted_at IS NULL;\n  v_slot := s.kind = 'new' AND s.state = 'draft';\n`],
  [`'DAILY_BRAKE'); END IF;\n    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;\n    IF v_lim IS NOT NULL AND v_used >= v_lim THEN\n      RETURN jsonb_build_object('ok', false, 'code', 'LIMIT_REACHED', 'used', v_used, 'limit', v_lim);\n    END IF;\n  END IF;\n`,
   `'DAILY_BRAKE'); END IF;\n  END IF;\n  -- a new event takes a slot when it goes draft -> pending (first send, or a resend after a withdraw); needs_fix -> pending keeps the slot it holds\n  IF v_slot THEN\n    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_cplace) a;\n    IF v_lim IS NOT NULL AND v_used >= v_lim THEN\n      RETURN jsonb_build_object('ok', false, 'code', 'LIMIT_REACHED', 'used', v_used, 'limit', v_lim);\n    END IF;\n  END IF;\n`],
  [`  IF v_place IS NOT NULL THEN PERFORM 1 FROM public.places pl WHERE pl.id = v_place FOR UPDATE; END IF;\n`, `  -- the place counted against the limit: a resend of a new event counts for the place it already belongs to (none = the account), a first send for v_place\n  v_cplace := CASE WHEN s.kind = 'new' AND s.first_submitted_at IS NOT NULL THEN s.owner_place_id ELSE v_place END;\n  IF v_cplace IS NOT NULL THEN PERFORM 1 FROM public.places pl WHERE pl.id = v_cplace FOR UPDATE; END IF;\n`],
  [`  IF v_first THEN\n    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_place) a;\n  END IF;\n  RETURN`, `  IF v_slot THEN\n    SELECT a.used, a.lim INTO v_used, v_lim FROM private.event_allowance(v_uid, v_cplace) a;\n  END IF;\n  RETURN`]])
const expectWd = old => edit(old, [
  [`  IF s.state IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;\n  UPDATE public.event_submissions SET state = 'draft', last_touched_at = now(), warned_at = NULL, urgent_alerted_at = NULL WHERE id = s.id;\n`,
   `  IF s.state NOT IN ('pending', 'needs_fix') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;\n  -- back to a draft, which frees the slot. The fix items move to prev_fix_items, as a resend does, so a withdrawn row is a plain draft and the resend is reviewed fresh.\n  -- A pending row has no fix items: nothing changes there.\n  UPDATE public.event_submissions SET state = 'draft', last_touched_at = now(), warned_at = NULL, urgent_alerted_at = NULL,\n         prev_fix_items = CASE WHEN jsonb_array_length(fix_items) > 0 THEN fix_items ELSE prev_fix_items END,\n         fix_items = '[]'::jsonb, fixed_other = false\n   WHERE id = s.id;\n`]])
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
const eaOld = await prosrc(d0, EA), rfOld = await prosrc(d0, RF), smOld = await prosrc(d0, SM), wdOld = await prosrc(d0, WD)
const attrEaOld = await attrs(d0, EA), attrRfOld = await attrs(d0, RF), attrSmOld = await attrs(d0, SM), attrWdOld = await attrs(d0, WD), commentOld = await tableComment(d0)
const colComment = async (d, tbl, col) => (await d.query(`SELECT col_description('public.${tbl}'::regclass, (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.${tbl}'::regclass AND attname = '${col}')) c`)).rows[0].c
const commentsOld = [commentOld, await colComment(d0, 'event_admin_settings', 'default_monthly'), await colComment(d0, 'place_event_terms', 'monthly_limit')]
const commentsNow = async d => [await tableComment(d), await colComment(d, 'event_admin_settings', 'default_monthly'), await colComment(d, 'place_event_terms', 'monthly_limit')]
eq('20261308 carries md5(prosrc) of private.event_allowance as 20261290 installs it (recomputed)', EA_OLD, await md5of(d0, EA))
eq('20261308 carries md5(prosrc) of public.request_event_fix as 20261290 installs it (recomputed)', RF_OLD, await md5of(d0, RF))
eq('20261308 carries md5(prosrc) of public.submit_event as 20261290 installs it (recomputed)', SM_OLD, await md5of(d0, SM))
eq('20261308 carries md5(prosrc) of public.withdraw_event_submission as 20261290 installs it (recomputed)', WD_OLD, await md5of(d0, WD))
eq('the undo carries 20261308\'s four new hashes', [U_EA, U_RF, U_SM, U_WD], [EA_NEW, RF_NEW, SM_NEW, WD_NEW])
eq('no later migration on main replaced any of the four: only 20261290 / 20261291 / 20261303 / 20261308 / 20261309 mention submit_event, withdraw_event_submission, event_allowance',
  readdirSync(dir('.')).filter(f => f.endsWith('.sql') && /CREATE OR REPLACE FUNCTION (public|private)\.(submit_event|withdraw_event_submission|event_allowance)\(/.test(readFileSync(dir(f), 'utf8'))).sort(), [MIG, LIM, UNDO_LIM])
const cutBody = head => { const s = readFileSync(dir(MIG), 'utf8'); const a = s.indexOf(head); const b = s.indexOf('AS $f$', a) + 6; const c = s.indexOf('\n$f$;', b); return s.slice(b, c + 1) }
eq('20261290 carries the SAME event_allowance text the hash was taken from', cutBody('CREATE OR REPLACE FUNCTION private.event_allowance('), eaOld)
eq('20261290 carries the SAME request_event_fix text the hash was taken from', cutBody('CREATE OR REPLACE FUNCTION public.request_event_fix('), rfOld)
eq('20261290 carries the SAME submit_event text the hash was taken from', cutBody('CREATE OR REPLACE FUNCTION public.submit_event('), smOld)
eq('20261290 carries the SAME withdraw_event_submission text the hash was taken from', cutBody('CREATE OR REPLACE FUNCTION public.withdraw_event_submission('), wdOld)
ok('verify_schema.sql carries the new and old hashes (the 20261308 / 20261309 tokens)', [EA_NEW, RF_NEW, SM_NEW, WD_NEW, EA_OLD, RF_OLD, SM_OLD, WD_OLD].every(h => VERIFY.includes(`'${h}'`)))

console.log('\n2. RED FIRST: with only 20261290 + 20261303 the count is per calendar month, a needs_fix withdraw is refused, the switch / read do not exist, an "other" item needs no TR / EN note')
{
  const d = d0
  await setS(d, `write_mode = 'all', default_monthly = 1, daily_brake = 50`)
  const first = await send(d, 'u6'); const second = await send(d, 'u6')
  eq('before: the second send past the limit of 1 is refused', [first.r.ok, second.r.ok, second.r.code], [true, false, 'LIMIT_REACHED'])
  eq('before: withdrawing the first send does NOT free its slot (the month count keeps it): the draft of the second still cannot be sent', [(await rpc(d, 'u6', `public.withdraw_event_submission('${first.id}')`))?.err, (await rpc(d, 'u6', `public.submit_event('${second.id}')`)).code], [undefined, 'LIMIT_REACHED'])
  const nf = await send(d, 'u7'); await rpc(d, 'admin', `public.request_event_fix('${nf.id}', '[{"field":"title","reason_key":"unclear"}]'::jsonb, ${await ver(d, nf.id)})`)
  eq('before: a needs_fix submission cannot be withdrawn (NOT_EDITABLE)', (await rpc(d, 'u7', `public.withdraw_event_submission('${nf.id}')`)).err, 'NOT_EDITABLE')
  eq('before: the switch RPC and the allowance read do not exist', [await nFn(d, 'set_event_limits_off'), await nFn(d, 'my_event_allowance'), await hasCol(d)], [0, 0, false])
  const s = await send(d, 'u5')
  const fx = await rpc(d, 'admin', `public.request_event_fix('${s.id}', '[{"field":"other","reason_key":"other","note":"see about"}]'::jsonb, ${await ver(d, s.id)})`)
  eq('before: an "other" item with only the old note is accepted (the gap the new contract closes)', [fx.err, fx.kind], [undefined, 'fix'])
}

console.log('\n3. apply 20261308 on a database with real state (its own 18-case self-test runs inside)')
const d1 = await fresh()
const sc = await scenario(d1)
const pBefore = await myPlaces(d1, 'u5'), setBefore = await adminSettings(d1)
const termsRowBefore = (await q(d1, 'pg', `SELECT place_id, is_partner, monthly_limit FROM public.place_event_terms ORDER BY place_id`)).rows
const defBefore = await one(d1, 'pg', `SELECT default_monthly FROM public.event_admin_settings`)
eq('the scenario landed before the file: the linked account sees its place with limit 1, used 1', pBefore.map(p => [p.limit, p.used]), [[1, 1]])
const r1 = await applyFile(d1, dir(LIM))
ok('20261308 applies (pre-flight, body proof, self-test, rollback checks)', r1.ok === true, r1.msg)
eq('the ledger records it', await ledger(d1, LIM), 1)
eq('after: md5(prosrc) of the four bodies are the constants the file carries', [await md5of(d1, EA), await md5of(d1, RF), await md5of(d1, SM), await md5of(d1, WD)], [EA_NEW, RF_NEW, SM_NEW, WD_NEW])
{
  const ea = await prosrc(d1, EA)
  eq('after: event_allowance is a REWRITTEN body (its own md5, not a patch of 20261290\'s): no month window, no first_submitted_at, limits_off read once, event_listed_until called schema-qualified twice (place and account branch)',
    [ea.includes('date_trunc'), ea.includes('first_submitted_at'), ea.split('limits_off').length - 1, ea.split('public.event_listed_until(v)').length - 1, ea.includes('now() < public.event_listed_until(v)')], [false, false, 1, 2, true])
  ok('after: event_allowance counts exactly the columns the header says (place: owner_place_id; account: owner_place_id IS NULL + first_submitted_by / organizer_id)',
    ea.includes("e.owner_place_id = p_place") && ea.includes("v.owner_place_id = p_place") && ea.includes("e.owner_place_id IS NULL AND e.first_submitted_by = p_uid") && ea.includes("v.owner_place_id IS NULL AND v.organizer_id = p_uid") && ea.includes("e.state IN ('pending', 'needs_fix')") && ea.includes("e.kind = 'new'"))
}
eq('after: request_event_fix = 20261290\'s body + exactly the note_tr / note_en edits (typed here)', await prosrc(d1, RF), expectRf(rfOld))
eq('after: submit_event = 20261290\'s body + exactly the five limit-check edits (typed here, not read from the file)', await prosrc(d1, SM), expectSm(smOld))
eq('after: withdraw_event_submission = 20261290\'s body + exactly the needs_fix edit (typed here)', await prosrc(d1, WD), expectWd(wdOld))
eq('after: md5(prosrc) of set_event_limits_off and my_event_allowance are the constants the file carries (recomputed)', [await md5of(d1, 'public.set_event_limits_off(boolean)'), await md5of(d1, 'public.my_event_allowance()')], [SL_NEW, MA_NEW])
eq('after: owner, ACL, attributes, comment, arguments of the four replaced functions unchanged', [await attrs(d1, EA), await attrs(d1, RF), await attrs(d1, SM), await attrs(d1, WD)], [attrEaOld, attrRfOld, attrSmOld, attrWdOld])
{
  const [t, c1, c2] = await commentsNow(d1)
  eq('after: the settings table comment and both column comments say "active events at once" / "active-events limit" (and name the switch)', [/active events at once/.test(t), /every active-events limit off/.test(t), t.includes('20261290.'), c1, c2],
    [true, true, true, 'Active events at once allowed for a place with no row of its own in place_event_terms (and for an account with no place). 20261308.', 'Active events at once allowed for this place; NULL = no limit. 20261308.'])
    eq('after: the previous comments were 20261290\'s (table text; the two columns had none)', [commentsOld[1], commentsOld[2]], [null, null])
}
eq('after: the column is boolean NOT NULL DEFAULT false and the one settings row reads false', [(await q(d1, 'pg', `SELECT format_type(a.atttypid, a.atttypmod) t, a.attnotnull n, pg_get_expr(d.adbin, d.adrelid) dflt FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = 'public.event_admin_settings'::regclass AND a.attname = 'limits_off'`)).rows[0],
  await one(d1, 'pg', `SELECT limits_off FROM public.event_admin_settings`)], [{ t: 'boolean', n: true, dflt: 'false' }, false])
eq('after: set_event_admin_settings is still exactly one function, the 5-argument one; no overload of the three touched names',
  [await nFn(d1, 'set_event_admin_settings'), (await d1.query(`SELECT to_regprocedure('public.set_event_admin_settings(text,text,integer,integer,text[])') IS NOT NULL ok`)).rows[0].ok, await nFn(d1, 'request_event_fix'), await nFn(d1, 'set_event_limits_off'), await nFn(d1, 'my_event_allowance')], [1, true, 1, 1, 1])
eq('after: the new functions: no PUBLIC / anon EXECUTE, authenticated yes (catalog read)', (await q(d1, 'pg', `SELECT p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth,
    EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) pub FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('my_event_allowance', 'set_event_limits_off') ORDER BY 1`)).rows,
  [{ proname: 'my_event_allowance', anon: false, auth: true, pub: false }, { proname: 'set_event_limits_off', anon: false, auth: true, pub: false }])
eq('after: private.event_allowance is still callable by nobody (positive control: the owner can)', (await q(d1, 'pg', `SELECT has_function_privilege('anon', '${EA}', 'EXECUTE') a, has_function_privilege('authenticated', '${EA}', 'EXECUTE') b, has_function_privilege('service_role', '${EA}', 'EXECUTE') c, has_function_privilege('postgres', '${EA}', 'EXECUTE') d`)).rows[0], { a: false, b: false, c: false, d: true })
{ const r = await applyFile(d1, dir(LIM)); ok('a re-run on the already-applied database is safe (the bodies are its own)', r.ok === true, r.msg) }
ok('the file text itself never says "monthly" outside the two column names (neutral wording)', !LIM_SQL.replace(/default_monthly|monthly_limit/g, '').match(/monthly/i) && !UNDO_SQL.replace(/default_monthly|monthly_limit/g, '').split('\n').filter(l => !l.includes('One row. write_mode')).join('\n').match(/monthly/i))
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
    const snap = async () => [await md5of(d, EA), await md5of(d, RF), await md5of(d, SM), await md5of(d, WD), await attrs(d, EA), await attrs(d, RF), await attrs(d, SM), await attrs(d, WD), await ledger(d, LIM), await hasCol(d), await commentsNow(d)]
    const before = await snap()
    refused(name, await applyFile(d, dir(LIM)), part)
    eq('  ...and nothing changed (bodies, attributes, ledger, column, comments)', await snap(), before)
  }
  const append = (fnName, sigArgs, hdr) => async d => { const s = await prosrc(d, fnName); await q(d, 'pg', `CREATE OR REPLACE FUNCTION ${sigArgs} ${hdr} AS $f$${s}${'-- tampered\n'}$f$`) }
  await refuseCase('a changed live event_allowance body (a trailing comment)',
    append(EA, 'private.event_allowance(p_uid uuid, p_place uuid, OUT used integer, OUT lim integer)', `LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''`), 'event_allowance')
  await refuseCase('a changed live request_event_fix body (a trailing comment)',
    append(RF, 'public.request_event_fix(p_id uuid, p_items jsonb, p_version integer)', `RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'request_event_fix')
  await refuseCase('a changed live submit_event body (a trailing comment)',
    append(SM, 'public.submit_event(p_id uuid)', `RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'submit_event')
  await refuseCase('a changed live withdraw_event_submission body (a trailing comment)',
    append(WD, 'public.withdraw_event_submission(p_id uuid)', `RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'withdraw_event_submission')
  await refuseCase('submit_event SECURITY INVOKER', d => q(d, 'pg', `ALTER FUNCTION ${SM} SECURITY INVOKER`), 'submit_event')
  await refuseCase('submit_event: anon holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${SM} TO anon`), 'EXECUTE')
  await refuseCase('submit_event: PUBLIC holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${SM} TO PUBLIC`), 'EXECUTE')
  await refuseCase('withdraw_event_submission SECURITY INVOKER', d => q(d, 'pg', `ALTER FUNCTION ${WD} SECURITY INVOKER`), 'withdraw_event_submission')
  await refuseCase('withdraw_event_submission another search_path', d => q(d, 'pg', `ALTER FUNCTION ${WD} SET search_path TO 'public'`), 'withdraw_event_submission')
  await refuseCase('withdraw_event_submission: authenticated lost EXECUTE', d => q(d, 'pg', `REVOKE EXECUTE ON FUNCTION ${WD} FROM authenticated`), 'EXECUTE')
  await refuseCase('withdraw_event_submission: anon holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${WD} TO anon`), 'EXECUTE')
  await refuseCase('a half-applied state: event_allowance already this file\'s body while the other three are 20261290\'s', async d => {
    const src = await prosrc(await fresh(LIM), EA)
    await q(d, 'pg', `CREATE OR REPLACE FUNCTION private.event_allowance(p_uid uuid, p_place uuid, OUT used integer, OUT lim integer) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $f$${src}$f$`)
  }, 'half-applied')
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
  await refuseCase('default_monthly already carries a comment that is not the file\'s', d => q(d, 'pg', `COMMENT ON COLUMN public.event_admin_settings.default_monthly IS 'x'`), 'default_monthly')
  await refuseCase('monthly_limit already carries a comment that is not the file\'s', d => q(d, 'pg', `COMMENT ON COLUMN public.place_event_terms.monthly_limit IS 'x'`), 'monthly_limit')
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
    const before = [await md5of(d, EA), await md5of(d, RF), await md5of(d, SM), await md5of(d, WD), await md5of(d, fn), await ledger(d, LIM)]
    ok(`control: the changed ${label} no longer hashes to the file's constant`, before[4] !== (label === 'set_event_limits_off' ? SL_NEW : MA_NEW), before[4])
    refused(`re-run with a changed live ${label} body (a trailing comment)`, await applyFile(d, dir(LIM)), 'already exists with a body that is not this file')
    eq('  ...and nothing changed (bodies, ledger)', [await md5of(d, EA), await md5of(d, RF), await md5of(d, SM), await md5of(d, WD), await md5of(d, fn), await ledger(d, LIM)], before)
  }
  // red first for the file's own proof and self-test
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(LIM, "THEN lim := NULL; END IF;\nEND\n$f$;", "THEN lim := 0; END IF;\nEND\n$f$;"))
    ok('RED FIRST for the body proof: a CREATE whose function body differs from the proof\'s edit is stopped by the proof', r.ok === false && /LIMITS_OFF: the installed private\.event_allowance is not this file's body/.test(r.msg), r.msg)
    eq('  ...and the whole file rolled back (20261290\'s body, no ledger row, no column)', [await md5of(d, EA), await ledger(d, LIM), await hasCol(d)], [EA_OLD, 0, false])
  }
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(LIM, "THEN s.owner_place_id ELSE v_place END;", "THEN v_place ELSE v_place END;"))
    ok('RED FIRST for the submit_event proof: a CREATE that counts a resend against another place is stopped by the proof', r.ok === false && /LIMITS_OFF: the installed public\.submit_event is not the previous body/.test(r.msg), r.msg)
    eq('  ...and the whole file rolled back (20261290\'s submit_event, no ledger row)', [await md5of(d, SM), await ledger(d, LIM)], [SM_OLD, 0])
  }
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(LIM, "IF s.state NOT IN ('pending', 'needs_fix') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;\n  -- back to a draft", "IF s.state NOT IN ('pending') THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;\n  -- back to a draft"))
    ok('RED FIRST for the withdraw proof: a CREATE that still refuses needs_fix is stopped by the proof', r.ok === false && /LIMITS_OFF: the installed public\.withdraw_event_submission is not the previous body/.test(r.msg), r.msg)
    eq('  ...and the whole file rolled back (20261290\'s withdraw, no ledger row)', [await md5of(d, WD), await ledger(d, LIM)], [WD_OLD, 0])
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
    const r = await applyFile(d, mutant(LIM, "'2/3/1')", "'2/3/2')"))
    ok('RED FIRST for the self-test active count: expecting the draft or the removed row to count (used 2) makes the file refuse (case 18) and roll back', r.ok === false && /LIMITS_SELFTEST: case 18/.test(r.msg), r.msg)
    eq('  ...nothing applied', [await md5of(d, SM), await ledger(d, LIM), await hasCol(d)], [SM_OLD, 0, false])
  }
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(LIM, "'SELECT coalesce(a.lim::text, ''null'') FROM private.event_allowance(NULL, NULL) a', NULL, 'null'),", "'SELECT coalesce(a.lim::text, ''null'') FROM private.event_allowance(NULL, NULL) a', NULL, '3'),"))
    ok('RED FIRST for the self-test table: expecting the number while the switch is on makes the file refuse (case 11)', r.ok === false && /LIMITS_SELFTEST: case 11/.test(r.msg), r.msg)
  }
  {
    const d = await fresh()
    const r = await applyFile(d, mutant(LIM, '18 cases passed (switch refused', '18 cases ok (switch refused'))
    ok('control: an unrelated mutation (a NOTICE text) still applies', r.ok === true, r.msg)
  }
}

console.log('\n8. the undo 20261309')
const FOUR_CHECK = async d => [await md5of(d, EA), await md5of(d, RF), await md5of(d, SM), await md5of(d, WD), await hasCol(d), await nFn(d, 'set_event_limits_off'), await nFn(d, 'my_event_allowance')]
{
  const d = await fresh(LIM)
  const a = await scenario(d)
  const attrEaNew = await attrs(d, EA), attrRfNew = await attrs(d, RF), attrSmNew = await attrs(d, SM), attrWdNew = await attrs(d, WD)
  const r = await applyFile(d, dir(UNDO_LIM))
  ok('the undo applies (with a live switch OFF and real data)', r.ok === true, r.msg)
  eq('after the undo md5(prosrc) of all four is 20261290\'s (recomputed from a database with only 20261290)', [await md5of(d, EA), await md5of(d, RF), await md5of(d, SM), await md5of(d, WD)], [EA_OLD, RF_OLD, SM_OLD, WD_OLD])
  eq('after the undo the four body texts are 20261290\'s byte for byte', [await prosrc(d, EA), await prosrc(d, RF), await prosrc(d, SM), await prosrc(d, WD)], [eaOld, rfOld, smOld, wdOld])
  eq('after the undo owner, ACL, attributes are unchanged and equal 20261290\'s', [await attrs(d, EA), await attrs(d, RF), await attrs(d, SM), await attrs(d, WD), attrEaNew, attrRfNew, attrSmNew, attrWdNew],
    [attrEaOld, attrRfOld, attrSmOld, attrWdOld, attrEaOld, attrRfOld, attrSmOld, attrWdOld])
  eq('the column and both new functions are gone, the table comment is 20261290\'s and the two column comments are gone again', [await hasCol(d), await nFn(d, 'set_event_limits_off'), await nFn(d, 'my_event_allowance'), await commentsNow(d)], [false, 0, 0, commentsOld])
  eq('the ledger: 20261308 row gone, the undo recorded', [await ledger(d, LIM), await ledger(d, UNDO_LIM)], [0, 1])
  eq('set_event_admin_settings is still one function, and admin_event_settings has no limits_off key', [await nFn(d, 'set_event_admin_settings'), 'limits_off' in (await adminSettings(d)).settings], [1, false])
  const x6 = await send(d, 'u6'), x5 = await send(d, 'u5', { place_id: a.placeA, venue_name: null, latitude: null, longitude: null })
  eq('after the undo: the limit holds again for the account and for the linked place', [x6.r.code, x5.r.code], ['LIMIT_REACHED', 'LIMIT_REACHED'])
  eq('after the undo: the stored numbers are as before', [await one(d, 'pg', `SELECT default_monthly FROM public.event_admin_settings`), (await q(d, 'pg', `SELECT monthly_limit FROM public.place_event_terms`)).rows], [1, [{ monthly_limit: 1 }]])
  const r2 = await applyFile(d, dir(LIM)); ok('20261308 applies again after the undo', r2.ok === true, r2.msg)
  eq('...and is in force again (md5s, column, functions, comments)', [...(await FOUR_CHECK(d)), (await commentsNow(d))[1]], [EA_NEW, RF_NEW, SM_NEW, WD_NEW, true, 1, 1, 'Active events at once allowed for a place with no row of its own in place_event_terms (and for an account with no place). 20261308.'])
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
    const snap = async () => [await md5of(d, EA), await md5of(d, RF), await md5of(d, SM), await md5of(d, WD), await hasCol(d), await ledger(d, LIM), await commentsNow(d)]
    const before = await snap()
    refused(name, await applyFile(d, dir(UNDO_LIM)), part)
    eq('  ...nothing changed', await snap(), before)
  }
  const tamper = (fnName, sigArgs, hdr) => async d => { const s = await prosrc(d, fnName); await q(d, 'pg', `CREATE OR REPLACE FUNCTION ${sigArgs} ${hdr} AS $f$${s}-- later change\n$f$`) }
  await t('the undo refuses when event_allowance changed after 20261308 (a later change is never overwritten)', tamper(EA, 'private.event_allowance(p_uid uuid, p_place uuid, OUT used integer, OUT lim integer)', `LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''`), 'event_allowance')
  await t('the undo refuses when submit_event changed after 20261308', tamper(SM, 'public.submit_event(p_id uuid)', `RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'submit_event')
  await t('the undo refuses when withdraw_event_submission changed after 20261308', tamper(WD, 'public.withdraw_event_submission(p_id uuid)', `RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'withdraw_event_submission')
  await t('the undo refuses when anon holds EXECUTE on submit_event', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${SM} TO anon`), 'EXECUTE')
  await t('the undo refuses when withdraw_event_submission is SECURITY INVOKER', d => q(d, 'pg', `ALTER FUNCTION ${WD} SECURITY INVOKER`), 'withdraw_event_submission')
  await t('the undo refuses when the table comment was changed after 20261308', d => q(d, 'pg', `COMMENT ON TABLE public.event_admin_settings IS 'changed later'`), 'comment')
  await t('the undo refuses when a column comment was changed after 20261308', d => q(d, 'pg', `COMMENT ON COLUMN public.place_event_terms.monthly_limit IS 'changed later'`), 'comment')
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
  eq('  ...and 20261308 is still in force (bodies, column, functions, ledger)', [...(await FOUR_CHECK(d)), await ledger(d, LIM)], [EA_NEW, RF_NEW, SM_NEW, WD_NEW, true, 1, 1, 1])
  const d5 = await fresh(LIM)
  const r5 = await applyFile(d5, mutant(UNDO_LIM, `'${WD_OLD}'`, "'00000000000000000000000000000000'"))
  ok('RED FIRST for the undo\'s own proof: a wrong withdraw hash aborts the whole undo and 20261308 stays', r5.ok === false && /UNDO_LIMITS: the restored public\.withdraw_event_submission does not hash/.test(r5.msg) && (await md5of(d5, WD)) === WD_NEW && (await ledger(d5, LIM)) === 1, r5.msg)
  const d6 = await fresh(LIM)
  const r6 = await applyFile(d6, mutant(UNDO_LIM, `COMMENT ON COLUMN public.place_event_terms.monthly_limit IS NULL;`, `COMMENT ON COLUMN public.place_event_terms.monthly_limit IS 'left behind';`))
  ok('RED FIRST for the undo\'s comment proof: a column comment left behind aborts the undo', r6.ok === false && /UNDO_LIMITS: a column comment is still there/.test(r6.msg), r6.msg)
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
  eq('RED: the row notices 20261290\'s submit_event body (the limit check gone)', await (async () => { const d = await fresh(LIM); await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.submit_event(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$${smOld}$f$`); return rows(d, TOK) })(), [false])
  eq('RED: the row notices 20261290\'s withdraw_event_submission body', await (async () => { const d = await fresh(LIM); await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.withdraw_event_submission(p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$${wdOld}$f$`); return rows(d, TOK) })(), [false])
  eq('RED: the row notices anon EXECUTE on submit_event', await mut(`GRANT EXECUTE ON FUNCTION ${SM} TO anon`), [false])
  eq('RED: the row notices a changed settings table comment', await mut(`COMMENT ON TABLE public.event_admin_settings IS 'x'`), [false])
  eq('RED: the row notices a missing column comment', await mut(`COMMENT ON COLUMN public.place_event_terms.monthly_limit IS NULL`), [false])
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
    const d5 = await fresh(LIM); await applyFile(d5, dir(UNDO_LIM)); await q(d5, 'pg', `COMMENT ON COLUMN public.event_admin_settings.default_monthly IS 'left'`)
    eq('RED: after the undo the end-state row notices a column comment left behind', await rows(d5, TOK_U), [false])
    const d6 = await fresh(LIM); await applyFile(d6, dir(UNDO_LIM)); await q(d6, 'pg', `CREATE OR REPLACE FUNCTION public.submit_event(p_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$${smOld}-- x\n$f$`)
    eq('RED: after the undo the end-state row notices a submit_event body that is not 20261290\'s', await rows(d6, TOK_U), [false])
    const d4 = await fresh(LIM); await applyFile(d4, dir(UNDO_LIM)); await applyFile(d4, dir(LIM))
    eq('after the undo and a re-apply: the 20261308 row is true and required again', [await rows(d4, TOK), await kept(d4)], [[true], ['20261290H', '20261308B', '20261308H', '20261309H']])
  }
  {
    const d = await fresh(LIM)
    await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${MIG}'; INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${UNDO}', 'x')`)
    eq('after 20261291 (undo of 20261290, recorded; 20261290 not): the 20261308 rows are dropped by the filter (the settings table is gone there)', await kept(d), ['20261309H'])
    eq('and the undo-limits end-state row stays green when 20261290 is not recorded', await rows(d, TOK_U), [true])
  }
  // 20261264 (b): the whole row (admin_event_organizers + the exact list of functions that read organizer_id), in every state it must be green in
  {
    const R64 = cut("UNION ALL SELECT '20261264_events_photos_security','admin_event_organizers: DEFINER", '-- 20261264 (c)')
    const liveList = async d => (await q(d, 'pg', `SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname, p.proname) l FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prokind = 'f' AND n.nspname IN ('public', 'private') AND p.prosrc ILIKE '%organizer_id%'`)).rows[0].l
    eq('verify_schema.sql has exactly ONE row that lists the functions reading organizer_id (no other row needs the same fix)', (VERIFY.match(/prosrc\s+I?LIKE\s+'%organizer_id%'/g) || []).length, 1)
    eq('the 20261264 (b) cut is ONE `UNION ALL SELECT` row', R64.match(/^\s*UNION ALL SELECT /gm)?.length, 1)
    eq('(i) 20261290 + 20261303 only: green', await rows(d0, R64), [true])
    const dL = await fresh(LIM)
    const live = await liveList(dL)
    console.log(`  live list with 20261308 applied: ${live}`)
    ok('(ii) the live list names private.event_allowance (it reads organizer_id = the uid passed in)', live.split(', ').includes('private.event_allowance'), live)
    eq('(ii) + 20261308: green', await rows(dL, R64), [true])
    const dU = await fresh(LIM); await applyFile(dU, dir(UNDO_LIM))
    eq('(iii) 20261308 then its undo: green', await rows(dU, R64), [true])
    const dR = await fresh(LIM); await applyFile(dR, dir(UNDO_LIM)); await applyFile(dR, dir(LIM))
    eq('(iv) 20261308, undo, 20261308 again: green', await rows(dR, R64), [true])
    const dB = await freshDb(FIXTURE)
    for (const f of BASE) { const r = await applyFile(dB, dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
    eq('(v) before 20261290 (photos-security base only; the ELSE arm): green', [await ledger(dB, MIG), await rows(dB, R64)], [0, [true]])
    // RED FIRST (a): OLD64 = the row as origin/main 22a1cd29 had it, rebuilt from R64 by removing exactly the inserted text (CI checks out depth 1: no `git show` here)
    const I1 = "                         -- 20261308 rewrites private.event_allowance(uuid,uuid)"
    const I2 = "                              || 'private.events_before_delete, "
    for (const A of [I1, I2]) if (R64.split(A).length !== 2) throw new Error('anchor not found exactly once: ' + A)
    const i1 = R64.indexOf(I1), i2 = R64.indexOf(I2)
    const OLD64a = R64.slice(0, i1) + "                         THEN 'private.events_before_delete, " + R64.slice(i2 + I2.length)
    // 20261312 later added one conditional entry (public.restore_hidden_event) to the same list: take exactly that text out again to get main's row
    const J1 = "public.remove_event, '\n", J2 = "|| 'public.start_event_edit'"
    for (const A of [J1, J2]) if (OLD64a.split(A).length !== 2) throw new Error('anchor not found exactly once: ' + A)
    const j1 = OLD64a.indexOf(J1), j2 = OLD64a.indexOf(J2)
    const OLD64 = OLD64a.slice(0, j1) + "public.remove_event, public.start_event_edit'" + OLD64a.slice(j2 + J2.length)
    // md5 of main's row text (22a1cd29), computed once from `git show 22a1cd29:supabase/verify_schema.sql`, cut from the row's first line up to the `-- 20261264 (c)` anchor
    const MAIN_ROW_MD5 = '3af8f2ae98f5a4f7b21b2e6ea84f1d2c'
    eq('OLD64 (R64 minus the inserted text) is byte-identical to origin/main 22a1cd29\'s row (md5)', createHash('md5').update(OLD64).digest('hex'), MAIN_ROW_MD5)
    console.log(`  live list with 20261308 applied (pre-fix row sees it as unexpected): ${live}`)
    eq('RED (a): main\'s pre-fix row is false with 20261308 applied', await rows(dL, OLD64), [false])
    eq('POSITIVE CONTROL for (a): main\'s pre-fix row is green without 20261308 (20261290 + 20261303 only)', await rows(d0, OLD64), [true])
    console.log(`  live list without 20261308: ${await liveList(d0)}`)
    ok('the live list without 20261308 does NOT name private.event_allowance', !(await liveList(d0)).split(', ').includes('private.event_allowance'))
    console.log(`  live list after 20261308 then undo: ${await liveList(dU)}`)
    eq('after the undo the pre-fix (main) row is green again (the old body is back)', await rows(dU, OLD64), [true])
    // RED (c): a new function reading organizer_id, in public and in private, is noticed
    for (const sch of ['public', 'private']) {
      const d = await fresh(LIM)
      await q(d, 'pg', `CREATE FUNCTION ${sch}.zz_probe() RETURNS int LANGUAGE sql AS $f$ SELECT count(*)::int FROM public.events WHERE organizer_id IS NULL $f$`)
      console.log(`  live list with a ${sch} probe: ${await liveList(d)}`)
      eq(`RED (c): a new ${sch} function that reads organizer_id is false (20261308 applied)`, [await rows(d, R64), (await liveList(d)).includes(`${sch}.zz_probe`)], [[false], true])
    }
    // RED (d): event_allowance reads organizer_id but 20261308 is not recorded
    const dC = await fresh(LIM)
    await dC.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${LIM}'`)
    console.log(`  live list, 20261308 not recorded: ${await liveList(dC)}`)
    eq('RED (d): event_allowance live, 20261308 not recorded: false', [await ledger(dC, LIM), (await liveList(dC)).includes('private.event_allowance'), await rows(dC, R64)], [0, true, [false]])
  }
}

console.log('\n11. THE ACTIVE-EVENTS RULE (20261308): what counts, what does not, what a send / withdraw does at the limit')
const fresh11 = async (more = '') => { const d = await fresh(LIM); await d.exec(OPEN_SQL); await setS(d, `write_mode = 'all', default_monthly = 50, daily_brake = 50${more}`); return d }
const usedOf = async (d, who) => (await rpc(d, who, `public.my_event_allowance()`)).used
const placeUsed = async (d, who) => (await myPlaces(d, who)).map(p => p.used)
const wd = (d, who, id) => q(d, who, `SELECT public.withdraw_event_submission('${id}')`)
const stateOf = (d, id) => one(d, 'pg', `SELECT state FROM public.event_submissions WHERE id = '${id}'`)
const reSend = async (d, who, id) => rpc(d, who, `public.submit_event('${id}')`)
const fixSub = async (d, id, items = [{ field: 'title', reason_key: 'unclear' }]) => rpc(d, 'admin', `public.request_event_fix('${id}', '${sq(JSON.stringify(items))}'::jsonb, ${await ver(d, id)})`)
const retitle = (d, who, id, t) => rpc(d, who, `public.save_event_draft('${id}', '${sq(JSON.stringify({ title: t }))}'::jsonb)`)
const publish = d => q(d, 'pg', `UPDATE storage.objects o SET bucket_id = 'event-images', name = 'organiser/' || split_part(o.name, '/', 2) || '/' || split_part(o.name, '/', 3) WHERE o.bucket_id = 'event-submissions'`)
const approveSub = async (d, id) => { await publish(d); return rpc(d, 'admin', `public.approve_event_submission('${id}', ${await ver(d, id)})`) }
const sendApproved = async (d, who, extra = {}) => { const s = await send(d, who, extra); const a = await approveSub(d, s.id); return { ...s, ev: a.event_id, a } }
const eventSql = (d, ev, set) => q(d, 'pg', `UPDATE public.events SET ${set} WHERE id = '${ev}'`)
const PLACE_X = { venue_name: null, latitude: null, longitude: null }

{
  const d = await fresh11()
  const U = () => usedOf(d, 'u6')
  eq('start: nothing sent, used 0', await U(), 0)
  const s1 = await send(d, 'u6')
  eq('a PENDING new submission counts', [s1.r.ok, s1.r.used, await U()], [true, 1, 1])
  const f1 = await fixSub(d, s1.id)
  eq('a NEEDS_FIX submission counts', [f1.err, await stateOf(d, s1.id), await U()], [undefined, 'needs_fix', 1])
  const w1 = await wd(d, 'u6', s1.id)
  eq('withdrawing it from needs_fix gives the slot back at once (state draft, used 0)', [w1.ok, await stateOf(d, s1.id), await U()], [true, 'draft', 0])
  const d0x = await draft(d, 'u6')
  eq('a DRAFT never counts (a fresh draft, and the withdrawn one)', [typeof d0x, await U()], ['string', 0])
  const s2 = await sendApproved(d, 'u6')
  eq('an APPROVED upcoming event counts, once: the approved submission itself is not counted a second time', [s2.a.kind, await stateOf(d, s2.id), await U(), (await q(d, 'pg', `SELECT count(*)::int n FROM public.events WHERE source = 'organizer'`)).rows[0].n], ['approved', 'approved', 1, 1])
  await eventSql(d, s2.ev, `hidden_at = now(), hidden_reason = 'auto_reports'`)
  eq('an approved event HIDDEN by reports still counts', await U(), 1)
  const cn = await q(d, 'u6', `SELECT public.cancel_my_event('${s2.ev}')`)
  eq('cancelling it frees the slot (status cancelled)', [cn.ok, await one(d, 'pg', `SELECT status FROM public.events WHERE id = '${s2.ev}'`), await U()], [true, 'cancelled', 0])
  const s3 = await sendApproved(d, 'u6')
  await eventSql(d, s3.ev, `start_date = now() - interval '3 days'`)
  eq('an ENDED event (start 3 days ago, no end_date: listed until 06:00 the day after) does not count', await U(), 0)
  await eventSql(d, s3.ev, `start_date = now() - interval '3 days', end_date = now() + interval '1 hour'`)
  eq('boundary: end_date one hour ahead = still active (end_date wins over the start date)', await U(), 1)
  await eventSql(d, s3.ev, `end_date = now() - interval '1 minute'`)
  eq('boundary: end_date one minute ago = ended (now() >= event_listed_until)', [await U(), await one(d, 'pg', `SELECT now() >= public.event_listed_until(e) FROM public.events e WHERE e.id = '${s3.ev}'`)], [0, true])
  const s4 = await sendApproved(d, 'u6')
  eq('control before the removal: the event counts', await U(), 1)
  const rm = await rpc(d, 'admin', `public.remove_event('${s4.ev}', 'other_reason')`)
  eq('REMOVED BY ADMIN (status cancelled + removed_by_admin): does not count; its submission is state removed', [rm.err, await one(d, 'pg', `SELECT status || '/' || removed_by_admin::text FROM public.events WHERE id = '${s4.ev}'`), await stateOf(d, s4.id), await U()], [undefined, 'cancelled/true', 'removed', 0])
  const s6 = await send(d, 'u6')
  eq('control: a pending one counts', await U(), 1)
  await rpc(d, 'admin', `public.remove_event('${s6.id}', 'other_reason', NULL, ${await ver(d, s6.id)})`)
  eq('a submission in state REMOVED does not count', [await stateOf(d, s6.id), await U()], ['removed', 0])
  const s7 = await sendApproved(d, 'u6')
  eq('control: an approved event counts', await U(), 1)
  const dl = await q(d, 'pg', `DELETE FROM public.events WHERE id = '${s7.ev}'`)
  eq('a DELETED event does not count', [dl.ok, await U()], [true, 0])
  const s8 = await sendApproved(d, 'u6')
  await q(d, 'pg', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status, source) VALUES ('${U6}', 'o', 'not an organiser event', now() + interval '3 days', 'approved', 'manual')`)
  eq('an event of another source (not an organiser event) does not count even with this organizer_id', await U(), 1)
  const ed = await rpc(d, 'u6', `public.start_event_edit('${s8.ev}')`)
  const edSend = await reSend(d, 'u6', ed)
  eq('an EDIT of a live event takes no second slot (kind edit pending: used stays 1; the edit goes through)', [typeof ed, edSend.ok, edSend.state, await U()], ['string', true, 'pending', 1])
  const cp = await rpc(d, 'u6', `public.copy_event('${s8.ev}')`)
  eq('a COPY is a draft: no slot until it is sent', [typeof cp.submission_id, await U()], ['string', 1])
  const cps = await (async () => { const path = await photo(d, U6, cp.submission_id); await rpc(d, 'u6', `public.save_event_draft('${cp.submission_id}', '${sq(JSON.stringify({ photos: [path], start_date: new Date(Date.now() + 9 * 864e5).toISOString() }))}'::jsonb)`); return reSend(d, 'u6', cp.submission_id) })()
  eq('...and takes a slot when it is sent (used 2)', [cps.ok, cps.used, await U()], [true, 2, 2])
  eq('the edit and a withdraw of the edit: withdraw from pending (edit) -> draft, count unchanged (it never counted)', [(await wd(d, 'u6', ed)).ok, await stateOf(d, ed), await U()], [true, 'draft', 2])
}

console.log('\n11b. at the limit: draft -> pending is refused, needs_fix -> pending is not, a withdraw frees the slot, other states cannot be withdrawn')
{
  const d = await fresh11()
  await setS(d, `default_monthly = 2`)
  const a = await send(d, 'u6'), b = await send(d, 'u6')
  eq('two sent (limit 2): used 2', [a.r.used, b.r.used, a.r.limit, await usedOf(d, 'u6')], [1, 2, 2, 2])
  const c = await send(d, 'u6')
  eq('a third draft -> pending is refused LIMIT_REACHED with used / limit, and stays a draft', [c.r.ok, c.r.code, c.r.used, c.r.limit, await stateOf(d, c.id)], [false, 'LIMIT_REACHED', 2, 2, 'draft'])
  await fixSub(d, a.id)
  await retitle(d, 'u6', a.id, 'A changed title')
  const ra = await reSend(d, 'u6', a.id)
  eq('a needs_fix -> pending resend at the limit SUCCEEDS (it holds its slot) and the answer carries no count (the check did not run)', [ra.ok, ra.state, ra.used ?? null, ra.limit ?? null, await usedOf(d, 'u6')], [true, 'pending', null, null, 2])
  const wB = await wd(d, 'u6', b.id)
  eq('withdraw from pending frees a slot immediately', [wB.ok, await stateOf(d, b.id), await usedOf(d, 'u6')], [true, 'draft', 1])
  const c2 = await reSend(d, 'u6', c.id)
  eq('POSITIVE CONTROL: the refused draft goes through right after (the refusal was the limit)', [c2.ok, c2.used, c2.limit], [true, 2, 2])
  const bRe = await reSend(d, 'u6', b.id)
  eq('the withdrawn one resent at the limit (draft -> pending is checked again, first_submitted_at or not): LIMIT_REACHED', [bRe.ok, bRe.code, bRe.used, bRe.limit], [false, 'LIMIT_REACHED', 2, 2])
  await fixSub(d, c.id)
  eq('request a fix on the other one: needs_fix still holds the slot', [await stateOf(d, c.id), await usedOf(d, 'u6')], ['needs_fix', 2])
  const bRe0 = await reSend(d, 'u6', b.id)
  eq('...so the withdrawn one is still refused', bRe0.code, 'LIMIT_REACHED')
  const wC = await wd(d, 'u6', c.id)
  eq('withdraw from needs_fix frees the slot immediately (draft, used 1)', [wC.ok, await stateOf(d, c.id), await usedOf(d, 'u6')], [true, 'draft', 1])
  const bRe2 = await reSend(d, 'u6', b.id)
  eq('POSITIVE CONTROL: the withdrawn one now goes through (used 2 of 2)', [bRe2.ok, bRe2.used, bRe2.limit], [true, 2, 2])
  // lowered / raised at the cap
  await setS(d, `default_monthly = 1`)
  eq('LOWERING the number leaves everything live: used 2 of 1, nothing withdrawn, nothing removed', [await usedOf(d, 'u6'), await stateOf(d, a.id), await stateOf(d, b.id), await rpc(d, 'u6', `public.my_event_allowance()`)], [2, 'pending', 'pending', { left: 0, limit: 1, used: 2 }])
  const e1 = await send(d, 'u6')
  eq('...and only the new draft -> pending send is refused (used 2, limit 1)', [e1.r.code, e1.r.used, e1.r.limit], ['LIMIT_REACHED', 2, 1])
  await wd(d, 'u6', a.id)
  eq('one withdrawn: used 1 of 1: still refused (the number is a ceiling, used must be BELOW it)', (await reSend(d, 'u6', e1.id)).code, 'LIMIT_REACHED')
  await wd(d, 'u6', b.id)
  const e2 = await reSend(d, 'u6', e1.id)
  eq('POSITIVE CONTROL: with used 0 the same draft goes through', [e2.ok, e2.used, e2.limit], [true, 1, 1])
}

console.log('\n11c. withdraw: who, which states, what is kept')
{
  const d = await fresh11()
  const a = await send(d, 'u6')
  const wdOther = await wd(d, 'u7', a.id), wdGuest = await wd(d, 'guestu6', a.id)
  ok('a stranger cannot withdraw it (NOT_FOUND), a guest claim cannot either; nothing changed', wdOther.ok === false && /NOT_FOUND/.test(wdOther.msg) && wdGuest.ok === false && (await stateOf(d, a.id)) === 'pending', JSON.stringify([wdOther, wdGuest]))
  ok('anon cannot (permission denied)', /permission denied/.test((await wd(d, 'anon', a.id)).msg ?? ''))
  eq('POSITIVE CONTROL: the author can', [(await wd(d, 'u6', a.id)).ok, await stateOf(d, a.id)], [true, 'draft'])
  const again = await wd(d, 'u6', a.id)
  ok('a draft cannot be withdrawn (NOT_EDITABLE)', again.ok === false && /NOT_EDITABLE/.test(again.msg), JSON.stringify(again))
  const ap = await sendApproved(d, 'u6')
  const wa = await wd(d, 'u6', ap.id)
  ok('an approved submission cannot be withdrawn (NOT_EDITABLE)', wa.ok === false && /NOT_EDITABLE/.test(wa.msg), JSON.stringify(wa))
  const rmv = await send(d, 'u6'); await rpc(d, 'admin', `public.remove_event('${rmv.id}', 'other_reason', NULL, ${await ver(d, rmv.id)})`)
  const wr = await wd(d, 'u6', rmv.id)
  ok('a removed submission cannot be withdrawn (NOT_EDITABLE)', wr.ok === false && /NOT_EDITABLE/.test(wr.msg), JSON.stringify(wr))
  // a place's member and the edit submission
  const ed = await rpc(d, 'u6', `public.start_event_edit('${ap.ev}')`)
  await reSend(d, 'u6', ed)
  eq('an EDIT submission: withdraw from pending -> draft', [(await wd(d, 'u6', ed)).ok, await stateOf(d, ed)], [true, 'draft'])
  await reSend(d, 'u6', ed); await fixSub(d, ed)
  eq('an EDIT submission: withdraw from needs_fix -> draft', [await stateOf(d, ed), (await wd(d, 'u6', ed)).ok, await stateOf(d, ed)], ['needs_fix', true, 'draft'])
  // urgent / warned stamps
  const s = await send(d, 'u6')
  await q(d, 'pg', `UPDATE public.event_submissions SET warned_at = now(), urgent_alerted_at = now() WHERE id = '${s.id}'`)
  await wd(d, 'u6', s.id)
  eq('the warned / urgent stamps reset on a withdraw from pending (as before)', (await q(d, 'pg', `SELECT warned_at IS NULL w, urgent_alerted_at IS NULL u FROM public.event_submissions WHERE id = '${s.id}'`)).rows[0], { w: true, u: true })
  const s2 = await send(d, 'u6'); await fixSub(d, s2.id)
  await q(d, 'pg', `UPDATE public.event_submissions SET warned_at = now(), urgent_alerted_at = now() WHERE id = '${s2.id}'`)
  await wd(d, 'u6', s2.id)
  eq('...and on a withdraw from needs_fix', (await q(d, 'pg', `SELECT warned_at IS NULL w, urgent_alerted_at IS NULL u FROM public.event_submissions WHERE id = '${s2.id}'`)).rows[0], { w: true, u: true })
  // fix items on a withdraw from needs_fix: the whole list moves to prev_fix_items, as a resend does
  const items = id => q(d, 'pg', `SELECT fix_items f, prev_fix_items p, fixed_other o FROM public.event_submissions WHERE id = '${id}'`).then(r => r.rows[0])
  const O = { field: 'other', reason_key: 'other', note_tr: 'Merhaba', note_en: 'Hello' }, T = { field: 'title', reason_key: 'unclear' }
  const g1 = await send(d, 'u6'); await fixSub(d, g1.id, [O]); await wd(d, 'u6', g1.id)
  const i1 = await items(g1.id)
  eq('only an unticked "other": fix_items empty, the item is in prev_fix_items, no tick', [i1.f, i1.p.map(x => x.field), i1.o], [[], ['other'], false])
  eq('...and the resend is not stuck on it (no dead end)', (await reSend(d, 'u6', g1.id)).ok, true)
  const g2 = await send(d, 'u6'); await fixSub(d, g2.id, [T, O]); await wd(d, 'u6', g2.id)
  const i2 = await items(g2.id)
  eq('title + other: the whole list moved: fix_items empty, prev_fix_items holds both', [i2.f, i2.p.map(x => x.field)], [[], ['title', 'other']])
  const r2 = await reSend(d, 'u6', g2.id)
  eq('the resend is NOT blocked by FIX_INCOMPLETE (the admin reviews it fresh)', [r2.ok, r2.code ?? null], [true, null])
  const g3 = await send(d, 'u6'); await fixSub(d, g3.id, [O])
  await rpc(d, 'u6', `public.save_event_draft('${g3.id}', '{"fixed_other": true}'::jsonb)`)
  await wd(d, 'u6', g3.id)
  const i3 = await items(g3.id)
  eq('a TICKED "other" moves too: fix_items empty, prev_fix_items holds it, the tick is reset', [i3.f, i3.p.map(x => x.field), i3.o], [[], ['other'], false])
  eq('...and the resend goes through', (await reSend(d, 'u6', g3.id)).ok, true)
  const g4 = await send(d, 'u6'); const before4 = await items(g4.id); await wd(d, 'u6', g4.id)
  eq('a withdraw from pending changes no fix item (there are none)', [await items(g4.id)], [before4])
  const i5 = await items(g3.id)
  eq('after a resend the fix items stay cleared and prev_fix_items keeps the list', [i5.f, i5.p.map(x => x.field), i5.o], [[], ['other'], false])
}

console.log('\n11d. place and account are counted apart, both ways')
{
  const d = await fresh11()
  const placeA = await mkPlace(d, 'Counted venue')
  await rpc(d, 'admin', `public.admin_link_place('${placeA}', '${U5}')`)
  await rpc(d, 'admin', `public.set_place_terms('${placeA}', false, 2, false)`)
  await send(d, 'u5', { place_id: placeA, ...PLACE_X }); await send(d, 'u5', { place_id: placeA, ...PLACE_X })
  eq('two sends for the place: the place has used 2 of 2, the member\'s own no-place allowance is untouched (used 0)', [await placeUsed(d, 'u5'), await usedOf(d, 'u5')], [[2], 0])
  const third = await send(d, 'u5', { place_id: placeA, ...PLACE_X })
  eq('a third send for the place is refused (used 2, limit 2)', [third.r.code, third.r.used, third.r.limit], ['LIMIT_REACHED', 2, 2])
  const own = await send(d, 'u5')
  eq('...while the same member sends for their own account fine: own used 1, place still 2', [own.r.ok, own.r.used, own.r.limit, await usedOf(d, 'u5'), await placeUsed(d, 'u5')], [true, 1, 50, 1, [2]])
  const placeRow = await one(d, 'pg', `SELECT id FROM public.event_submissions WHERE owner_place_id = '${placeA}' AND state = 'pending' ORDER BY first_submitted_at LIMIT 1`)
  const ap2 = await approveSub(d, placeRow)
  eq('approving a place\'s pending row: place used unchanged (2), its event is owned by the place (owner_place_id) and NOT counted for the member\'s own account (still 1)', [ap2.err, await placeUsed(d, 'u5'), await usedOf(d, 'u5'), await one(d, 'pg', `SELECT owner_place_id = '${placeA}' FROM public.events WHERE id = '${ap2.event_id}'`)], [undefined, [2], 1, true])
  await eventSql(d, ap2.event_id, `hidden_at = now(), hidden_reason = 'auto_reports'`)
  eq('a place event hidden by reports still counts for the place', await placeUsed(d, 'u5'), [2])
  await eventSql(d, ap2.event_id, `start_date = now() - interval '5 days'`)
  eq('...and once it has ended it frees the place slot (used 1) without touching the account', [await placeUsed(d, 'u5'), await usedOf(d, 'u5')], [[1], 1])
  eq('another account (u7) is unaffected by both', await usedOf(d, 'u7'), 0)
  const un = await send(d, 'u7')
  eq('an account\'s own approved event counts for the account, not for the place', [un.r.ok, (await approveSub(d, un.id)).err, await usedOf(d, 'u7'), await placeUsed(d, 'u5')], [true, undefined, 1, [1]])
}

console.log('\n11e. a resend is counted against the slot the row occupies (its own owner, else the account); ownership never changes')
{
  const d = await fresh11()
  const placeX = await mkPlace(d, 'Venue X')
  const s = await send(d, 'u5', { place_id: placeX, ...PLACE_X })
  eq('u5 is no member of the venue: the send is for the account (owner_place_id null), own used 1', [s.r.ok, await one(d, 'pg', `SELECT owner_place_id IS NULL FROM public.event_submissions WHERE id = '${s.id}'`), await usedOf(d, 'u5')], [true, true, 1])
  await wd(d, 'u5', s.id)
  await rpc(d, 'admin', `public.admin_link_place('${placeX}', '${U5}')`)
  await rpc(d, 'admin', `public.set_place_terms('${placeX}', false, 0, false)`)
  const r1 = await reSend(d, 'u5', s.id)
  eq('u5 is now a member of a place with limit 0: the resend is counted against the ACCOUNT (goes through), owner_place_id still NULL, the place count unchanged (0)', [r1.ok, r1.used, r1.limit, await one(d, 'pg', `SELECT owner_place_id IS NULL FROM public.event_submissions WHERE id = '${s.id}'`), await placeUsed(d, 'u5'), await usedOf(d, 'u5')], [true, 1, 50, true, [0], 1])
}

console.log('\n11f. the daily brake is unchanged and separate from the limit')
{
  const d = await fresh11()
  await setS(d, `daily_brake = 1`)
  const a = await send(d, 'u6'), b = await send(d, 'u6')
  eq('brake 1: the first first-send passes, the second is DAILY_BRAKE (limit 50, used 1: the brake, not the limit, refused)', [a.r.ok, b.r.code, await usedOf(d, 'u6')], [true, 'DAILY_BRAKE', 1])
  await setS(d, `daily_brake = 5`)
  eq('POSITIVE CONTROL: raise the brake and the same draft goes through', (await reSend(d, 'u6', b.id)).ok, true)
  await setS(d, `daily_brake = 2`)
  await wd(d, 'u6', a.id)
  const ra = await reSend(d, 'u6', a.id)
  eq('brake exhausted (2 first sends today): a withdrawn event is resent anyway (the brake counts first sends only, by first_submitted_at)', [ra.ok, await usedOf(d, 'u6')], [true, 2])
  const c = await send(d, 'u6')
  eq('...while a third first send is refused by the brake', c.r.code, 'DAILY_BRAKE')
  await setS(d, `default_monthly = 2, daily_brake = 50`)
  const c2 = await reSend(d, 'u6', c.id)
  eq('and with the brake out of the way the LIMIT answers instead (used 2 of 2)', [c2.code, c2.used, c2.limit], ['LIMIT_REACHED', 2, 2])
}

console.log('\n11g. switch on / off with the new count')
{
  const d = await fresh11()
  await setS(d, `default_monthly = 1`)
  const a = await send(d, 'u6'); const b = await send(d, 'u6')
  eq('limit 1: the second is refused', b.r.code, 'LIMIT_REACHED')
  await rpc(d, 'admin', `public.set_event_limits_off(true)`)
  const b2 = await reSend(d, 'u6', b.id)
  eq('switch ON: it goes through (limit null in the answer), used 2', [b2.ok, b2.used, b2.limit, await rpc(d, 'u6', `public.my_event_allowance()`)], [true, 2, null, { left: null, limit: null, used: 2 }])
  await rpc(d, 'admin', `public.set_event_limits_off(false)`)
  eq('switch OFF again: live ones untouched (used 2 of 1), numbers back', [await stateOf(d, a.id), await stateOf(d, b.id), await rpc(d, 'u6', `public.my_event_allowance()`)], ['pending', 'pending', { left: 0, limit: 1, used: 2 }])
  const c = await send(d, 'u6')
  eq('...and a new send is refused again; withdrawing both lets one through', [c.r.code, (await wd(d, 'u6', a.id)).ok, (await wd(d, 'u6', b.id)).ok, (await reSend(d, 'u6', c.id)).ok], ['LIMIT_REACHED', true, true, true])
}

console.log(`\n${nOk} passed, ${bad} failed`)
process.exit(bad ? 1 : 0)
