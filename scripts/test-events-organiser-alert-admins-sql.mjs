// 20261316 (Events organiser: the review alert goes to EVERY admin) and its held undo 20261317 against the PGlite harness (PostgreSQL 18; prod is 17.6).
// Fixture: scripts/lib/events-organiser-fixture.mjs (fabricated accounts only). The push call is the fixture's stub (net.http_post writes net.calls): nothing here sends anything.
//
// BASE OF EVERY DATABASE: 20261316 is applied strictly AFTER 20261312 (the file refuses without it), so every database here first gets the real chain 20261290, 20261303, 20261308, the
// weekend_digest_runs table and the two gate runs (DIGEST_DDL / RUN_R / RUN_D / GATE_OK, copied from scripts/test-events-organiser-review-sql.mjs: 20261312 is not weakened), and then the real
// 20261312. The "before" database is the same base without 20261316, so 20261316 is the only difference. A few cases use the base WITHOUT 20261312 on purpose (the refusal, the backlog).
// THE QUESTION: with 20261290 + 20261312 applied (the function is still 20261290's), public.event_review_alerts() tells an admin only when write_mode is 'all' or the admin is on the tester list (shown red first below).
// After 20261316 every admin (role = 'admin') is told in write_mode off, testers and all, listed or not, exactly once, on both paths (urgent at once, and the summary); a non-admin
// tester and a customer never are; texts, type, push data, stamping, the pause switch and the one-failing-recipient handling are exactly what they were. A backlog that was never
// stamped (nobody on the list) survives the apply, the apply itself sends nothing, and the first run after it delivers it exactly once. The files refuse where they must (20261316 also without 20261312, red first), 20261312 leaves the function byte for byte as it was, the
// undo (works with and without 20261313 applied first, in either order) restores 20261290's body byte for byte, and the verify_schema.sql pieces read right in every state.
// The hashes are not trusted from the files: every md5 is recomputed here by applying 20261290 (and then 20261316) and compared with the constants the files carry.
// NOT evidence of: pg_cron, the real push service, PG 17 renderings of pg_get_functiondef.
// Run by hand: node scripts/test-events-organiser-alert-admins-sql.mjs
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
import { FIXTURE, dir, SOC1, SOC2, P1, PC, MIG, UNDO, ADMIN, U5, U6 } from './lib/events-organiser-fixture.mjs'

const ALERT = '20261316_events_organiser_alert_all_admins.sql', UNDO_ALERT = '20261317_undo_events_organiser_alert_all_admins.sql'
const AGE = '20261303_events_organiser_agegap.sql', LIM = '20261308_events_organiser_limits.sql', UNDO_LIM = '20261309_undo_events_organiser_limits.sql'
const REV = '20261312_events_organiser_review.sql', UNDO_REV = '20261313_undo_events_organiser_review.sql'
let bad = 0, nOk = 0
const ok = (name, cond, detail = '') => { if (cond) nOk++; else bad++; console.log(`  ${cond ? 'ok ' : 'BAD'} ${name}${cond || !detail ? '' : `  -- ${detail}`}`) }
const stable = v => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v
const eq = (name, got, want) => ok(name, JSON.stringify(stable(got)) === JSON.stringify(stable(want)), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }
const refused = (name, r, part) => ok(name, r.ok === false && String(r.msg).includes(part) && String(r.msg).includes('Nothing applied'), `got ${r.ok ? 'ok' : r.msg}`)
const md5 = s => createHash('md5').update(s).digest('hex')
const A2 = '00000000-0000-4000-8000-0000000000b2', A3 = '00000000-0000-4000-8000-0000000000b3'
const IDS = { adm1: ADMIN, adm2: A2, adm3: A3, tester: U5, cust: U6 }
const LAB = Object.fromEntries(Object.entries(IDS).map(([k, v]) => [v, k]))
const TOKEN = l => `tok-${l}`
const ALL3 = ['adm1', 'adm2', 'adm3']
const q = async (d, who, sql) => {
  await d.exec('RESET ROLE;')
  if (who === 'pg') await d.query("SELECT set_config('request.jwt.claims','',false)")
  else { await d.query("SELECT set_config('request.jwt.claims', '', false)"); await d.exec('SET ROLE service_role;') }
  try {
    if (who === 'pg' && !/^\s*(SELECT|WITH)\b/i.test(sql) && /;\s*\S/.test(sql)) { await d.exec(sql); return { ok: true, rows: [] } }
    const r = await d.query(sql); return { ok: true, rows: r.rows }
  } catch (e) { if (who === 'pg') throw new Error(`setup statement failed: ${String(e.message || e).split('\n')[0]} | ${sql.slice(0, 80)}`); return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}
const BASE = [SOC1, SOC2, P1, PC]
const people = async d => {
  await d.exec(`INSERT INTO auth.users (id, is_anonymous) VALUES ('${A2}', false), ('${A3}', false);
    INSERT INTO public.profiles (id, role, display_name) VALUES ('${A2}', 'admin', 'Admin2'), ('${A3}', 'admin', 'Admin3');`)
  await tokens(d)
}
const tokens = async (d, over = {}) => {
  for (const [l, id] of Object.entries(IDS)) {
    const t = l in over ? over[l] : TOKEN(l)
    await q(d, 'pg', `UPDATE public.profiles SET push_token = ${t === null ? 'NULL' : `'${t}'`} WHERE id = '${id}'`)
  }
}
// weekend_digest_runs exactly as 20261175 creates it, and the two runs the C5 gate of 20261312 wants (copied from test-events-organiser-review-sql.mjs)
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
const ap = async (d, f) => { const r = await applyFile(d, f.includes('/') ? f : dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
// 20261290 + 20261303 + 20261308 (+ the digest table and the two gate runs); NO 20261312, no accounts
const freshPre = async (gate = true) => {
  const d = await freshDb(FIXTURE)
  for (const f of [...BASE, MIG, AGE, LIM]) await ap(d, f)
  await d.exec(DIGEST_DDL)
  if (gate) await d.exec(GATE_OK)
  return d
}
// the real base: freshPre + the real 20261312, then `more` (20261316 and friends), then the three fabricated admins / tokens
const fresh = async (...more) => {
  const d = await freshPre()
  await ap(d, REV)
  for (const f of more) await ap(d, f)
  await people(d)
  return d
}
// one pending submission, either urgent (starts in 5 h; the summary slot is parked in the far future so ONLY the urgent path can fire) or a plain one
// (starts in 10 days, the summary slot open; ONLY the summary path can fire). Everything else is wiped first.
const KEY_PARK = '9999-01-01T00:00'
const reset = async (d, { mode, listed, path }) => {
  await q(d, 'pg', `DELETE FROM public.event_submissions; DELETE FROM public.notifications; DELETE FROM public.push_log; DELETE FROM net.calls; DELETE FROM public.event_testers;
    DROP TRIGGER IF EXISTS zz_fail ON public.notifications;
    UPDATE public.data_jobs SET paused = false WHERE key = 'event-review-alerts';
    UPDATE public.event_admin_settings SET write_mode = '${mode}', summary_times = ARRAY['00:00'];
    UPDATE public.event_alert_state SET last_summary_key = ${path === 'urgent' ? `'${KEY_PARK}'` : 'NULL'}, last_summary_at = NULL;`)
  for (const l of listed) await q(d, 'pg', `INSERT INTO public.event_testers (user_id) VALUES ('${IDS[l]}')`)
  await q(d, 'pg', `INSERT INTO public.event_submissions (author_id, kind, state, title, start_date) VALUES ('${U6}', 'new', 'pending', 'zz alert fixture', now() + interval '${path === 'urgent' ? '5 hours' : '10 days'}')`)
}
const run = async d => (await q(d, 'svc', `SELECT public.event_review_alerts() AS n`)).rows?.[0]?.n ?? 'ERR'
const obs = async d => {
  const g = async sql => (await d.query(sql)).rows
  return {
    notif: await g(`SELECT user_id, title, body, type FROM public.notifications ORDER BY user_id, body`),
    calls: await g(`SELECT url, body FROM net.calls ORDER BY id`),
    logs: await g(`SELECT user_id, kind, request_id IS NOT NULL AS has_req FROM public.push_log ORDER BY user_id, kind`),
    st: (await g(`SELECT count(*) FILTER (WHERE urgent_alerted_at IS NOT NULL)::int u, count(*) FILTER (WHERE summarised_at IS NOT NULL)::int s FROM public.event_submissions`))[0],
    key: (await g(`SELECT last_summary_key k FROM public.event_alert_state`))[0].k,
  }
}
const KIND = { urgent: 'event_review_urgent', summary: 'event_review_summary' }
const brief = (o, path) => ({
  told: o.notif.map(n => LAB[n.user_id]).sort(), pushes: o.calls.map(c => c.body.to).sort(),
  logs: o.logs.map(l => `${LAB[l.user_id]}:${l.kind}:${l.has_req}`).sort(), stamped: [o.st.u, o.st.s], keyMoved: path === 'summary' ? o.key !== null : o.key !== KEY_PARK,
})
const want = (W, path) => ({
  told: [...W].sort(), pushes: W.map(TOKEN).sort(), logs: W.map(l => `${l}:${KIND[path]}:true`).sort(),
  stamped: W.length ? (path === 'urgent' ? [1, 0] : [0, 1]) : [0, 0], keyMoved: path === 'summary' && W.length > 0,
})
const counts = async d => (await q(d, 'pg', `SELECT (SELECT count(*)::int FROM net.calls) c, (SELECT count(*)::int FROM public.notifications) n, (SELECT count(*)::int FROM public.push_log) l`)).rows[0]
const mutant = (file, from, to) => {
  const sql = readFileSync(dir(file), 'utf8')
  if (!sql.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'alertadm-')), file)
  writeFileSync(p, sql.replace(from, to)); return p
}
const FN = 'public.event_review_alerts()'
const prosrc = async d => (await d.query(`SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('${FN}')`)).rows[0]?.prosrc ?? '<absent>'
const md5src = async d => (await d.query(`SELECT md5(prosrc) m FROM pg_proc WHERE oid = to_regprocedure('${FN}')`)).rows[0]?.m ?? '<absent>'
const attrs = async d => (await d.query(`SELECT concat_ws('|', prosecdef, provolatile, coalesce(proconfig::text,'<null>'), coalesce(proacl::text,'<null>'), pg_get_userbyid(proowner),
  prorettype::regtype::text, (SELECT lanname FROM pg_language WHERE oid = prolang), coalesce(obj_description(oid,'pg_proc'),'<null>'), pg_get_function_arguments(oid)) a FROM pg_proc WHERE oid = to_regprocedure('${FN}')`)).rows[0]?.a ?? '<absent>'
const ledger = async (d, f) => (await d.query(`SELECT count(*)::int n FROM public.schema_migrations_applied WHERE filename = '${f}'`)).rows[0].n

const ALERT_SQL = readFileSync(dir(ALERT), 'utf8'), UNDO_SQL = readFileSync(dir(UNDO_ALERT), 'utf8')
const constOf = (sql, name) => new RegExp(`${name} constant text := '([0-9a-f]{32})'`).exec(sql)?.[1]
const V_OLD = constOf(ALERT_SQL, 'v_old'), V_NEW = constOf(ALERT_SQL, 'v_new'), U_NEW = constOf(UNDO_SQL, 'v_alladm')
const fnText = sql => { const a = sql.indexOf('CREATE OR REPLACE FUNCTION public.event_review_alerts()'); const b = sql.indexOf('AS $function$', a) + 'AS $function$'.length; const c = sql.indexOf('\n$function$;', b); return sql.slice(b, c + 1) }

console.log('1. the hashes the files carry are the ones 20261290 / 20261316 really produce')
const dOld = await fresh()
const md5Old = await md5src(dOld), srcOld = await prosrc(dOld), attrOld = await attrs(dOld)
eq('20261316 carries md5(prosrc) of the body 20261290 installs (recomputed by applying 20261290)', V_OLD, md5Old)
eq('20261290 carries the SAME body text the hash was taken from', fnText(readFileSync(dir(MIG), 'utf8')), srcOld)
eq('the undo restores the same text 20261290 installs (the text in the undo file, byte for byte)', fnText(UNDO_SQL), srcOld)
eq('the undo\'s own verification names 20261290\'s hash', (/IS DISTINCT FROM '([0-9a-f]{32})' THEN\s+RAISE EXCEPTION 'UNDO_ALERT_ADMINS: the restored body/.exec(UNDO_SQL) || [])[1], md5Old)
const dNew0 = await fresh(ALERT)
const md5New = await md5src(dNew0), srcNew = await prosrc(dNew0)
eq('20261316 installs a body hashing to its own constant (recomputed by applying it)', V_NEW, md5New)
eq('the undo\'s precondition is the same hash', U_NEW, md5New)
eq('20261316 carries the SAME text in the file as is installed', fnText(ALERT_SQL), srcNew)
eq('the new body is the old body with exactly the three edits (typed here, not read from the file)',
  srcNew, srcOld.replace('  v_all    boolean;\n', '').replace("  v_all := s.write_mode = 'all';\n", '').replaceAll(' AND (v_all OR EXISTS (SELECT 1 FROM event_testers x WHERE x.user_id = p.id))', ''))
eq('the new body no longer names event_testers or v_all, and has the plain admin condition twice', [srcNew.includes('event_testers'), srcNew.includes('v_all'), srcNew.split("p.role = 'admin' LOOP").length - 1], [false, false, 2])
eq('the old body had both (the edit is real)', [srcOld.includes('event_testers'), srcOld.includes('v_all')], [true, true])
eq('verify_schema.sql carries the new and the old hash', ((v) => [v.includes(`'${md5New}'`), v.includes(`'${md5Old}'`)])(readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')), [true, true])
eq('owner, ACL, attributes after the file are exactly those of 20261290', await attrs(dNew0), attrOld)
const w1066 = s => ({ four: /INSERT INTO notifications \(user_id, title, body, type[\s\S]*\) VALUES/.test(s), three: /INSERT INTO notifications \(user_id, title, body\) VALUES/.test(s), anchor: /insert\s+into\s+(public\.)?notifications\b/i.test(s) })
eq('the 1066_notification_type writer anchors read the same on the new body as on the old (still ONE writer, count stays 12)', w1066(srcNew), w1066(srcOld))
eq('...and that reading is: 4-column INSERT present, no 3-column INSERT', w1066(srcNew), { four: true, three: false, anchor: true })

console.log('\n2. RED FIRST: with only 20261290 applied, in write_mode testers an admin who is NOT on the tester list is told nothing (urgent AND summary), nothing is stamped, the slot is not burned')
for (const path of ['urgent', 'summary']) {
  await reset(dOld, { mode: 'testers', listed: ['tester'], path })
  const n = await run(dOld), o = await obs(dOld)
  eq(`before (${path}): returns 0`, n, 0)
  eq(`before (${path}): nobody told, no push, no log, nothing stamped, summary slot not burned`, brief(o, path), want([], path))
  await reset(dOld, { mode: 'testers', listed: ['adm1', 'tester'], path })
  const n2 = await run(dOld), o2 = await obs(dOld)
  eq(`before (${path}), positive control: with adm1 on the list only adm1 is told (adm2, adm3 are not)`, [n2, brief(o2, path)], [1, want(['adm1'], path)])
}

console.log('\n3. the whole matrix, before (20261290) and after (20261316): write_mode off / testers / all x who is listed x both paths')
const dNew = await fresh(ALERT)
const LISTS = [['an admin AND a non-admin tester listed', ['adm1', 'tester']], ['only the non-admin tester listed (no admin listed)', ['tester']]]
for (const [flavour, d, isNew] of [['20261290', dOld, false], ['20261316', dNew, true]]) {
  for (const mode of ['off', 'testers', 'all']) for (const [lname, listed] of LISTS) for (const path of ['urgent', 'summary']) {
    await reset(d, { mode, listed, path })
    const n = await run(d), o = await obs(d)
    const W = isNew || mode === 'all' ? ALL3 : listed.filter(l => ALL3.includes(l))
    eq(`${flavour} / write_mode ${mode} / ${lname} / ${path}: told ${W.length ? W.join('+') : 'nobody'}, each once, own token, one log row; non-admin tester and customer nothing; returns ${W.length}`, [n, brief(o, path)], [W.length, want(W, path)])
  }
}
{
  await reset(dNew, { mode: 'testers', listed: ['adm1', 'tester'], path: 'urgent' })
  await run(dNew); const o = await obs(dNew)
  eq('after: exactly 3 notifications, 3 push calls, 3 log rows (one per admin; the non-admin tester and the customer have none)', [o.notif.length, o.calls.length, o.logs.length], [3, 3, 3])
  eq('after: nobody else with a token was called (positive control: those tokens exist)', [o.calls.some(c => c.body.to === TOKEN('tester')), o.calls.some(c => c.body.to === TOKEN('cust')),
    (await q(dNew, 'pg', `SELECT count(*)::int n FROM public.profiles WHERE push_token IN ('${TOKEN('tester')}', '${TOKEN('cust')}')`)).rows[0].n], [false, false, 2])
}

console.log('\n4. texts, type and push data are what the old body produced for a tester admin')
for (const path of ['urgent', 'summary']) {
  const detail = (o, l) => ({
    notif: o.notif.filter(n => LAB[n.user_id] === l).map(n => ({ title: n.title, body: n.body, type: n.type })),
    call: o.calls.filter(c => c.body.to === TOKEN(l)).map(c => { const { to, ...rest } = c.body; return { url: c.url, ...rest } }),
    log: o.logs.filter(x => LAB[x.user_id] === l).map(x => x.kind),
  })
  await reset(dOld, { mode: 'testers', listed: ['adm1'], path }); await run(dOld)
  const oldAdm1 = detail(await obs(dOld), 'adm1')
  await reset(dNew, { mode: 'testers', listed: ['adm1'], path }); await run(dNew)
  const oNew = await obs(dNew)
  const text = path === 'urgent' ? '1 etkinlik acil bekliyor' : '1 etkinlik onay bekliyor'
  eq(`${path}: what the old body sent to the tester admin, literally`, oldAdm1, {
    notif: [{ title: 'Etkinlikler', body: text, type: 'admin_alert' }],
    call: [{ url: 'https://exp.host/--/api/v2/push/send', title: 'Etkinlikler', body: text, sound: 'default', data: { screen: 'admin', tab: 'events' } }], log: [KIND[path]] })
  for (const l of ALL3) eq(`${path}: after 20261316 ${l} gets exactly the same texts, type, push data and log kind`, detail(oNew, l), oldAdm1)
}

console.log('\n5. a backlog that was never stamped (sent before BOTH 20261312 and 20261316) survives both applies, the applies send nothing, the first run after 20261316 delivers it exactly once')
for (const path of ['urgent', 'summary']) {
  const d = await freshPre()
  await reset(d, { mode: 'testers', listed: ['tester'], path })
  eq(`${path} backlog: on 20261290 + 20261303 + 20261308 a run sends nothing and stamps nothing (only a non-admin tester is listed)`, [await run(d), await counts(d), brief(await obs(d), path)], [0, { c: 0, n: 0, l: 0 }, want([], path)])
  await ap(d, REV)
  eq(`${path} backlog: the APPLY of 20261312 sent nothing and stamped nothing`, [await counts(d), brief(await obs(d), path)], [{ c: 0, n: 0, l: 0 }, want([], path)])
  await people(d)
  const r1 = await run(d), r2 = await run(d)
  eq(`${path} backlog: with 20261312 applied and three admins with tokens, two runs on the 20261290 function still send nothing`, [r1, r2, await counts(d)], [0, 0, { c: 0, n: 0, l: 0 }])
  eq(`${path} backlog: it is not stamped, the slot not burned`, brief(await obs(d), path), want([], path))
  const callsBefore = (await q(d, 'pg', `SELECT count(*)::int n FROM net.calls`)).rows[0].n
  const apl = await applyFile(d, dir(ALERT))
  ok(`${path} backlog: 20261316 applies`, apl.ok === true, apl.msg)
  eq(`${path} backlog: the APPLY sent nothing (zero net calls, notifications, push_log rows) and stamped nothing`, [await counts(d), brief(await obs(d), path)], [{ c: 0, n: 0, l: 0 }, want([], path)])
  eq(`${path} backlog: calls before = after`, [callsBefore, (await q(d, 'pg', `SELECT count(*)::int n FROM net.calls`)).rows[0].n], [0, 0])
  const r3 = await run(d)
  eq(`${path} backlog: the first run after the apply delivers it to every admin`, [r3, brief(await obs(d), path)], [3, want(ALL3, path)])
  const r4 = await run(d)
  eq(`${path} backlog: the second run sends nothing more (still one each)`, [r4, brief(await obs(d), path), await counts(d)], [0, want(ALL3, path), { c: 3, n: 3, l: 3 }])
}

console.log('\n6. a person with no push token: what really happens (documented, then asserted)')
{
  const d = dNew
  await reset(d, { mode: 'testers', listed: [], path: 'urgent' }); await tokens(d, { adm3: null })
  const n1 = await run(d), o1 = await obs(d)
  eq('ONE admin without a token: told in-app (3 notifications), pushes only for the other two, a push_log row for all three with NO request id for that admin, stamped, returns 3',
    [n1, o1.notif.length, o1.calls.map(c => c.body.to).sort(), o1.logs.map(l => `${LAB[l.user_id]}:${l.has_req}`).sort(), o1.st.u], [3, 3, [TOKEN('adm1'), TOKEN('adm2')], ['adm1:true', 'adm2:true', 'adm3:false'], 1])
  await reset(d, { mode: 'testers', listed: [], path: 'urgent' }); await tokens(d, { adm1: null, adm2: null, adm3: null })
  const n2 = await run(d), o2 = await obs(d)
  eq('ALL admins without a token: NO push at all, yet 3 in-app notifications and 3 push_log rows (request id NULL) are written, the call counts them (returns 3) and the submission IS STAMPED (urgent_alerted_at set): it is delivered in-app only and never retried',
    [n2, o2.notif.length, o2.calls.length, o2.logs.map(l => l.has_req), o2.st.u], [3, 3, 0, [false, false, false], 1])
  await reset(d, { mode: 'testers', listed: [], path: 'summary' }); await tokens(d, { adm1: null, adm2: null, adm3: null })
  const n3 = await run(d), o3 = await obs(d)
  eq('same for the summary: all admins tokenless: in-app only, stamped, the slot burned', [n3, o3.calls.length, o3.notif.length, o3.st.s, o3.key !== null], [3, 0, 3, 1, true])
  await reset(d, { mode: 'testers', listed: [], path: 'urgent' }); await tokens(d, { adm3: '' })
  const o4 = await (async () => { await run(d); return obs(d) })()
  eq('an EMPTY-STRING token is not NULL: a push call IS made to it (to = "") and the log row has a request id', [o4.calls.map(c => c.body.to).sort(), o4.logs.every(l => l.has_req)], [['', TOKEN('adm1'), TOKEN('adm2')], true])
  await tokens(d)
}

console.log('\n7. the pause switch and one failing recipient still hold')
{
  const d = dNew
  await reset(d, { mode: 'off', listed: [], path: 'urgent' })
  await q(d, 'pg', `UPDATE public.data_jobs SET paused = true WHERE key = 'event-review-alerts'`)
  const n = await run(d)
  eq('paused: returns 0, nothing sent, nothing stamped', [n, await counts(d), brief(await obs(d), 'urgent')], [0, { c: 0, n: 0, l: 0 }, want([], 'urgent')])
  await q(d, 'pg', `UPDATE public.data_jobs SET paused = false WHERE key = 'event-review-alerts'`)
  eq('resumed (positive control): the same pending item is delivered to every admin', [await run(d), brief(await obs(d), 'urgent')], [3, want(ALL3, 'urgent')])
  await reset(d, { mode: 'off', listed: [], path: 'urgent' })
  await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.zz_fail() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'boom'; END $f$;
    CREATE TRIGGER zz_fail BEFORE INSERT ON public.notifications FOR EACH ROW WHEN (NEW.user_id = '${ADMIN}') EXECUTE FUNCTION public.zz_fail()`)
  const nf = await run(d), of = await obs(d)
  eq('one admin whose notification insert fails: the other two are still told, the failed one has no row, no push, no log; the item is stamped (at least one was reached); returns 2',
    [nf, brief(of, 'urgent')], [2, want(['adm2', 'adm3'], 'urgent')])
  await reset(d, { mode: 'off', listed: [], path: 'urgent' })
  await q(d, 'pg', `CREATE TRIGGER zz_fail BEFORE INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION public.zz_fail()`)
  const na = await run(d)
  eq('EVERY recipient fails: returns 0, nothing delivered, nothing stamped (it is retried), summary slot not burned', [na, await counts(d), brief(await obs(d), 'urgent')], [0, { c: 0, n: 0, l: 0 }, want([], 'urgent')])
  await q(d, 'pg', `DROP TRIGGER zz_fail ON public.notifications`)
  eq('trigger removed (positive control): the next run delivers to all three', [await run(d), brief(await obs(d), 'urgent')], [3, want(ALL3, 'urgent')])
  await reset(d, { mode: 'all', listed: [], path: 'urgent' })
  const cust = await (async () => { await d.exec('RESET ROLE; SET ROLE authenticated;'); try { await d.query('SELECT public.event_review_alerts()'); return 'ran' } catch (e) { return 'refused' } finally { await d.exec('RESET ROLE;') } })()
  eq('a customer (authenticated) cannot run the timer; service_role can (positive control)', [cust, await run(d)], ['refused', 3])
}

console.log('\n8. the file refuses, nothing applied, when the live function is not what it was written against')
const refuseCase = async (name, mutate, part) => {
  const d = await fresh()
  await mutate(d)
  const before = [await md5src(d), await attrs(d), await ledger(d, ALERT)]
  refused(name, await applyFile(d, dir(ALERT)), part)
  eq('  ...and nothing changed (body, attributes, ledger)', [await md5src(d), await attrs(d), await ledger(d, ALERT)], before)
}
await refuseCase('a tampered live body (it returns 0)', d => q(d, 'pg', `CREATE OR REPLACE FUNCTION public.event_review_alerts() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$ BEGIN RETURN 0; END $f$`), 'live body')
await refuseCase('the body is 20261290 plus a space', async d => { const s = await prosrc(d); await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.event_review_alerts() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$${s} $f$`) }, 'live body')
await refuseCase('SECURITY INVOKER instead of DEFINER', d => q(d, 'pg', `ALTER FUNCTION ${FN} SECURITY INVOKER`), 'SECURITY DEFINER')
await refuseCase('STABLE instead of VOLATILE', d => q(d, 'pg', `ALTER FUNCTION ${FN} STABLE`), 'VOLATILE')
await refuseCase('another search_path', d => q(d, 'pg', `ALTER FUNCTION ${FN} SET search_path TO 'public', 'pg_temp'`), 'search_path')
await refuseCase('another owner', d => q(d, 'pg', `CREATE ROLE zz_alert_owner NOLOGIN; ALTER FUNCTION ${FN} OWNER TO zz_alert_owner`), 'owned by postgres')
await refuseCase('returns bigint instead of integer', async d => { const s = await prosrc(d)
  await q(d, 'pg', `DROP FUNCTION ${FN}; CREATE FUNCTION public.event_review_alerts() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$${s}$f$; REVOKE ALL ON FUNCTION ${FN} FROM PUBLIC, anon, authenticated; GRANT EXECUTE ON FUNCTION ${FN} TO service_role`) }, 'integer')
await refuseCase('PUBLIC holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${FN} TO PUBLIC`), 'PUBLIC, anon or authenticated')
await refuseCase('anon holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${FN} TO anon`), 'PUBLIC, anon or authenticated')
await refuseCase('authenticated holds EXECUTE', d => q(d, 'pg', `GRANT EXECUTE ON FUNCTION ${FN} TO authenticated`), 'PUBLIC, anon or authenticated')
await refuseCase('service_role lost EXECUTE', d => q(d, 'pg', `REVOKE EXECUTE ON FUNCTION ${FN} FROM service_role`), 'service_role does not hold')
await refuseCase('20261290 is not in the ledger', d => q(d, 'pg', `DELETE FROM public.schema_migrations_applied WHERE filename = '${MIG}'`), 'not recorded')
await refuseCase('the function is missing', d => q(d, 'pg', `DROP FUNCTION ${FN}`), 'is missing')
{
  const d = await fresh()
  const r = await applyFile(d, dir(ALERT))
  ok('20261316 applies on 20261290', r.ok === true, r.msg)
  eq('the ledger records it, the body is the constant', [await ledger(d, ALERT), await md5src(d)], [1, V_NEW])
  const r2 = await applyFile(d, dir(ALERT)); ok('a re-run on the already-applied database is safe (the body is its own)', r2.ok === true, r2.msg)
  eq('...and nothing moved', [await md5src(d), await attrs(d), await ledger(d, ALERT)], [V_NEW, attrOld, 1])
}
{
  const d = await fresh()
  const r = await applyFile(d, mutant(ALERT, "one recipient failed (SQLSTATE %)', SQLSTATE;", "one recipient failed! (SQLSTATE %)', SQLSTATE;"))
  ok('RED FIRST for the body proof: a file whose function has ONE extra change (a warning text) is stopped by the structural proof', r.ok === false && /ALERT_ADMINS: the installed body is not the previous body/.test(r.msg), r.msg)
  eq('  ...and the body is still 20261290\'s, no ledger row', [await md5src(d), await ledger(d, ALERT)], [md5Old, 0])
}
{
  const d = await fresh()
  const r = await applyFile(d, mutant(ALERT, "                WHERE p.role = 'admin' LOOP", "                WHERE p.role = 'admin' AND (EXISTS (SELECT 1 FROM event_testers x WHERE x.user_id = p.id)) LOOP"))
  ok('RED FIRST: a file that keeps the tester condition in the summary loop is stopped', r.ok === false && /ALERT_ADMINS: the installed body is not the previous body/.test(r.msg), r.msg)
}
{
  const d = await fresh()
  const r = await applyFile(d, mutant(ALERT, "IF md5(v_src) IS DISTINCT FROM '" + V_NEW + "' THEN RAISE EXCEPTION 'ALERT_ADMINS: the installed body does not hash", "IF md5(v_src) IS DISTINCT FROM '00000000000000000000000000000000' THEN RAISE EXCEPTION 'ALERT_ADMINS: the installed body does not hash"))
  ok('RED FIRST for the hash: a wrong constant in the proof aborts the whole file', r.ok === false && /ALERT_ADMINS: the installed body does not hash/.test(r.msg), r.msg)
  eq('  ...nothing applied', [await md5src(d), await ledger(d, ALERT)], [md5Old, 0])
}
{
  const d = await fresh()
  const r = await applyFile(d, mutant(ALERT, 'body = previous body with the tester condition removed in both loops', 'body = previous body, tester condition removed in both loops'))
  ok('control: an unrelated mutation (a NOTICE text) still applies, so the refusals above are the checks', r.ok === true, r.msg)
}

console.log('\n9. the undo 20261317')
{
  const d = await fresh(ALERT)
  const aNew = await attrs(d)
  const r = await applyFile(d, dir(UNDO_ALERT))
  ok('the undo applies', r.ok === true, r.msg)
  eq('after the undo md5(prosrc) is 20261290\'s (recomputed from a database with only 20261290) and the text is byte for byte the same', [await md5src(d), await prosrc(d) === srcOld], [md5Old, true])
  eq('after the undo owner, ACL and attributes are unchanged, and equal to 20261290\'s', [await attrs(d), aNew], [attrOld, attrOld])
  eq('the ledger: 20261316 row gone, the undo recorded', [await ledger(d, ALERT), await ledger(d, UNDO_ALERT)], [0, 1])
  await tokens(d)
  await reset(d, { mode: 'testers', listed: ['adm1', 'tester'], path: 'urgent' })
  eq('after the undo the old rule is back: only the listed admin is told in testers mode', [await run(d), brief(await obs(d), 'urgent')], [1, want(['adm1'], 'urgent')])
  const r2 = await applyFile(d, dir(ALERT)); ok('20261316 applies again after the undo', r2.ok === true, r2.msg)
  await reset(d, { mode: 'testers', listed: ['adm1', 'tester'], path: 'urgent' })
  eq('...and every admin is told again', [await run(d), brief(await obs(d), 'urgent')], [3, want(ALL3, 'urgent')])
}
{
  const d = await fresh()
  refused('the undo refuses when 20261316 is not recorded', await applyFile(d, dir(UNDO_ALERT)), 'not recorded')
  await q(d, 'pg', `INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${ALERT}', 'x')`)
  const before = await md5src(d)
  refused('the undo refuses when the live body is 20261290\'s (already restored)', await applyFile(d, dir(UNDO_ALERT)), 'live body')
  eq('  ...and the body and the ledger are untouched', [await md5src(d), await ledger(d, ALERT), await ledger(d, UNDO_ALERT)], [before, 1, 0])
}
{
  const d = await fresh(ALERT)
  await q(d, 'pg', `CREATE OR REPLACE FUNCTION public.event_review_alerts() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$ BEGIN RETURN 0; END $f$`)
  const before = await md5src(d)
  refused('the undo refuses when the live body changed after 20261316 (a later change is never overwritten)', await applyFile(d, dir(UNDO_ALERT)), 'live body')
  eq('  ...nothing changed', [await md5src(d), await ledger(d, ALERT)], [before, 1])
}
for (const [name, sql, part] of [['anon holds EXECUTE', `GRANT EXECUTE ON FUNCTION ${FN} TO anon`, 'service_role-only'], ['service_role lost EXECUTE', `REVOKE EXECUTE ON FUNCTION ${FN} FROM service_role`, 'service_role-only'],
  ['SECURITY INVOKER', `ALTER FUNCTION ${FN} SECURITY INVOKER`, 'SECURITY DEFINER']]) {
  const d = await fresh(ALERT); await q(d, 'pg', sql)
  refused(`the undo refuses when ${name}`, await applyFile(d, dir(UNDO_ALERT)), part)
}
{
  const d = await fresh(ALERT)
  const r = await applyFile(d, mutant(UNDO_ALERT, "IS DISTINCT FROM '" + md5Old + "' THEN", "IS DISTINCT FROM '00000000000000000000000000000000' THEN"))
  ok('RED FIRST for the undo\'s own proof: a wrong target hash aborts the whole undo', r.ok === false && /UNDO_ALERT_ADMINS: the restored body does not hash/.test(r.msg), r.msg)
  eq('  ...and 20261316 is still in force', [await md5src(d), await ledger(d, ALERT)], [V_NEW, 1])
}

console.log('\n10. verify_schema.sql rows (cut from the real file, run in the harness)')
const VERIFY = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
const TOKROW = cut('  -- 20261316-BEGIN', '  -- 20261316-END'), TOKROW_U = cut('  -- 20261317-BEGIN', '  -- 20261317-END'), FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
const rows = async (d, tok) => { const r = await q(d, 'pg', `SELECT status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${tok}\n) z`); return r.ok ? r.rows.map(x => x.status) : [`ERROR ${r.msg}`] }
const kept = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES
    ('H','20261290_events_organiser','x','OK'),('H','20261316_events_organiser_alert_all_admins','x','OK'),('H','20261317_undo_events_organiser_alert_all_admins','x','OK'))
    ${FILTER} ORDER BY r.migration`)).rows?.map(r => r.migration.slice(0, 8))
const setBody = (d, src) => q(d, 'pg', `CREATE OR REPLACE FUNCTION public.event_review_alerts() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$${src}$f$`)
eq('the two pieces are in the real file and each is ONE `UNION ALL SELECT` row', [TOKROW.match(/^  UNION ALL SELECT /gm)?.length, TOKROW_U.match(/^  UNION ALL SELECT /gm)?.length], [1, 1])
eq('RED: with only 20261290 the 20261316 row is false', await rows(dOld, TOKROW), [false])
eq('with 20261316 applied it is true', await rows(dNew0, TOKROW), [true])
eq('the undo row is green while the undo is not recorded', await rows(dNew0, TOKROW_U), [true])
eq('RED: the row notices 20261290\'s body even when 20261316 is recorded', await (async () => { const d = await fresh(ALERT); await setBody(d, srcOld); return rows(d, TOKROW) })(), [false])
eq('RED: the row notices the new body plus a space', await (async () => { const d = await fresh(ALERT); await setBody(d, srcNew + ' '); return rows(d, TOKROW) })(), [false])
eq('RED: the row notices the tester list back in ONE loop only (a body with the condition in the summary loop)', await (async () => { const d = await fresh(ALERT)
  await setBody(d, srcNew.replace("WHERE p.role = 'admin' LOOP\n        BEGIN\n          INSERT INTO notifications (user_id, title, body, type)\n          VALUES (r.id, 'Etkinlikler', v_pending", "WHERE p.role = 'admin' AND EXISTS (SELECT 1 FROM event_testers x WHERE x.user_id = p.id) LOOP\n        BEGIN\n          INSERT INTO notifications (user_id, title, body, type)\n          VALUES (r.id, 'Etkinlikler', v_pending")); return rows(d, TOKROW) })(), [false])
for (const [name, sql] of [['anon EXECUTE', `GRANT EXECUTE ON FUNCTION ${FN} TO anon`], ['authenticated EXECUTE', `GRANT EXECUTE ON FUNCTION ${FN} TO authenticated`], ['PUBLIC EXECUTE', `GRANT EXECUTE ON FUNCTION ${FN} TO PUBLIC`],
  ['service_role losing EXECUTE', `REVOKE EXECUTE ON FUNCTION ${FN} FROM service_role`], ['STABLE', `ALTER FUNCTION ${FN} STABLE`], ['SECURITY INVOKER', `ALTER FUNCTION ${FN} SECURITY INVOKER`], ['another search_path', `ALTER FUNCTION ${FN} SET search_path TO 'public', 'pg_temp'`]]) {
  eq(`RED: the row notices ${name}`, await (async () => { const d = await fresh(ALERT); await q(d, 'pg', sql); return rows(d, TOKROW) })(), [false])
}
eq('RED: the row is false (not an error) when the function is gone', await (async () => { const d = await fresh(ALERT); await q(d, 'pg', `DROP FUNCTION ${FN}`); return rows(d, TOKROW) })(), [false])
eq('the filter keeps all three rows in state 20261290 + 20261316 (nothing undone)', await kept(dNew0), ['20261290', '20261316', '20261317'])
{
  const d = await fresh(ALERT); await applyFile(d, dir(UNDO_ALERT))
  eq('after the undo: the 20261316 row reads false on the 20261290 body, and the filter drops it', [await rows(d, TOKROW), await kept(d)], [[false], ['20261290', '20261317']])
  eq('after the undo: the undo row (end state) is true', await rows(d, TOKROW_U), [true])
  await q(d, 'pg', `ALTER FUNCTION ${FN} STABLE`)
  eq('RED: after the undo the end-state row notices a changed attribute', await rows(d, TOKROW_U), [false])
  const d2 = await fresh(ALERT); await applyFile(d2, dir(UNDO_ALERT)); await applyFile(d2, dir(ALERT))
  eq('after the undo and a re-apply: the 20261316 row is true and required again', [await rows(d2, TOKROW), await kept(d2)], [[true], ['20261290', '20261316', '20261317']])
  const d3 = await fresh(ALERT); await applyFile(d3, dir(UNDO_ALERT)); await setBody(d3, srcOld + ' ')
  eq('RED: after the undo the end-state row notices a body that is not 20261290\'s', await rows(d3, TOKROW_U), [false])
  const d4 = await fresh(ALERT); await applyFile(d4, dir(UNDO_ALERT)); await q(d4, 'pg', `GRANT EXECUTE ON FUNCTION ${FN} TO anon`)
  eq('RED: after the undo the end-state row notices anon EXECUTE', await rows(d4, TOKROW_U), [false])
}
{
  // the real 20261291 (the undo of 20261290) after 20261316: it must apply, and the filter must then drop the 20261316 row (the function is gone)
  const d = await fresh(ALERT)
  const r = await applyFile(d, dir(UNDO))
  ok('the real 20261291 (undo of 20261290) applies AFTER 20261316 (it pins no body of event_review_alerts)', r.ok === true, r.msg)
  eq('...the function is gone, 20261290\'s ledger row is gone, 20261316\'s stays (stale), and the filter drops the 20261316 row (and keeps the undo end-state row green)',
    [await md5src(d), await ledger(d, MIG), await ledger(d, ALERT), await kept(d), await rows(d, TOKROW), await rows(d, TOKROW_U)], ['<absent>', 0, 1, ['20261317'], [false], [true]])
  const d2 = await fresh()
  const r2 = await applyFile(d2, dir(UNDO))
  ok('control: 20261291 on 20261290 alone applies too (so the result above is not 20261316\'s doing)', r2.ok === true, r2.msg)
}
{
  eq('no existing H token or count pins the old body: the real file names its md5 only in the 20261316 / 20261317 rows', [VERIFY.split(`'${md5Old}'`).length - 1, VERIFY.split(`'${md5New}'`).length - 1], [1, 1])
  eq('...and outside the 20261316 row no row names v_all or the tester condition of the function', VERIFY.replace(TOKROW, '').split('\n').filter(l => /v_all|x\.user_id = p\.id/.test(l)).filter(l => !/^\s*--/.test(l)).length, 0)
}

console.log('\n11. neither file ever calls event_review_alerts() (a call would send real pushes)')
{
  const strip = sql => sql.split('\n').map(l => l.replace(/--.*$/, '')).join('\n')
  const calls = sql => [...strip(sql).matchAll(/event_review_alerts\s*\(\s*\)/g)].filter(m => /\b(SELECT|PERFORM|CALL|EXECUTE)\s+(public\.)?$/i.test(strip(sql).slice(Math.max(0, m.index - 40), m.index))).length
  eq('positive control: the scan finds a real call (SELECT, PERFORM) in a synthetic string', [calls('SELECT public.event_review_alerts();'), calls('DO $$ BEGIN PERFORM public.event_review_alerts(); END $$;'), calls("-- SELECT public.event_review_alerts();\nSELECT 1;")], [1, 1, 0])
  eq('20261316 and 20261317: no call (the CREATE, the regprocedure lookups and the quoted names are allowed)', [calls(ALERT_SQL), calls(UNDO_SQL)], [0, 0])
  eq('...and the files still name the function (so the scan had something to read)', [/event_review_alerts\s*\(\s*\)/.test(strip(ALERT_SQL)), /event_review_alerts\s*\(\s*\)/.test(strip(UNDO_SQL))], [true, true])
}

console.log('\n12. 20261316 is applied strictly AFTER 20261312: it refuses without it, RED FIRST; 20261312 leaves the function byte for byte as it was')
const REFUSE_BLOCK = "  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations_applied WHERE filename = '20261312_events_organiser_review.sql') THEN\n    RAISE EXCEPTION 'REFUSING: 20261312_events_organiser_review.sql is not recorded in the ledger; this file is applied strictly after it. Nothing applied.';\n  END IF;\n"
const R312 = '20261312_events_organiser_review.sql is not recorded'
const stateOf = async d => [await md5src(d), await prosrc(d), await attrs(d), await ledger(d, ALERT), await ledger(d, REV), (await d.query(`SELECT count(*)::int n FROM public.schema_migrations_applied`)).rows[0].n]
{
  const d = await freshPre()
  const before = await stateOf(d)
  eq('before: on 20261290 + 20261303 + 20261308 the function is 20261290\'s and 20261312 is not recorded', [before[0], before[4]], [md5Old, 0])
  refused('20261312 never applied: 20261316 is refused with its own message (the 20261290 refusal is not what answers)', await applyFile(d, dir(ALERT)), R312)
  eq('  ...nothing changed (md5, body text, attributes + ACL, both ledger rows, ledger size)', await stateOf(d), before)
  const rv = await applyFile(d, dir(REV))
  ok('positive control: 20261312 applies on that same database (the gate runs are there)', rv.ok === true, rv.msg)
  eq('20261312 leaves event_review_alerts byte-identical: md5, the whole body text, owner / ACL / attributes / comment', [await md5src(d), await prosrc(d), await attrs(d)], [before[0], before[1], before[2]])
  eq('...and 20261312 is recorded now', await ledger(d, REV), 1)
  const r2 = await applyFile(d, dir(ALERT))
  ok('then 20261316 succeeds on that same database', r2.ok === true, r2.msg)
  eq('...it installed the new body and is recorded', [await md5src(d), await ledger(d, ALERT)], [V_NEW, 1])
}
{
  const d = await fresh()
  await q(d, 'pg', `DELETE FROM public.schema_migrations_applied WHERE filename = '${REV}'`)
  const before = await stateOf(d)
  eq('before: 20261312\'s objects are all live and only its ledger row is missing', [before[0], before[3], before[4]], [md5Old, 0, 0])
  refused('only the ledger row of 20261312 is missing: 20261316 is refused', await applyFile(d, dir(ALERT)), R312)
  eq('  ...nothing changed', await stateOf(d), before)
  await q(d, 'pg', `INSERT INTO public.schema_migrations_applied (filename, checksum) VALUES ('${REV}', 'x')`)
  const r = await applyFile(d, dir(ALERT))
  ok('positive control: with the row back, 20261316 applies on the same database', r.ok === true, r.msg)
}
{
  const mp = mutant(ALERT, REFUSE_BLOCK, '')
  const d = await freshPre()
  const r = await applyFile(d, mp)
  ok('RED FIRST: a mutant of 20261316 WITHOUT the new refusal applies on a database without 20261312 (so the refusal is the only thing that stops the real file)', r.ok === true, r.msg)
  eq('  ...and it really installed the new body there (20261312 never recorded)', [await md5src(d), await ledger(d, ALERT), await ledger(d, REV)], [V_NEW, 1, 0])
  refused('  ...and the REAL file on an identical database is refused', await applyFile(await freshPre(), dir(ALERT)), R312)
  const d2 = await fresh(); await q(d2, 'pg', `DELETE FROM public.schema_migrations_applied WHERE filename = '${REV}'`)
  const r2 = await applyFile(d2, mp)
  ok('RED FIRST (ledger row only): the mutant applies when only the row of 20261312 is missing', r2.ok === true, r2.msg)
}

console.log('\n13. verify_schema.sql rows after both files (cut from the real file, run in the harness)')
const TOK312 = cut('  -- 20261312-BEGIN', '  -- 20261312-END')
eq('the 20261312 piece is in the real file and is ONE `UNION ALL SELECT` row', TOK312.match(/^  UNION ALL SELECT /gm)?.length, 1)
eq('after 20261312 and 20261316: the 20261312, 20261316 and 20261317 rows are ALL true', [await rows(dNew0, TOK312), await rows(dNew0, TOKROW), await rows(dNew0, TOKROW_U)], [[true], [true], [true]])
eq('with 20261312 applied but NOT 20261316: the 20261312 row is true, the 20261316 row is FALSE (red until applied), the 20261317 row is green (pending by design)', [await rows(dOld, TOK312), await rows(dOld, TOKROW), await rows(dOld, TOKROW_U)], [[true], [false], [true]])
{
  const d = await freshPre()
  eq('without 20261312 (and so without 20261316): the 20261312 row is false and the 20261316 row is false', [await rows(d, TOK312), await rows(d, TOKROW)], [[false], [false]])
}

console.log('\n14. the undo 20261317 works with 20261313 applied before it, after it, and not at all; 20261313 applies while 20261316 is in force')
const kept5 = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES
    ('H','20261290_events_organiser','x','OK'),('H','20261312_events_organiser_review','x','OK'),('H','20261313_undo_events_organiser_review','x','OK'),
    ('H','20261316_events_organiser_alert_all_admins','x','OK'),('H','20261317_undo_events_organiser_alert_all_admins','x','OK'))
    ${FILTER} ORDER BY r.migration`)).rows?.map(r => r.migration.slice(0, 8))
for (const [label, order, keptWant] of [
  ['20261313 applied BEFORE the undo', [UNDO_REV, UNDO_ALERT], ['20261290', '20261313', '20261317']],
  ['20261313 applied AFTER the undo', [UNDO_ALERT, UNDO_REV], ['20261290', '20261313', '20261317']],
  ['20261313 NOT applied', [UNDO_ALERT], ['20261290', '20261312', '20261313', '20261317']]]) {
  const d = await fresh(ALERT)
  for (const f of order) {
    const r = await applyFile(d, dir(f)); ok(`${label}: ${f.slice(0, 8)} applies`, r.ok === true, r.msg)
    if (f === UNDO_REV && order[0] === UNDO_REV) eq(`${label}: 20261313 applied while 20261316 is in force leaves the new body, the 20261316 row and its ledger row untouched`, [await md5src(d), await ledger(d, ALERT), await ledger(d, REV), await rows(d, TOKROW)], [V_NEW, 1, 0, [true]])
  }
  eq(`${label}: md5(prosrc) is 20261290's, the text is byte for byte the same, owner / ACL / attributes are 20261290's`, [await md5src(d), await prosrc(d) === srcOld, await attrs(d)], [md5Old, true, attrOld])
  eq(`${label}: ledger: 20261316 gone, 20261317 recorded, 20261312 ${order.includes(UNDO_REV) ? 'gone, 20261313 recorded' : 'still recorded, 20261313 not recorded'}`,
    [await ledger(d, ALERT), await ledger(d, UNDO_ALERT), await ledger(d, REV), await ledger(d, UNDO_REV)], [0, 1, order.includes(UNDO_REV) ? 0 : 1, order.includes(UNDO_REV) ? 1 : 0])
  await tokens(d); await reset(d, { mode: 'testers', listed: ['adm1', 'tester'], path: 'urgent' })
  eq(`${label}: the old rule is back (only the listed admin is told in testers mode)`, [await run(d), brief(await obs(d), 'urgent')], [1, want(['adm1'], 'urgent')])
  eq(`${label}: verify rows: the 20261316 row reads false, the undo row is true, the filter keeps exactly the end-state rows`, [await rows(d, TOKROW), await rows(d, TOKROW_U), await kept5(d)], [[false], [true], keptWant])
  if (order.includes(UNDO_REV)) {
    refused(`${label}: re-applying 20261316 now is refused (20261312's ledger row is gone)`, await applyFile(d, dir(ALERT)), R312)
    const a1 = await applyFile(d, dir(REV)), a2 = await applyFile(d, dir(ALERT))
    ok(`${label}: positive control: 20261312 again (gate runs still there), then 20261316 applies again`, a1.ok === true && a2.ok === true, `${a1.msg} / ${a2.msg}`)
  }
}
{
  const d = await fresh(ALERT)
  eq('with 20261316 in force and nothing undone: the filter keeps all five rows', await kept5(d), ['20261290', '20261312', '20261313', '20261316', '20261317'])
  const r = await applyFile(d, dir(UNDO_REV))
  ok('the real 20261313 applies while 20261316 is in force (it never reads event_review_alerts)', r.ok === true, r.msg)
}

console.log('\n15. the real 20261291 after 20261316, in the documented undo order (20261313, then 20261309, then 20261291)')
{
  const d = await fresh(ALERT)
  const res = []
  for (const f of [UNDO_REV, UNDO_LIM, UNDO]) { const r = await applyFile(d, dir(f)); res.push(r); ok(`${f.slice(0, 8)} applies with 20261316 still in force`, r.ok === true, r.msg) }
  eq('...the function is gone, 20261290\'s ledger row is gone, 20261316\'s stays (stale), 20261312\'s is gone', [await md5src(d), await ledger(d, MIG), await ledger(d, ALERT), await ledger(d, REV)], ['<absent>', 0, 1, 0])
  eq('...the 20261316 row reads false (the function is gone) and the filter DROPS it (and the 20261312 and 20261290 rows); the two end-state undo rows stay and are true', [await rows(d, TOKROW), await kept5(d), await rows(d, TOKROW_U)], [[false], ['20261313', '20261317'], [true]])
}

console.log(`\n${nOk} passed, ${bad} failed`)
process.exit(bad ? 1 : 0)
