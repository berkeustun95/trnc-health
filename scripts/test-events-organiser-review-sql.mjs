// 20261312 (Events organiser, admin review: the C5 gate, the approval lock opens, remove_event reasons + notes, restore answers the organiser, the previous fix list on a resend,
// the removal reason on the organiser's own rows) and its held undo 20261313 against the PGlite harness (PostgreSQL 18; prod is 17.6).
// Fixture: scripts/lib/events-organiser-fixture.mjs (fabricated accounts only).
//
// THE QUESTION: with only 20261290 + 20261303 + 20261308 applied every approval raises APPROVALS_LOCKED, remove_event takes any key and an optional note, restore_hidden_event answers nothing, the queue
// has no previous fix list, the organiser's rows carry no removal reason. After 20261312: the file REFUSES (nothing applied, no override) until a real reminder run after the #842 deploy AND the 25 December
// weekend digest have sent a push; then the lock is open (true, CHECK gone) and approve works; remove_event has the 6 reasons and the note contract; restore names the organiser; the queue says
// "changed" per previous fix item; only the row's own organiser sees the removal reason. The file also refuses when a live body / attribute / privilege is not what it was written against; the held
// undo puts every old body, signature and the lock back byte for byte and refuses a later change; the verify_schema.sql pieces read right in every state.
// The hashes are not trusted from the files: every md5 is recomputed here by applying 20261290 (and then 20261312) and compared with the constants the files carry.
// REVIEW_FILE=<path> runs the harness against another copy of 20261312 (used to show the red-first runs against a deliberately broken scratch copy).
// NOT evidence of: PostgREST / the app, PG 17 renderings of pg_get_functiondef.
// Run by hand: node scripts/test-events-organiser-review-sql.mjs
import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
import { FIXTURE, dir, SOC1, SOC2, P1, PC, MIG, CUST, ADMIN, U5, U6, U7 } from './lib/events-organiser-fixture.mjs'

const AGE = '20261303_events_organiser_agegap.sql', LIM = '20261308_events_organiser_limits.sql'
const REV = '20261312_events_organiser_review.sql', UNDO_REV = '20261313_undo_events_organiser_review.sql'
const REV_PATH = process.env.REVIEW_FILE || dir(REV)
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
  try {
    if (who === 'pg' && !/^\s*(SELECT|WITH)\b/i.test(sql) && /;\s*\S/.test(sql)) { await d.exec(sql); return { ok: true, rows: [] } }
    const r = await d.query(sql); return { ok: true, rows: r.rows }
  }
  catch (e) { if (who === 'pg') throw new Error(`setup statement failed: ${String(e.message || e).split('\n')[0]} | ${sql.slice(0, 80)}`); return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}
const one = async (d, who, sql) => { const r = await q(d, who, sql); return r.ok ? Object.values(r.rows[0] ?? {})[0] : `ERR ${r.msg}` }
const rpc = async (d, who, call) => { const r = await q(d, who, `SELECT ${call} AS v`); return r.ok ? r.rows[0].v : { err: r.msg } }
const BASE = [SOC1, SOC2, P1, PC]
// weekend_digest_runs exactly as 20261175 creates it (the fixture does not apply that file)
const DIGEST_DDL = `CREATE TABLE IF NOT EXISTS public.weekend_digest_runs (
  id bigint GENERATED ALWAYS AS IDENTITY, started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, mode text NOT NULL DEFAULT 'all', outcome text NOT NULL DEFAULT 'running',
  events int NOT NULL DEFAULT 0, notified int NOT NULL DEFAULT 0, notif_batches_failed int NOT NULL DEFAULT 0, push_attempted int NOT NULL DEFAULT 0, push_ok int NOT NULL DEFAULT 0,
  push_errors int NOT NULL DEFAULT 0, error_kinds jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT weekend_digest_runs_pkey PRIMARY KEY (id), CONSTRAINT weekend_digest_runs_mode_check CHECK (mode IN ('all', 'testers')),
  CONSTRAINT weekend_digest_runs_outcome_check CHECK (outcome IN ('running', 'sent', 'partial', 'push_failed', 'no_events', 'no_profiles', 'events_query_failed', 'profiles_query_failed')),
  CONSTRAINT weekend_digest_runs_counts_check CHECK (events >= 0 AND notified >= 0 AND notif_batches_failed >= 0 AND push_attempted >= 0 AND push_ok >= 0 AND push_errors >= 0 AND push_ok + push_errors <= push_attempted));
ALTER TABLE public.weekend_digest_runs ENABLE ROW LEVEL SECURITY; REVOKE ALL ON TABLE public.weekend_digest_runs FROM anon, authenticated;`
const RUN_R = (at, outcome, ok_) => `INSERT INTO public.event_reminder_runs (started_at, outcome, push_attempted, push_ok) VALUES ('${at}', '${outcome}', 5, ${ok_});`
const RUN_D = (at, mode, outcome, ok_) => `INSERT INTO public.weekend_digest_runs (mode, started_at, outcome, push_attempted, push_ok) VALUES ('${mode}', '${at}', '${outcome}', 5, ${ok_});`
const GATE_OK = RUN_R('2026-12-20 19:07:00+00', 'sent', 2) + RUN_D('2026-12-25 15:00:00+00', 'all', 'partial', 1)
// a database in the state "20261290 + 20261303 + 20261308"; gate = the two qualifying runs present
const fresh = async (gate = true, ...more) => {
  const d = await freshDb(FIXTURE)
  for (const f of [...BASE, MIG, AGE, LIM]) { const r = await applyFile(d, dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  await d.exec(DIGEST_DDL)
  if (gate) await d.exec(GATE_OK)
  for (const f of more) { const r = await applyFile(d, f.includes('/') ? f : dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  return d
}
const RM_OLD = 'public.remove_event(uuid,text,text,integer)', RM_NEW = 'public.remove_event(uuid,text,text,integer,text,text)', RS = 'public.restore_hidden_event(uuid)'
const QU = 'public.admin_event_review_queue()', HI = 'public.admin_hidden_events()', MS = 'public.my_event_submissions()', AP = 'public.approve_event_submission(uuid,integer)'
const prosrc = async (d, fn) => (await d.query(`SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('${fn}')`)).rows[0]?.prosrc ?? '<absent>'
const md5of = async (d, fn) => (await d.query(`SELECT md5(prosrc) m FROM pg_proc WHERE oid = to_regprocedure('${fn}')`)).rows[0]?.m ?? '<absent>'
const attrs = async (d, fn) => (await d.query(`SELECT concat_ws('|', prosecdef, provolatile, coalesce(proconfig::text,'<null>'), (SELECT coalesce(string_agg(x::text, ',' ORDER BY x::text), '') FROM unnest(proacl) x), pg_get_userbyid(proowner),
  prorettype::regtype::text, (SELECT lanname FROM pg_language WHERE oid = prolang), coalesce(obj_description(oid,'pg_proc'),'<null>'), pg_get_function_arguments(oid)) a FROM pg_proc WHERE oid = to_regprocedure('${fn}')`)).rows[0]?.a ?? '<absent>'
const ledger = async (d, f) => (await d.query(`SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${f}'`)).rows[0].n
const nFn = async (d, name) => (await d.query(`SELECT count(*)::int n FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '${name}'`)).rows[0].n
const lockState = async d => (await d.query(`SELECT (SELECT approvals_open FROM public.event_admin_settings WHERE id) AS open_, (SELECT count(*)::int FROM pg_constraint WHERE conrelid = 'public.event_admin_settings'::regclass AND conname = 'event_admin_settings_approvals_locked') AS chk`)).rows[0]
const FIVE_OLD = [RM_OLD, RS, QU, HI, MS], FIVE_NEW = [RM_NEW, RS, QU, HI, MS]
const snap = async (d, five) => [...await Promise.all(five.map(f => md5of(d, f))), JSON.stringify(await lockState(d)), await ledger(d, REV)]

const REV_SQL = readFileSync(REV_PATH, 'utf8'), UNDO_SQL = readFileSync(dir(UNDO_REV), 'utf8')
const constOf = (sql, name) => new RegExp(`${name} constant text := '([0-9a-f]{32})'`).exec(sql)?.[1]
const K = { rm: 'v_rm', rs: 'v_rs', qu: 'v_qu', hi: 'v_hi', ms: 'v_ms' }
const OLDH = Object.fromEntries(Object.entries(K).map(([k, v]) => [k, constOf(REV_SQL, `${v}_old_md5`)]))
const NEWH = Object.fromEntries(Object.entries(K).map(([k, v]) => [k, constOf(REV_SQL, `${v}_new_md5`)]))
const VERIFY = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')

console.log('1. the hashes the files carry are the ones 20261290 / 20261312 really produce')
const d0 = await fresh()
const old = { rm: await prosrc(d0, RM_OLD), rs: await prosrc(d0, RS), qu: await prosrc(d0, QU), hi: await prosrc(d0, HI), ms: await prosrc(d0, MS) }
const attrOld = { rm: await attrs(d0, RM_OLD), rs: await attrs(d0, RS), qu: await attrs(d0, QU), hi: await attrs(d0, HI), ms: await attrs(d0, MS) }
const apOld = await prosrc(d0, AP), apAttrOld = await attrs(d0, AP)
eq('20261312 carries md5(prosrc) of the five bodies as 20261290 installs them (recomputed)', OLDH, { rm: await md5of(d0, RM_OLD), rs: await md5of(d0, RS), qu: await md5of(d0, QU), hi: await md5of(d0, HI), ms: await md5of(d0, MS) })
const cutBody = head => { const s = readFileSync(dir(MIG), 'utf8'); const a = s.indexOf(head); const b = s.indexOf('AS $f$', a) + 6; const c = s.indexOf('\n$f$;', b); return s.slice(b, c + 1) }
eq('20261290 carries the SAME five texts the hashes were taken from', [cutBody('CREATE OR REPLACE FUNCTION public.remove_event('), cutBody('CREATE OR REPLACE FUNCTION public.restore_hidden_event('), cutBody('CREATE OR REPLACE FUNCTION public.admin_event_review_queue('),
  cutBody('CREATE OR REPLACE FUNCTION public.admin_hidden_events('), cutBody('CREATE OR REPLACE FUNCTION public.my_event_submissions(')], [old.rm, old.rs, old.qu, old.hi, old.ms])
eq('the undo carries the five 20261290 hashes (as its restore target) and the five 20261312 hashes (as its precondition)',
  [UNDO_SQL.match(/'[0-9a-f]{32}', '[sv]', '(jsonb|void)'\)/g)?.length, ...Object.values(OLDH).map(h => UNDO_SQL.includes(`'${h}'`)), ...Object.values(NEWH).map(h => UNDO_SQL.includes(`'${h}'`))], [10, true, true, true, true, true, true, true, true, true, true])
eq('no later migration replaced any of the five: only 20261290 / 20261291 / 20261312 / 20261313 define them', readdirSync(dir('.')).filter(f => f.endsWith('.sql') && /CREATE (OR REPLACE )?FUNCTION public\.(remove_event|restore_hidden_event|admin_event_review_queue|admin_hidden_events|my_event_submissions)\(/.test(readFileSync(dir(f), 'utf8'))).sort(),
  [MIG, REV, UNDO_REV])

console.log('\n2. RED FIRST: on 20261290 + 20261303 + 20261308 every approval is locked, remove takes any key, restore answers nothing, the queue has no previous fix list')
{
  const d = d0
  eq('before: the lock is closed (false + CHECK)', await lockState(d), { open_: false, chk: 1 })
  eq('before: an approval raises APPROVALS_LOCKED', (await rpc(d, 'admin', `public.approve_event_submission('${U5}', 1)`)).err, 'APPROVALS_LOCKED')
  eq('before: remove_event has the 4-argument form; a preset with no note and an unknown reason key are both accepted past the argument checks (NOT_FOUND, not BAD_ITEMS)',
    [await nFn(d, 'remove_event'), (await rpc(d, 'admin', `public.remove_event('${U5}', 'spam')`)).err, (await rpc(d, 'admin', `public.remove_event('${U5}', 'any_key')`)).err], [1, 'NOT_FOUND', 'NOT_FOUND'])
  eq('before: restore_hidden_event returns void', (await d.query(`SELECT prorettype::regtype::text t FROM pg_proc WHERE oid = to_regprocedure('${RS}')`)).rows[0].t, 'void')
  eq('before: the queue and the hidden list have no new keys in their bodies', [old.qu.includes('prev_fix_items'), old.hi.includes('going'), old.ms.includes('admin_reason')], [false, false, false])
}

console.log('\n3. THE C5 GATE: the file is refused (nothing applied) unless BOTH runs exist; no way around it')
{
  const gateCase = async (name, runs, part) => {
    const d = await fresh(false); await d.exec(runs)
    const before = await snap(d, FIVE_OLD)
    refused(name, await applyFile(d, REV_PATH), part)
    eq('  ...nothing changed (five bodies, lock, ledger)', await snap(d, FIVE_OLD), before)
    return d
  }
  const RD = 'no event-reminder run', DG = 'weekend digest of Friday 25 December'
  await gateCase('NO qualifying run at all: refused at the reminder gate', '', RD)
  await gateCase('only the reminder run exists (no digest): refused at the digest gate', RUN_R('2026-12-20 19:07:00+00', 'sent', 2), DG)
  await gateCase('only the digest run exists (no reminder run): refused at the reminder gate', RUN_D('2026-12-25 15:00:00+00', 'all', 'sent', 2), RD)
  await gateCase('a reminder run one second before the #842 deploy does not count', RUN_R('2026-12-20 19:06:59+00', 'sent', 2) + RUN_D('2026-12-25 15:00:00+00', 'all', 'sent', 2), RD)
  await gateCase('a reminder run that sent nothing (nothing_due, 0 pushes) does not count', RUN_R('2026-12-21 10:00:00+00', 'nothing_due', 0) + RUN_D('2026-12-25 15:00:00+00', 'all', 'sent', 2), RD)
  await gateCase('a reminder run marked sent with 0 pushes accepted does not count', RUN_R('2026-12-21 10:00:00+00', 'sent', 0) + RUN_D('2026-12-25 15:00:00+00', 'all', 'sent', 2), RD)
  await gateCase('a reminder run with outcome push_failed does not count', RUN_R('2026-12-21 10:00:00+00', 'push_failed', 1) + RUN_D('2026-12-25 15:00:00+00', 'all', 'sent', 2), RD)
  await gateCase('a digest run in mode testers does not count', RUN_R('2026-12-20 19:07:00+00', 'sent', 2) + RUN_D('2026-12-25 15:30:00+00', 'testers', 'sent', 2), DG)
  await gateCase('a digest run one second before 25 Dec 15:00 UTC does not count', RUN_R('2026-12-20 19:07:00+00', 'sent', 2) + RUN_D('2026-12-25 14:59:59+00', 'all', 'sent', 2), DG)
  await gateCase('a digest run that sent nothing (0 pushes) does not count', RUN_R('2026-12-20 19:07:00+00', 'sent', 2) + RUN_D('2026-12-25 15:30:00+00', 'all', 'sent', 0), DG)
  await gateCase('a digest run with outcome push_failed does not count', RUN_R('2026-12-20 19:07:00+00', 'sent', 2) + RUN_D('2026-12-25 15:30:00+00', 'all', 'push_failed', 1), DG)
  const d = await fresh(false)
  await d.exec(RUN_R('2026-12-20 19:07:00+00', 'partial', 1) + RUN_D('2026-12-25 15:00:00+00', 'all', 'partial', 1))
  const r = await applyFile(d, REV_PATH)
  ok('POSITIVE CONTROL: both runs exactly on their boundaries (19:07:00 / 15:00:00, outcome partial, one push each) pass the gate and the file applies', r.ok === true, r.msg)
  ok('the two gate messages print no count and no id (only the dates)', REV_SQL.match(/REFUSING \(C5 gate\)[^']*/g).length === 2 && !/\d/.test(REV_SQL.match(/REFUSING \(C5 gate\)[^']*/g).join(' ').replace(/C5|#842|2026-12-20 19:07 UTC|25 December 2026|17:03/g, '')))
}

console.log('\n4. apply 20261312 on a database with real state (its own 42-case self-test runs inside)')
const d1 = await fresh()
const apAclBefore = apAttrOld
const r1 = await applyFile(d1, REV_PATH)
ok('20261312 applies (pre-flight, gate, lock, bodies, proof, self-test, rollback checks)', r1.ok === true, r1.msg)
eq('the ledger records it', await ledger(d1, REV), 1)
eq('after: md5(prosrc) of the five bodies are the constants the file carries', [await md5of(d1, RM_NEW), await md5of(d1, RS), await md5of(d1, QU), await md5of(d1, HI), await md5of(d1, MS)], [NEWH.rm, NEWH.rs, NEWH.qu, NEWH.hi, NEWH.ms])
eq('after: the lock is OPEN: approvals_open true and its CHECK is gone', await lockState(d1), { open_: true, chk: 0 })
eq('after: approve_event_submission is byte for byte what it was (body, owner, ACL, attributes)', [await prosrc(d1, AP), await attrs(d1, AP)], [apOld, apAclBefore])
eq('after: remove_event: exactly one function, the 6-argument one; the old signature is gone', [await nFn(d1, 'remove_event'), (await d1.query(`SELECT to_regprocedure('${RM_OLD}') IS NULL a, to_regprocedure('${RM_NEW}') IS NOT NULL b`)).rows[0]], [1, { a: true, b: true }])
eq('after: restore_hidden_event: exactly one function, returns jsonb', [await nFn(d1, 'restore_hidden_event'), (await d1.query(`SELECT prorettype::regtype::text t FROM pg_proc WHERE oid = to_regprocedure('${RS}')`)).rows[0].t], [1, 'jsonb'])
{
  // owner, ACL, volatility, language, search_path of the three CREATE OR REPLACE ones and of the two re-created ones equal what 20261290 gave them (arguments / return type differ by design)
  const strip = a => a.split('|').slice(0, 5).join('|')
  eq('after: attributes (DEFINER, volatility, search_path, ACL, owner) of the five equal 20261290\'s', [await attrs(d1, RM_NEW), await attrs(d1, RS), await attrs(d1, QU), await attrs(d1, HI), await attrs(d1, MS)].map(strip),
    [attrOld.rm, attrOld.rs, attrOld.qu, attrOld.hi, attrOld.ms].map(strip))
  eq('after: EXECUTE on the five: authenticated yes, anon no, PUBLIC no (catalog read)', (await q(d1, 'pg', `SELECT p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth,
      EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) pub FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('remove_event','restore_hidden_event','admin_event_review_queue','admin_hidden_events','my_event_submissions') ORDER BY 1`)).rows,
    ['admin_event_review_queue', 'admin_hidden_events', 'my_event_submissions', 'remove_event', 'restore_hidden_event'].map(proname => ({ proname, anon: false, auth: true, pub: false })))
}
{ const r = await applyFile(d1, REV_PATH); ok('a re-run on the already-applied database is safe (the bodies are its own, the lock is already open)', r.ok === true, r.msg) }
eq('the self-test left no fabricated account or log row behind', [(await q(d1, 'pg', `SELECT count(*)::int n FROM auth.users WHERE email LIKE 'selftest-review-%'`)).rows[0].n, (await q(d1, 'pg', `SELECT count(*)::int n FROM public.event_review_log WHERE action IN ('remove','restore','fix')`)).rows[0].n], [0, 0])
ok('the file text never names the limits switch or a payment word', !/limits_off|payment|deposit|refund/i.test(REV_SQL + UNDO_SQL))
ok('the file prints no email, no uuid literal (fabricated accounts use gen_random_uuid())', !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(REV_SQL + UNDO_SQL))

console.log('\n5. every new body is 20261290\'s plus the intended edits only (typed here, not read from the file); remove / restore are pinned by behaviour + md5')
{
  const edit = (o, pairs) => pairs.reduce((b, [f, t]) => { if (b.split(f).length !== 2) throw new Error('anchor ' + f); return b.replace(f, t) }, o)
  const wantQu = edit(old.qu, [[`             'live', CASE WHEN s.kind = 'edit' THEN`, `             'prev_fix_items', coalesce((SELECT jsonb_agg(i || jsonb_build_object('changed', CASE WHEN i ->> 'field' = 'other' THEN NULL
                                                                                                  ELSE private.event_field_hash(s, i ->> 'field') IS DISTINCT FROM (i ->> 'before_hash') END) ORDER BY o)
                                           FROM jsonb_array_elements(s.prev_fix_items) WITH ORDINALITY x(i, o)), '[]'::jsonb),
             'resent', jsonb_array_length(s.prev_fix_items) > 0,
             'last_fix_at', (SELECT l.at FROM public.event_review_log l WHERE l.submission_id = s.id AND l.action = 'fix' ORDER BY l.id DESC LIMIT 1),
             'last_fix_by_me', coalesce((SELECT l.actor IS NOT DISTINCT FROM auth.uid() FROM public.event_review_log l WHERE l.submission_id = s.id AND l.action = 'fix' ORDER BY l.id DESC LIMIT 1), false),
             'owner_place_name', (SELECT op.name FROM public.places op WHERE op.id = s.owner_place_id),
             'live', CASE WHEN s.kind = 'edit' THEN`]])
  const wantHi = edit(old.hi, [[`'organizer_id', e.organizer_id, 'owner_place_id', e.owner_place_id,\n`, `'organizer_id', e.organizer_id, 'owner_place_id', e.owner_place_id,
             'location', e.location, 'organizer_name', e.organizer_name,
             'owner_place_name', (SELECT op.name FROM public.places op WHERE op.id = e.owner_place_id),
             'going', (SELECT count(*)::int FROM public.event_going g WHERE g.event_id = e.id AND g.user_id IS DISTINCT FROM e.organizer_id),\n`]])
  const sel = k => `(SELECT l.detail ->> '${k}' FROM public.event_review_log l WHERE l.%S AND l.action = 'remove' ORDER BY l.id DESC LIMIT 1)`
  const wantMs = edit(old.ms, [
    [`l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END)`, `l.action = 'remove' ORDER BY l.id DESC LIMIT 1) END,
             'admin_reason', CASE WHEN e.removed_by_admin THEN ${sel('reason').replace('%S', 'event_id = e.id')} END,
             'admin_note_tr', CASE WHEN e.removed_by_admin THEN ${sel('note_tr').replace('%S', 'event_id = e.id')} END,
             'admin_note_en', CASE WHEN e.removed_by_admin THEN ${sel('note_en').replace('%S', 'event_id = e.id')} END)`],
    [`l.action IN ('fix', 'remove') ORDER BY l.id DESC LIMIT 1)) AS j`, `l.action IN ('fix', 'remove') ORDER BY l.id DESC LIMIT 1),
             'admin_reason', CASE WHEN s.state = 'removed' THEN ${sel('reason').replace('%S', 'submission_id = s.id')} END,
             'admin_note_tr', CASE WHEN s.state = 'removed' THEN ${sel('note_tr').replace('%S', 'submission_id = s.id')} END,
             'admin_note_en', CASE WHEN s.state = 'removed' THEN ${sel('note_en').replace('%S', 'submission_id = s.id')} END) AS j`]])
  eq('admin_event_review_queue = 20261290\'s body + the five keys', await prosrc(d1, QU), wantQu)
  eq('admin_hidden_events = 20261290\'s body + the four keys', await prosrc(d1, HI), wantHi)
  eq('my_event_submissions = 20261290\'s body + the three keys in each branch', await prosrc(d1, MS), wantMs)
  const rm = await prosrc(d1, RM_NEW), rs = await prosrc(d1, RS)
  eq('remove_event keeps every 20261290 statement on a live event (hide, submissions, reports) and adds exactly one INSERT (to_private, cancelled)',
    ['UPDATE public.events SET status = \'cancelled\', removed_by_admin = true WHERE id = e.id;', 'DELETE FROM public.event_submissions WHERE event_id = e.id AND kind = \'edit\' AND state IN (\'draft\', \'pending\', \'needs_fix\');', 'UPDATE public.content_reports SET status = \'actioned\'']
      .map(x => rm.includes(x)).concat([rm.split('INSERT INTO').length - 1, rm.includes("(e.id, 'to_private', 'cancelled')")]), [true, true, true, 1, true])
  eq('restore_hidden_event keeps the 20261290 statements and adds only the RETURN (same checks, same photo move to_public, same log row)',
    [rs.includes("IF NOT FOUND OR e.hidden_at IS NULL OR e.removed_by_admin OR e.status IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'NOT_EDITABLE'; END IF;"), rs.includes("(e.id, 'to_public', 'restored')"), rs.includes("'restore', '{}'::jsonb"), rs.includes("RETURN jsonb_build_object('author_id', e.organizer_id, 'kind', 'restored', 'title', e.title);")], [true, true, true, true])
}

console.log('\n6. behaviour after the file, through the real flow')
{
  const d = d1
  await q(d, 'pg', `UPDATE public.event_admin_settings SET write_mode = 'all', default_monthly = 50, daily_brake = 50`)
  const sq = s => String(s).replace(/'/g, "''")
  const FULL = { title: 'Fixture night', category: 'music', venue_name: 'Fixture hall', latitude: 35.1, longitude: 33.4, is_free: true, organizer_name: 'Org Person' }
  const draft = (who, extra = {}) => rpc(d, who, `public.save_event_draft(NULL, '${sq(JSON.stringify({ ...FULL, start_date: new Date(Date.now() + 5 * 864e5).toISOString(), ...extra }))}'::jsonb)`)
  const photo = async (uid, sub) => { const path = `${uid}/${sub}/0.jpg`; await q(d, 'pg', `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('event-submissions', '${path}', '${uid}')`); return path }
  const send = async (who, extra = {}) => { const id = await draft(who, extra); const path = await photo(SUB[who], id); await rpc(d, who, `public.save_event_draft('${id}', '${sq(JSON.stringify({ photos: [path] }))}'::jsonb)`); return { id, r: await rpc(d, who, `public.submit_event('${id}')`) } }
  const ver = id => one(d, 'pg', `SELECT version FROM public.event_submissions WHERE id='${id}'`)
  const publish = () => q(d, 'pg', `UPDATE storage.objects o SET bucket_id = 'event-images', name = 'organiser/' || split_part(o.name, '/', 2) || '/' || split_part(o.name, '/', 3) WHERE o.bucket_id = 'event-submissions'`)
  const qi = async id => ((await rpc(d, 'admin', 'public.admin_event_review_queue()')) || []).find(x => x.id === id)
  const mine = async (who, id) => ((await rpc(d, who, 'public.my_event_submissions()')) || []).find(x => x.id === id)

  // the previous fix list, end to end
  const a = await send('u6')
  eq('a first send has no previous fix list', [(await qi(a.id)).prev_fix_items, (await qi(a.id)).resent, (await qi(a.id)).last_fix_at], [[], false, null])
  await rpc(d, 'admin', `public.request_event_fix('${a.id}', '[{"field":"title","reason_key":"title_unclear"},{"field":"other","reason_key":"other","note_tr":"tr","note_en":"en"}]'::jsonb, ${await ver(a.id)})`)
  await rpc(d, 'u6', `public.save_event_draft('${a.id}', '${sq(JSON.stringify({ title: 'Fixed night', fixed_other: true }))}'::jsonb)`)
  const rs = await rpc(d, 'u6', `public.submit_event('${a.id}')`)
  const it = await qi(a.id)
  eq('after a resend the queue carries the previous items: title changed = true, other changed = null; resent; last fix by me; time present', [rs.ok, it.prev_fix_items.map(x => [x.field, x.changed]), it.resent, it.last_fix_by_me, typeof it.last_fix_at], [true, [['title', true], ['other', null]], true, true, 'string'])
  await rpc(d, 'u6', `public.save_event_draft('${a.id}', '${sq(JSON.stringify({ title: 'Fixture night' }))}'::jsonb)`)
  eq('changing the title BACK reads changed = false (the hash, not a flag)', (await qi(a.id)).prev_fix_items.map(x => [x.field, x.changed]), [['title', false], ['other', null]])
  eq('another customer cannot read the queue (positive control: the admin just did)', [(await q(d, 'u5', 'SELECT public.admin_event_review_queue()')).msg?.includes('ADMIN_ONLY'), (await q(d, 'guestadmin', 'SELECT public.admin_event_review_queue()')).msg?.includes('ADMIN_ONLY')], [true, true])

  // approving now works (the lock is open) and refuses what it always refused
  await publish()
  const ap = await rpc(d, 'admin', `public.approve_event_submission('${a.id}', ${await ver(a.id)})`)
  eq('approve now works on a real submission (reaches the real checks and passes: kind approved)', [ap.err, ap.kind], [undefined, 'approved'])
  eq('...and an approved one is NOT_PENDING for a second approval, a customer is ADMIN_ONLY', [(await rpc(d, 'admin', `public.approve_event_submission('${a.id}', 999)`)).err, (await q(d, 'u6', `SELECT public.approve_event_submission('${a.id}', 1)`)).msg], ['NOT_PENDING', 'ADMIN_ONLY'])
  const ev = ap.event_id

  // remove contract on the live event
  const bad = async (...args) => (await q(d, 'admin', `SELECT public.remove_event('${ev}', ${args.join(', ')})`)).msg
  eq('remove: every bad input is BAD_ITEMS', [await bad(`'spam'`), await bad(`'spam'`, `'   '`), await bad(`'other'`, 'NULL', 'NULL', `'t'`), await bad(`'other'`, 'NULL', 'NULL', `'t'`, `'  '`), await bad(`'other'`, 'NULL', 'NULL', 'NULL', `'e'`),
    await bad(`'whatever'`, `'n'`), await bad('NULL', `'n'`), await bad(`'spam'`, `repeat('x', 301)`), await bad(`'other'`, 'NULL', 'NULL', `repeat('x', 301)`, `'e'`), await bad(`'other'`, 'NULL', 'NULL', `'t'`, `repeat('x', 301)`)], Array(10).fill('BAD_ITEMS'))
  eq('remove: nothing changed by the refusals', await one(d, 'pg', `SELECT status || '/' || removed_by_admin::text FROM public.events WHERE id = '${ev}'`), 'approved/false')
  eq('remove: a customer and a guest-claim on the admin id are refused, anon has no EXECUTE', [(await q(d, 'u5', `SELECT public.remove_event('${ev}', 'spam', 'x')`)).msg, (await q(d, 'guestadmin', `SELECT public.remove_event('${ev}', 'spam', 'x')`)).msg, (await q(d, 'anon', `SELECT public.remove_event('${ev}', 'spam', 'x')`)).msg.slice(0, 17)], ['ADMIN_ONLY', 'ADMIN_ONLY', 'permission denied'])
  for (const k of ['spam', 'not_real', 'not_allowed', 'duplicate', 'poster_rules']) {
    const e2 = (await send('u7')); await publish(); const ap2 = await rpc(d, 'admin', `public.approve_event_submission('${e2.id}', ${await ver(e2.id)})`)
    const r = await rpc(d, 'admin', `public.remove_event('${ap2.event_id}', '${k}', '  note for ${k}  ')`)
    eq(`remove with the preset ${k}: ok, names the organiser; the log holds reason + trimmed note + null TR / EN`, [r.kind, r.author_id === U7, (await q(d, 'pg', `SELECT detail FROM public.event_review_log WHERE event_id = '${ap2.event_id}' AND action = 'remove'`)).rows[0].detail], ['removed', true, { reason: k, note: `note for ${k}`, note_tr: null, note_en: null }])
  }
  const rmv = await rpc(d, 'admin', `public.remove_event('${ev}', 'other', NULL, NULL, '  turkce  ', ' english ')`)
  eq('remove as other with both notes: ok; the organiser\'s event row is cancelled + removed; the to_private move is queued once', [rmv.kind, rmv.author_id === U6,
    await one(d, 'pg', `SELECT status || '/' || removed_by_admin::text FROM public.events WHERE id = '${ev}'`), await one(d, 'pg', `SELECT count(*)::int FROM public.event_photo_moves WHERE event_id = '${ev}' AND direction = 'to_private' AND reason = 'cancelled'`)], ['removed', true, 'cancelled/true', 1])
  const m6 = await mine('u6', ev)
  eq('the organiser (u6) reads reason other + TR + EN on that event; admin_note is null for it (no preset note)', [m6.status, m6.admin_reason, m6.admin_note_tr, m6.admin_note_en, m6.admin_note], ['removed', 'other', 'turkce', 'english', null])
  eq('another customer (u5, u7 with their own rows) never sees it or any reason of u6\'s', [await mine('u5', ev), ((await rpc(d, 'u5', 'public.my_event_submissions()')) || []).filter(x => x.admin_reason).length], [undefined, 0])
  const m7 = ((await rpc(d, 'u7', 'public.my_event_submissions()')) || []).filter(x => x.admin_reason)
  eq('u7 sees ONLY the reasons of its own 5 removals (positive control for the isolation above)', [m7.length, m7.map(x => x.admin_reason).sort()], [5, ['duplicate', 'not_allowed', 'not_real', 'poster_rules', 'spam']])
  // a submission removed (submission branch)
  const b = await send('u5')
  eq('remove of a pending submission needs the version: a wrong one is CHANGED_SINCE_REVIEW', (await rpc(d, 'admin', `public.remove_event('${b.id}', 'spam', 'n', 999)`)).err, 'CHANGED_SINCE_REVIEW')
  const rb = await rpc(d, 'admin', `public.remove_event('${b.id}', 'duplicate', 'same as another', ${await ver(b.id)})`)
  const m5 = await mine('u5', b.id)
  eq('...and the right one removes it; its organiser reads reason + note on the submission row', [rb.kind, rb.author_id === U5, m5.state, m5.admin_reason, m5.admin_note], ['removed', true, 'removed', 'duplicate', 'same as another'])

  // restore
  const h = await send('u6'); await publish(); const hp = await rpc(d, 'admin', `public.approve_event_submission('${h.id}', ${await ver(h.id)})`)
  await q(d, 'pg', `UPDATE public.events SET hidden_at = now(), hidden_reason = 'auto_reports' WHERE id = '${hp.event_id}'`)
  await q(d, 'pg', `INSERT INTO public.event_going (user_id, event_id) VALUES ('${U6}', '${hp.event_id}'), ('${U5}', '${hp.event_id}')`)
  const hl = ((await rpc(d, 'admin', 'public.admin_hidden_events()')) || []).find(x => x.event_id === hp.event_id)
  eq('the hidden list: location, organiser name, going (the organiser is not counted), no place', [hl.location, hl.organizer_name, hl.going, hl.owner_place_name], ['Fixture hall', 'Org Person', 1, null])
  eq('restore: a customer, a guest claim on the admin id are refused, anon has no EXECUTE', [(await q(d, 'u6', `SELECT public.restore_hidden_event('${hp.event_id}')`)).msg, (await q(d, 'guestadmin', `SELECT public.restore_hidden_event('${hp.event_id}')`)).msg, (await q(d, 'anon', `SELECT public.restore_hidden_event('${hp.event_id}')`)).msg.slice(0, 17)], ['ADMIN_ONLY', 'ADMIN_ONLY', 'permission denied'])
  const rr = await rpc(d, 'admin', `public.restore_hidden_event('${hp.event_id}')`)
  eq('restore names the organiser, kind restored, the title; the to_public move is queued', [rr.author_id === U6, rr.kind, rr.title, await one(d, 'pg', `SELECT count(*)::int FROM public.event_photo_moves WHERE event_id = '${hp.event_id}' AND direction = 'to_public'`)], [true, 'restored', 'Fixture night', 1])
  eq('restoring again is NOT_EDITABLE; the event left the hidden list', [(await rpc(d, 'admin', `public.restore_hidden_event('${hp.event_id}')`)).err, ((await rpc(d, 'admin', 'public.admin_hidden_events()')) || []).some(x => x.event_id === hp.event_id)], ['NOT_EDITABLE', false])
}

console.log('\n7. the file refuses, nothing applied, when the live objects are not what it was written against (gate passed, so the tamper is what answers)')
{
  const refuseCase = async (name, mutate, part) => {
    const d = await fresh(true); await mutate(d)
    const stateNow = async () => [await md5of(d, RM_OLD), await md5of(d, RS), await md5of(d, QU), await md5of(d, HI), await md5of(d, MS), JSON.stringify(await lockState(d)), await ledger(d, REV), await nFn(d, 'remove_event')]
    const before = await stateNow()
    refused(name, await applyFile(d, REV_PATH), part)
    eq('  ...and nothing changed (five bodies, lock, ledger, remove_event count)', await stateNow(), before)
  }
  const append = (fn, sig, hdr) => async d => { const s = await prosrc(d, fn); await q(d, 'pg', `CREATE OR REPLACE FUNCTION ${sig} ${hdr} AS $f$${s}-- tampered\n$f$`) }
  const DEF = `RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`
  await refuseCase('a changed live remove_event body', append(RM_OLD, 'public.remove_event(p_id uuid, p_reason text, p_note text DEFAULT NULL, p_version integer DEFAULT NULL)', DEF), 'remove_event')
  await refuseCase('a changed live restore_hidden_event body', append(RS, 'public.restore_hidden_event(p_event_id uuid)', `RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'restore_hidden_event')
  await refuseCase('a changed live admin_event_review_queue body', append(QU, 'public.admin_event_review_queue()', `RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'admin_event_review_queue')
  await refuseCase('a changed live admin_hidden_events body', append(HI, 'public.admin_hidden_events()', `RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'admin_hidden_events')
  await refuseCase('a changed live my_event_submissions body', append(MS, 'public.my_event_submissions()', `RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'my_event_submissions')
  await refuseCase('an extra overload of remove_event', d => q(d, 'pg', `CREATE FUNCTION public.remove_event(p_x boolean) RETURNS void LANGUAGE sql AS $f$ SELECT 1 $f$`), 'exactly one')
  await refuseCase('an extra overload of restore_hidden_event', d => q(d, 'pg', `CREATE FUNCTION public.restore_hidden_event(p_x boolean) RETURNS void LANGUAGE sql AS $f$ SELECT 1 $f$`), 'exactly one')
  await refuseCase('anon holds EXECUTE on admin_hidden_events', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${HI} TO anon`), 'EXECUTE')
  await refuseCase('PUBLIC holds EXECUTE on remove_event', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${RM_OLD} TO PUBLIC`), 'EXECUTE')
  await refuseCase('authenticated lost EXECUTE on my_event_submissions', d => q(d, 'pg', `REVOKE EXECUTE ON FUNCTION ${MS} FROM authenticated`), 'EXECUTE')
  await refuseCase('admin_event_review_queue is SECURITY INVOKER', d => q(d, 'pg', `ALTER FUNCTION ${QU} SECURITY INVOKER`), 'admin_event_review_queue')
  await refuseCase('remove_event is owned by someone else', async d => { await q(d, 'pg', `CREATE ROLE zz_other NOLOGIN`); await q(d, 'pg', `ALTER FUNCTION ${RM_OLD} OWNER TO zz_other`) }, 'remove_event')
  await refuseCase('the lock CHECK was dropped by someone else while approvals_open is still false', d => q(d, 'pg', `ALTER TABLE public.event_admin_settings DROP CONSTRAINT event_admin_settings_approvals_locked`), 'approval lock')
  await refuseCase('20261308 is not in the ledger', d => q(d, 'pg', `DELETE FROM public.schema_migrations_applied WHERE filename = '${LIM}'`), 'ledger')
  await refuseCase('admin_hidden_events is missing', d => q(d, 'pg', `DROP FUNCTION ${HI}`), 'missing')
  await refuseCase('approve_event_submission lost its lock check', async d => { const s = await prosrc(d, AP); await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.approve_event_submission(p_id uuid, p_version integer) ${DEF} AS $f$${s.replace('APPROVALS_LOCKED', 'X')}$f$`) }, 'APPROVALS_LOCKED')
  {
    const d = await fresh(true); await applyFile(d, REV_PATH)
    await q(d, 'pg', `CREATE OR REPLACE FUNCTION ${QU.replace('()', '()')} RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$${old.qu}$f$`)
    const before = [await md5of(d, QU), await md5of(d, RM_NEW)]
    refused('a half-applied state (the queue back to 20261290\'s, the other four 20261312\'s)', await applyFile(d, REV_PATH), 'partly')
    eq('  ...nothing changed', [await md5of(d, QU), await md5of(d, RM_NEW)], before)
  }
  {
    const d = await fresh(true); await applyFile(d, REV_PATH)
    await q(d, 'pg', `UPDATE public.event_admin_settings SET approvals_open = false; ALTER TABLE public.event_admin_settings ADD CONSTRAINT event_admin_settings_approvals_locked CHECK (NOT approvals_open)`)
    refused('this file\'s bodies live but the lock closed again (state this file does not start from)', await applyFile(d, REV_PATH), 'approval lock')
  }
  {
    const d = await fresh(true); await d.exec(`DELETE FROM public.event_reminder_runs`)
    ok('control: the same tamper-free database refuses ONLY because the gate is empty (a tamper test never passes by the gate by accident)', (await applyFile(d, REV_PATH)).msg?.includes('C5 gate'))
  }
}

console.log('\n8. the held undo 20261313')
{
  const d = await fresh(true, REV_PATH)
  const aclNew = [await attrs(d, RM_NEW), await attrs(d, RS), await attrs(d, QU), await attrs(d, HI), await attrs(d, MS)]
  const r = await applyFile(d, dir(UNDO_REV))
  ok('the undo applies', r.ok === true, r.msg)
  eq('after the undo md5(prosrc) of the five are 20261290\'s', [await md5of(d, RM_OLD), await md5of(d, RS), await md5of(d, QU), await md5of(d, HI), await md5of(d, MS)], [OLDH.rm, OLDH.rs, OLDH.qu, OLDH.hi, OLDH.ms])
  eq('after the undo the five body texts are 20261290\'s byte for byte', [await prosrc(d, RM_OLD), await prosrc(d, RS), await prosrc(d, QU), await prosrc(d, HI), await prosrc(d, MS)], [old.rm, old.rs, old.qu, old.hi, old.ms])
  eq('after the undo owner, ACL, attributes, arguments, return types are 20261290\'s', [await attrs(d, RM_OLD), await attrs(d, RS), await attrs(d, QU), await attrs(d, HI), await attrs(d, MS)], [attrOld.rm, attrOld.rs, attrOld.qu, attrOld.hi, attrOld.ms])
  eq('after the undo: one remove_event (4 arguments), one restore_hidden_event, the 6-argument one is gone', [await nFn(d, 'remove_event'), await nFn(d, 'restore_hidden_event'), (await d.query(`SELECT to_regprocedure('${RM_NEW}') IS NULL n`)).rows[0].n], [1, 1, true])
  eq('after the undo the lock is closed again (false + CHECK) and approve is locked; approve_event_submission untouched', [await lockState(d), (await rpc(d, 'admin', `public.approve_event_submission('${U5}', 1)`)).err, await prosrc(d, AP), await attrs(d, AP)], [{ open_: false, chk: 1 }, 'APPROVALS_LOCKED', apOld, apAttrOld])
  eq('the ledger: 20261312 row gone, the undo recorded', [await ledger(d, REV), await ledger(d, UNDO_REV)], [0, 1])
  const r2 = await applyFile(d, REV_PATH); ok('20261312 applies again after the undo', r2.ok === true, r2.msg)
  eq('...and is in force again (md5s, lock, one function each)', [await md5of(d, RM_NEW), await md5of(d, RS), JSON.stringify(await lockState(d)), await nFn(d, 'remove_event')], [NEWH.rm, NEWH.rs, JSON.stringify({ open_: true, chk: 0 }), 1])
  eq('...with the attributes it had the first time', [await attrs(d, RM_NEW), await attrs(d, RS), await attrs(d, QU), await attrs(d, HI), await attrs(d, MS)], aclNew)
  const r3 = await applyFile(d, dir(UNDO_REV)); ok('and the undo applies a second time (apply, undo, re-apply, undo all clean)', r3.ok === true, r3.msg)
}
{
  const d = await fresh(true)
  refused('the undo refuses when 20261312 is not recorded', await applyFile(d, dir(UNDO_REV)), 'not recorded')
}
{
  const t = async (name, mutate, part) => {
    const d = await fresh(true, REV_PATH); await mutate(d)
    const st = async () => [await md5of(d, RM_NEW), await md5of(d, RS), await md5of(d, QU), await md5of(d, HI), await md5of(d, MS), JSON.stringify(await lockState(d)), await ledger(d, REV), await ledger(d, UNDO_REV)]
    const before = await st()
    refused(name, await applyFile(d, dir(UNDO_REV)), part)
    eq('  ...nothing changed', await st(), before)
  }
  const DEF = `RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`
  const tamper = (fn, sig, hdr) => async d => { const s = await prosrc(d, fn); await q(d, 'pg', `CREATE OR REPLACE FUNCTION ${sig} ${hdr} AS $f$${s}-- later change\n$f$`) }
  await t('the undo refuses when remove_event changed after 20261312 (a later change is never overwritten)', tamper(RM_NEW, 'public.remove_event(p_id uuid, p_reason text, p_note text DEFAULT NULL, p_version integer DEFAULT NULL, p_note_tr text DEFAULT NULL, p_note_en text DEFAULT NULL)', DEF), 'remove_event')
  await t('the undo refuses when restore_hidden_event changed after 20261312', tamper(RS, 'public.restore_hidden_event(p_event_id uuid)', DEF), 'restore_hidden_event')
  await t('the undo refuses when the queue changed after 20261312', tamper(QU, 'public.admin_event_review_queue()', `RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`), 'admin_event_review_queue')
  await t('the undo refuses when anon holds EXECUTE on restore_hidden_event', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${RS} TO anon`), 'EXECUTE')
  await t('the undo refuses when remove_event is SECURITY INVOKER', d => q(d, 'pg', `ALTER FUNCTION ${RM_NEW} SECURITY INVOKER`), 'remove_event')
  await t('the undo refuses when the lock is not open (someone re-added the CHECK)', d => q(d, 'pg', `UPDATE public.event_admin_settings SET approvals_open = false; ALTER TABLE public.event_admin_settings ADD CONSTRAINT event_admin_settings_approvals_locked CHECK (NOT approvals_open)`), 'lock')
  await t('the undo refuses when the old remove_event is back next to the new one', d => q(d, 'pg', `CREATE FUNCTION public.remove_event(p_id uuid, p_reason text, p_note text, p_version integer) RETURNS jsonb LANGUAGE sql AS $f$ SELECT NULL::jsonb $f$`), 'remove_event')
}
{
  const d = await fresh(true, REV_PATH)
  const bp = join(mkdtempSync(join(tmpdir(), 'review-')), UNDO_REV)
  const anchor = `'${OLDH.qu}', 's', 'jsonb')`
  if (UNDO_SQL.split(anchor).length !== 2) throw new Error('anchor not found exactly once')
  writeFileSync(bp, UNDO_SQL.replace(anchor, "'00000000000000000000000000000000', 's', 'jsonb')"))
  const r = await applyFile(d, bp)
  ok('RED FIRST for the undo\'s own proof: a wrong target hash aborts the whole undo', r.ok === false && /UNDO_REVIEW: the restored admin_event_review_queue does not hash/.test(r.msg), r.msg)
  eq('  ...and 20261312 is still in force (bodies, lock, ledger)', [await md5of(d, QU), JSON.stringify(await lockState(d)), await ledger(d, REV)], [NEWH.qu, JSON.stringify({ open_: true, chk: 0 }), 1])
}

console.log('\n9. verify_schema.sql pieces (cut from the real file, run in the harness)')
{
  const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
  const TOK = cut('  -- 20261312-BEGIN', '  -- 20261312-END'), TOK_U = cut('  -- 20261313-BEGIN', '  -- 20261313-END'), FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
  const rows = async (d, tok) => { const r = await q(d, 'pg', `SELECT status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${tok}\n) z`); return r.ok ? r.rows.map(x => x.status) : [`ERROR ${r.msg}`] }
  const kept = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES
      ('H','20261290_events_organiser','x','OK'),('H','20261312_events_organiser_review','x','OK'),('H','20261313_undo_events_organiser_review','x','OK'))
      ${FILTER} ORDER BY r.migration, r.section`)).rows?.map(r => r.migration.slice(0, 8))
  eq('the two pieces are each ONE `UNION ALL SELECT` row', [TOK.match(/^  UNION ALL SELECT /gm)?.length, TOK_U.match(/^  UNION ALL SELECT /gm)?.length], [1, 1])
  ok('the five old and five new hashes of the files are in the tokens', Object.values(NEWH).every(h => TOK.includes(`'${h}'`)) && Object.values(OLDH).every(h => TOK_U.includes(`'${h}'`)))
  eq('RED: on 20261290 + 20261303 + 20261308 the 20261312 row is false', await rows(d0, TOK), [false])
  const dA = await fresh(true, REV_PATH)
  eq('with 20261312 applied it is true', await rows(dA, TOK), [true])
  eq('the undo row is green while the undo is not recorded', await rows(dA, TOK_U), [true])
  const mut = async (sql, tok = TOK) => { const d = await fresh(true, REV_PATH); await q(d, 'pg', sql); return rows(d, tok) }
  const DEFS = `SECURITY DEFINER SET search_path TO 'public', 'pg_temp'`
  const swap = async (fn, sig, vol, ret, src) => { const d = await fresh(true, REV_PATH); await q(d, 'pg', `CREATE OR REPLACE FUNCTION ${sig} RETURNS ${ret} LANGUAGE plpgsql ${vol} ${DEFS} AS $f$${src}$f$`); return rows(d, TOK) }
  eq('RED: the row notices 20261290\'s remove_event shape in a 6-argument shell (the md5)', await (async () => { const d = await fresh(true, REV_PATH); const s = await prosrc(d, RM_NEW); await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.remove_event(p_id uuid, p_reason text, p_note text DEFAULT NULL, p_version integer DEFAULT NULL, p_note_tr text DEFAULT NULL, p_note_en text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql ${DEFS} AS $f$${s}-- x\n$f$`); return rows(d, TOK) })(), [false])
  eq('RED: the row notices the queue back at 20261290\'s body', await swap(QU, 'public.admin_event_review_queue()', 'STABLE', 'jsonb', old.qu), [false])
  eq('RED: the row notices restore_hidden_event back at void', await (async () => { const d = await fresh(true, REV_PATH); await q(d, 'pg', `DROP FUNCTION ${RS}; CREATE FUNCTION public.restore_hidden_event(p_event_id uuid) RETURNS void LANGUAGE plpgsql ${DEFS} AS $f$${old.rs}$f$`); return rows(d, TOK) })(), [false])
  eq('RED: the row notices anon EXECUTE on remove_event', await mut(`GRANT EXECUTE ON FUNCTION ${RM_NEW} TO anon`), [false])
  eq('RED: the row notices PUBLIC EXECUTE on my_event_submissions', await mut(`GRANT EXECUTE ON FUNCTION ${MS} TO PUBLIC`), [false])
  eq('RED: the row notices an old-signature remove_event next to the new one', await mut(`CREATE FUNCTION public.remove_event(p_id uuid, p_reason text, p_note text, p_version integer) RETURNS jsonb LANGUAGE sql AS $f$ SELECT NULL::jsonb $f$`), [false])
  eq('RED: the row notices the lock CLOSED again (false + CHECK back)', await mut(`UPDATE public.event_admin_settings SET approvals_open = false; ALTER TABLE public.event_admin_settings ADD CONSTRAINT event_admin_settings_approvals_locked CHECK (NOT approvals_open)`), [false])
  eq('RED: the row notices approve_event_submission losing its lock check', await (async () => { const d = await fresh(true, REV_PATH); const s = await prosrc(d, AP); await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.approve_event_submission(p_id uuid, p_version integer) RETURNS jsonb LANGUAGE plpgsql ${DEFS} AS $f$${s.replace(/APPROVALS_LOCKED/g, 'Z')}$f$`); return rows(d, TOK) })(), [false])
  eq('the filter keeps every row while nothing is undone', await kept(dA), ['20261290', '20261312', '20261313'])
  {
    const d = await fresh(true, REV_PATH); await applyFile(d, dir(UNDO_REV))
    eq('after the undo: the 20261312 row reads false, the filter drops it, and the undo row (end state) is true', [await rows(d, TOK), await kept(d), await rows(d, TOK_U)], [[false], ['20261290', '20261313'], [true]])
    const d2 = await fresh(true, REV_PATH); await applyFile(d2, dir(UNDO_REV)); await q(d2, 'pg', `ALTER TABLE public.event_admin_settings DROP CONSTRAINT event_admin_settings_approvals_locked; UPDATE public.event_admin_settings SET approvals_open = true`)
    eq('RED: after the undo the end-state row notices an OPEN lock', await rows(d2, TOK_U), [false])
    const d3 = await fresh(true, REV_PATH); await applyFile(d3, dir(UNDO_REV)); await q(d3, 'pg', `CREATE OR REPLACE FUNCTION ${HI.replace('()', '()')} RETURNS jsonb LANGUAGE plpgsql STABLE ${DEFS} AS $f$${old.hi}-- x\n$f$`)
    eq('RED: after the undo the end-state row notices a body that is not 20261290\'s', await rows(d3, TOK_U), [false])
    const d4 = await fresh(true, REV_PATH); await applyFile(d4, dir(UNDO_REV)); await applyFile(d4, REV_PATH)
    eq('after the undo and a re-apply: the 20261312 row is true and required again', [await rows(d4, TOK), await kept(d4)], [[true], ['20261290', '20261312', '20261313']])
  }
  {
    const d = await fresh(true, REV_PATH)
    await d.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${MIG}'; INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('20261291_undo_events_organiser.sql', 'x')`)
    eq('after 20261291 (undo of 20261290, recorded; 20261290 not): the 20261312 row is dropped by the filter and the undo end-state row stays green', [await kept(d), await rows(d, TOK_U)], [['20261313'], [true]])
  }
  // the organizer_id row: restore_hidden_event reads events.organizer_id only while 20261312 is live
  {
    const R64 = cut("UNION ALL SELECT '20261264_events_photos_security','admin_event_organizers: DEFINER", '-- 20261264 (c)')
    const liveList = async d => (await q(d, 'pg', `SELECT string_agg(n.nspname || '.' || p.proname, ', ' ORDER BY n.nspname, p.proname) l FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prokind = 'f' AND n.nspname IN ('public', 'private') AND p.prosrc ILIKE '%organizer_id%'`)).rows[0].l
    ok('the live list with 20261312 applied names public.restore_hidden_event (it reads events.organizer_id) and the list without it does not', (await liveList(dA)).split(', ').includes('public.restore_hidden_event') && !(await liveList(d0)).split(', ').includes('public.restore_hidden_event'))
    eq('the 20261264 (b) row: green on 20261308 only, green with 20261312, green after the undo, green after undo + re-apply', [await rows(d0, R64), await rows(dA, R64), await (async () => { const d = await fresh(true, REV_PATH); await applyFile(d, dir(UNDO_REV)); return rows(d, R64) })(),
      await (async () => { const d = await fresh(true, REV_PATH); await applyFile(d, dir(UNDO_REV)); await applyFile(d, REV_PATH); return rows(d, R64) })()], [[true], [true], [true], [true]])
    const dC = await fresh(true, REV_PATH); await dC.exec(`DELETE FROM public.schema_migrations_applied WHERE filename = '${REV}'`)
    eq('RED: restore_hidden_event live (reads organizer_id) but 20261312 not recorded: the row is false', await rows(dC, R64), [false])
  }
}

console.log(`\n${nOk} passed, ${bad} failed`)
process.exit(bad ? 1 : 0)
