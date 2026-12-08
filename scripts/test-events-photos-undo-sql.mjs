// 20261268 (the UNDO of 20261264 + 20261266) against the PGlite harness, seeded from the LIVE 7 Dec definitions
// (scripts/lib/events-photos-fixture.mjs, probe run 47907971083). PGlite = PostgreSQL 18; prod is 17.6.
//
// THE QUESTION: after 20261264 + 20261266 and then the undo, is every catalog row EXACTLY what it was before 20261264?
// The "before" is what the harness built from the probed definitions. Where the probe recorded nothing (events table ACL and column
// ACLs, PUBLIC grants, the other places triggers, bucket rows, function ACLs) "exactly" means "what the harness built", NOT live;
// a read-only catalog probe of those items (drafted in the hand-off, not in the repo, never run) is what would close that.
// Also proved here: the undo refuses where it must, 20261265 refuses afterwards, 20261264 + 20261266 apply again and give back
// the post-1264 state, and the verify_schema.sql pieces (the report filter, the undone-state token, the 1042 count) behave.
// Run by hand: node scripts/test-events-photos-undo-sql.mjs
// Red-first on purpose (the break must land and the compare must name it):
//   UNDO_TEST_FILE=<mutated copy> [UNDO_TEST_STRIP_VERIFY=1] node scripts/test-events-photos-undo-sql.mjs
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
import { dir, SOC1, SOC2, P1, PC, P2, UNDO, CUST, OTHER, ADMIN, E_APP, E_CX, E_PEND, E_ADM, FIXTURE } from './lib/events-photos-fixture.mjs'

let UNDO_PATH = process.env.UNDO_TEST_FILE || dir(UNDO)
if (process.env.UNDO_TEST_STRIP_VERIFY) {
  const sql = readFileSync(UNDO_PATH, 'utf8')
  const a = sql.indexOf('-- ─── 8. VERIFICATION'), b = sql.indexOf('-- ─── ledger:stamp:begin')
  if (a < 0 || b < a) throw new Error('verification section not found')
  UNDO_PATH = join(mkdtempSync(join(tmpdir(), 'undo-')), UNDO)
  writeFileSync(UNDO_PATH, sql.slice(0, a) + sql.slice(b))
  console.log('(the undo file runs WITHOUT its own verification section: only the compare below can notice a break)')
}
if (process.env.UNDO_TEST_FILE) console.log(`(undo under test: ${UNDO_PATH})`)

let bad = 0, nOk = 0
const ok = (name, cond, detail = '') => { if (cond) nOk++; else bad++; console.log(`  ${cond ? 'ok ' : 'BAD'} ${name}${cond || !detail ? '' : `  -- ${detail}`}`) }
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }
const apply = async (d, ...files) => { for (const f of files) { const r = await applyFile(d, f.includes('/') ? f : dir(f)); if (!r.ok) return { ...r, file: f } } return { ok: true } }
const q = async (d, who, sql) => {
  await d.exec('RESET ROLE;')
  if (who === 'pg') await d.query("SELECT set_config('request.jwt.claims','',false)")
  else {
    const claims = who === 'anon' ? '' : JSON.stringify({ sub: { cust: CUST, other: OTHER, admin: ADMIN, guest: CUST }[who], role: 'authenticated', ...(who === 'guest' ? { is_anonymous: true } : {}) })
    await d.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
    await d.exec(`SET ROLE ${who === 'anon' ? 'anon' : 'authenticated'};`)
  }
  try { const r = await d.query(sql); return { ok: true, rows: r.rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}

// ── the verify_schema.sql pieces under test, cut out of the real file ───────────────────────────────────────
const VERIFY = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
const UNDO_TOKEN = cut("  -- 20261268 (the undo of 20261264 + 20261266)", '  -- 20261264 (a): events.')
const FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
const TOK1042 = cut("UNION ALL SELECT '1042_capture_dashboard_storage_policies'", "UNION ALL SELECT '1041_avatars_drop_dashboard_policies'")
const tokenOf = async (d, tok) => (await q(d, 'pg', `SELECT status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${tok}) z`)).rows?.map(r => r.status)
const keptByFilter = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES
    ('A','20261264_events_photos_security','x','OK'),('H','20261266_place_photo_changes','x','OK'),('H','1042_capture_dashboard_storage_policies','x','OK'))
    ${FILTER} ORDER BY r.migration`)).rows?.map(r => r.migration.slice(0, 8))
const NAMES_1042 = TOK1042.slice(TOK1042.indexOf('policyname NOT IN ('), TOK1042.indexOf(')) = 0')).match(/'([^']+)'/g).map(x => x.slice(1, -1))

// ── catalog snapshots ──────────────────────────────────────────────────────────────────────────────────────
const SNAP = {
  policies: `SELECT concat_ws('|', schemaname, tablename, policyname, permissive, roles::text, cmd, coalesce(qual,'<null>'), coalesce(with_check,'<null>')) x FROM pg_policies WHERE schemaname IN ('public','storage')`,
  'table ACL + RLS': `SELECT concat_ws('|', n.nspname, c.relname, c.relkind, coalesce(c.relacl::text,'<null>'), c.relrowsecurity) x FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','storage') AND c.relkind IN ('r','p','v','m','S')`,
  'column ACL': `SELECT concat_ws('|', n.nspname, c.relname, a.attname, a.attacl::text) x FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE a.attacl IS NOT NULL AND NOT a.attisdropped AND n.nspname IN ('public','storage')`,
  triggers: `SELECT concat_ws('|', n.nspname, c.relname, t.tgname, t.tgenabled, pg_get_triggerdef(t.oid)) x FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE NOT t.tgisinternal AND n.nspname IN ('public','storage')`,
  'functions (def md5 + ACL + owner + path)': `SELECT concat_ws('|', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), p.prosecdef, coalesce(p.proconfig::text,'<null>'), coalesce(p.proacl::text,'<null>'), pg_get_userbyid(p.proowner), md5(pg_get_functiondef(p.oid))) x FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','storage','auth') AND p.prokind='f'`,
  'tables in public': `SELECT c.relname x FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')`,
  'columns of public tables': `SELECT concat_ws('|', c.relname, a.attname, format_type(a.atttypid,a.atttypmod), a.attnotnull, coalesce(pg_get_expr(d.adbin,d.adrelid),'<null>')) x FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped`,
  'constraints + indexes (public)': `SELECT c.conrelid::regclass::text||'|'||c.conname||'|'||pg_get_constraintdef(c.oid) x FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' UNION ALL SELECT tablename||'|'||indexdef FROM pg_indexes WHERE schemaname='public'`,
  'ledger rows (filename+checksum, without the undo)': `SELECT filename||'|'||checksum x FROM public.schema_migrations_applied WHERE filename <> '${UNDO}'`,
  'buckets (without the two new ones)': `SELECT concat_ws('|', id, public, coalesce(file_size_limit::text,'<null>'), coalesce(allowed_mime_types::text,'<null>')) x FROM storage.buckets WHERE id NOT IN ('place-submissions','photo-quarantine')`,
}
const snapshot = async d => { const o = {}; for (const [k, sql] of Object.entries(SNAP)) o[k] = (await d.query(sql)).rows.map(r => r.x).sort(); return o }
const diff = (a, b) => Object.keys(SNAP).flatMap(k => {
  const A = new Set(a[k]), B = new Set(b[k])
  return [...a[k].filter(x => !B.has(x)).map(x => `${k}: ONLY BEFORE  ${x.slice(0, 200)}`), ...b[k].filter(x => !A.has(x)).map(x => `${k}: ONLY AFTER   ${x.slice(0, 200)}`)]
})
const compare = (name, before, after) => {
  const dif = diff(before, after)
  console.log(`  rows per catalog (before = after expected): ${Object.keys(SNAP).map(k => `${k} ${before[k].length}/${after[k].length}`).join('; ')}`)
  ok(`${name}: every catalog identical (${dif.length} difference(s))`, dif.length === 0, dif.length ? `\n      ${dif.join('\n      ')}` : '')
  return dif
}

const fresh = async () => {
  const d = await freshDb(FIXTURE)
  // pad storage.objects to the production count of 43 with policies whose names the 1042 token knows (the fixture has 7)
  await d.exec(`DROP POLICY "other bucket read" ON storage.objects;`)
  const have = new Set((await d.query(`SELECT policyname FROM pg_policies WHERE schemaname='storage' AND tablename='objects'`)).rows.map(r => r.policyname))
  const reserved = new Set(['event_images_admin_insert', 'event_images_admin_delete', 'place_submissions_insert', 'place_submissions_select', 'place_submissions_delete', 'place_submissions_admin_move', 'place_photos_admin_insert'])
  const spare = NAMES_1042.filter(n => !have.has(n) && !reserved.has(n))
  for (let i = 0; have.size + i < 43; i++) await d.exec(`CREATE POLICY "${spare[i]}" ON storage.objects FOR SELECT TO public USING (bucket_id = 'pad-${i}');`)
  const r = await apply(d, SOC1, SOC2)
  if (!r.ok) throw new Error(`fixture: ${r.msg}`)
  return d
}
const seedEvents = d => d.exec(`
  DELETE FROM public.events;
  INSERT INTO public.events (id, organizer_id, organizer_name, title, start_date, status, source) VALUES
   ('${E_APP}','${CUST}','o','approved one',now()+interval '2 days','approved','manual'),
   ('${E_CX}','${CUST}','o','cancelled one',now()+interval '2 days','cancelled','manual'),
   ('${E_PEND}','${CUST}','o','pending one',now()+interval '2 days','pending','manual'),
   ('${E_ADM}','${ADMIN}','o','admin one',now()+interval '2 days','approved','manual');`)
const count = async d => (await d.query(`SELECT count(*)::int n FROM pg_policies WHERE schemaname='storage' AND tablename='objects'`)).rows[0].n

// ═════ A. 1264 + 1266 applied, then undone ═════════════════════════════════════════════════════════════════
console.log('A. 20261264 + 20261266 applied, then the undo')
const A = await fresh()
eq('fixture: storage.objects carries the production 43 policies', await count(A), 43)
const preA = await snapshot(A)
eq('undone-state token before anything (pending by design)', await tokenOf(A, UNDO_TOKEN), [true])
eq('1042 token with nothing applied: red (47 required)', await tokenOf(A, TOK1042), [false])
eq('report filter with no undo recorded keeps every row', await keptByFilter(A), ['1042_cap', '20261264', '20261266'])
ok('20261264 + 20261266 apply (their own assertions pass)', (await apply(A, P1, PC)).ok)
const midA = await snapshot(A)
eq('storage.objects after 1264: 47', await count(A), 47)
eq('1042 token after 1264: green at 47', await tokenOf(A, TOK1042), [true])
eq('undone-state token while the undo is not recorded', await tokenOf(A, UNDO_TOKEN), [true])
ok('POSITIVE CONTROL: the snapshot sees 20261264/66 (policies, column ACL, triggers, functions, tables, ledger all differ)',
  ['policies', 'column ACL', 'triggers', 'functions (def md5 + ACL + owner + path)', 'tables in public', 'ledger rows (filename+checksum, without the undo)'].every(k => JSON.stringify(preA[k]) !== JSON.stringify(midA[k])))
await seedEvents(A)
ok('  1264 state: customer INSERT draft refused', !(await q(A, 'cust', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status) VALUES ('${CUST}','o','t',now(),'draft')`)).ok)
ok('  1264 state: organizer_id unreadable for authenticated', !(await q(A, 'cust', `SELECT organizer_id FROM public.events`)).ok)
ok('  1264 state: customer INSERT into event-images refused', !(await q(A, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('event-images','events/${CUST}/a.jpg')`)).ok)

const rU = await apply(A, UNDO_PATH)
ok('the undo applies, its own assertions pass', rU.ok, rU.msg)
if (!rU.ok) { console.log(`\nthe undo did not apply: ${bad} FAILED`); process.exit(1) }
const postA = await snapshot(A)
const difA = compare('undo vs the state before 20261264', preA, postA)
eq('storage.objects after the undo: back to 43', await count(A), 43)
eq('ledger after the undo: 1264, 1266 gone, the undo recorded, the social files untouched',
  (await A.query(`SELECT filename FROM public.schema_migrations_applied ORDER BY 1`)).rows.map(r => r.filename.slice(0, 8)), ['20261260', '20261261', '20261268'])
console.log(`  buckets that stay: ${JSON.stringify((await A.query(`SELECT id, public FROM storage.buckets WHERE id IN ('place-submissions','photo-quarantine') ORDER BY id`)).rows)}`)
eq('the two new buckets STAY, private', (await A.query(`SELECT id, public FROM storage.buckets WHERE id IN ('place-submissions','photo-quarantine') ORDER BY id`)).rows, [{ id: 'photo-quarantine', public: false }, { id: 'place-submissions', public: false }])
eq('undone-state token after the undo: green', await tokenOf(A, UNDO_TOKEN), [true])
eq('1042 token after the undo: green at 43', await tokenOf(A, TOK1042), [true])
eq('report filter after the undo drops the 20261264 and 20261266 rows, keeps the others', await keptByFilter(A), ['1042_cap'])

console.log(' behaviour after the undo (the 7 Dec behaviour is back; every refusal above has its allowed twin here)')
await seedEvents(A)
ok('customer INSERT draft works again', (await q(A, 'cust', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status) VALUES ('${CUST}','o','t',now(),'draft')`)).ok)
ok('guest claim INSERT still refused (no_anon_insert_events is one of the six)', !(await q(A, 'guest', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status) VALUES ('${CUST}','o','t',now(),'draft')`)).ok)
ok('owner edit of an approved event works and it STAYS approved', (await q(A, 'cust', `UPDATE public.events SET title='edited' WHERE id='${E_APP}'`)).ok
  && (await q(A, 'pg', `SELECT status FROM public.events WHERE id='${E_APP}'`)).rows[0].status === 'approved')
ok('owner edit of a cancelled event works again', (await q(A, 'cust', `UPDATE public.events SET title='x' WHERE id='${E_CX}'`)).ok)
ok('owner may set source again', (await q(A, 'cust', `UPDATE public.events SET source='gisekibris' WHERE id='${E_PEND}'`)).ok)
ok('owner still cannot approve its own pending event (status rule kept)', !(await q(A, 'cust', `UPDATE public.events SET status='approved' WHERE id='${E_PEND}'`)).ok)
ok('authenticated reads organizer_id and SELECT *', (await q(A, 'cust', `SELECT organizer_id FROM public.events`)).ok && (await q(A, 'cust', `SELECT * FROM public.events`)).ok)
ok('anon reads organizer_id', (await q(A, 'anon', `SELECT organizer_id FROM public.events`)).ok)
ok('admin_event_organizers is gone', !(await q(A, 'admin', `SELECT * FROM public.admin_event_organizers(ARRAY['${E_PEND}']::uuid[])`)).ok)
ok('customer INSERT into event-images (own folder) works again', (await q(A, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('event-images','events/${CUST}/a.jpg')`)).ok)
ok('guest claim INSERT into event-images refused (the restored policy keeps its guest guard)', !(await q(A, 'guest', `INSERT INTO storage.objects (bucket_id,name) VALUES ('event-images','events/${CUST}/b.jpg')`)).ok)
ok('another customer deletes nothing', ((await q(A, 'other', `DELETE FROM storage.objects WHERE bucket_id='event-images' RETURNING id`)).rows ?? []).length === 0)
ok('owner deletes the own-folder object', ((await q(A, 'cust', `DELETE FROM storage.objects WHERE bucket_id='event-images' RETURNING id`)).rows ?? []).length === 1)
ok('place-submissions is closed to every app role (no policy left; positive control: an insert as postgres works)',
  !(await q(A, 'cust', `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-submissions','${CUST}/1700000000000/0.jpg')`)).ok
  && (await q(A, 'pg', `INSERT INTO storage.objects (bucket_id,name) VALUES ('place-submissions','${CUST}/1700000000000/0.jpg')`)).ok)
await A.exec(`DELETE FROM storage.objects WHERE bucket_id='place-submissions'`)

console.log(' the undo-state controls: a tampered undone state turns the token red')
await A.exec(`REVOKE SELECT ON public.events FROM anon`)
eq('events SELECT revoked from anon after the undo', await tokenOf(A, UNDO_TOKEN), [false])
await A.exec(`GRANT SELECT ON public.events TO anon`)
eq('  ... restored: green', await tokenOf(A, UNDO_TOKEN), [true])
await A.exec(`CREATE POLICY stray ON storage.objects FOR SELECT TO public USING (bucket_id = 'pad-x')`)
eq('a stray storage policy after the undo (44): the 1042 token is red', await tokenOf(A, TOK1042), [false])
await A.exec(`DROP POLICY stray ON storage.objects`)
await A.exec(`CREATE FUNCTION public.admin_event_organizers(p uuid[]) RETURNS int LANGUAGE sql AS $f$ select 1 $f$`)
eq('admin_event_organizers recreated after the undo: token red', await tokenOf(A, UNDO_TOKEN), [false])
await A.exec(`DROP FUNCTION public.admin_event_organizers(uuid[])`)
eq('  ... dropped again: green', await tokenOf(A, UNDO_TOKEN), [true])

for (const b of ['place-submissions', 'photo-quarantine']) {
  await A.exec(`UPDATE storage.buckets SET public = true WHERE id = '${b}'`)
  eq(`${b} made public after the undo: token red`, await tokenOf(A, UNDO_TOKEN), [false])
  await A.exec(`UPDATE storage.buckets SET public = false WHERE id = '${b}'`)
  eq(`  ... private again: green`, await tokenOf(A, UNDO_TOKEN), [true])
}

console.log(' after the undo')
const rP2 = await applyFile(A, dir(P2))
ok('20261265 REFUSES (its pre-check reads the ledger row of 20261264, now gone)', !rP2.ok && rP2.msg.includes('20261264_events_photos_security.sql has not been applied'), rP2.msg)
compare('state unchanged by the refused 20261265', postA, await snapshot(A))
ok('20261264 applies AGAIN (not "already recorded" any more; its pre-check accepts the restored 7 Dec ev_guard_write)', (await apply(A, P1)).ok)
eq('report filter with only 20261264 re-applied: 20261264 required, 20261266 still filtered', await keptByFilter(A), ['1042_cap', '20261264'])
ok('20261266 applies AGAIN', (await apply(A, PC)).ok)
eq('report filter once both are back: every row counts again', await keptByFilter(A), ['1042_cap', '20261264', '20261266'])
compare('re-applied 20261264 + 20261266 vs the first time', midA, await snapshot(A))
eq('1042 token back at 47', await tokenOf(A, TOK1042), [true])
eq('undone-state token with both re-recorded', await tokenOf(A, UNDO_TOKEN), [true])
ok('20261265 now applies (phase 2 depends on 20261264 again)', (await apply(A, P2)).ok)

// ═════ B. 20261264 only (a release run stops at the first failure) ═════════════════════════════════════
console.log('\nB. 20261264 only, then the undo')
const B = await fresh()
const preB = await snapshot(B)
ok('20261264 applies', (await apply(B, P1)).ok)
const rUB = await apply(B, UNDO_PATH)
ok('the undo applies with 20261266 never applied', rUB.ok, rUB.msg)
compare('undo vs the state before 20261264 (1264-only path)', preB, await snapshot(B))
eq('1042 token after the undo: green at 43', await tokenOf(B, TOK1042), [true])
eq('undone-state token', await tokenOf(B, UNDO_TOKEN), [true])
ok('20261264 + 20261266 apply again from here (one run, name order)', (await apply(B, P1, PC)).ok)

// ═════ C. refusals ═════════════════════════════════════════════════════════════════════════════════════
console.log('\nC. the undo refuses')
{
  const d = await fresh(); const s0 = await snapshot(d)
  const r = await applyFile(d, UNDO_PATH)
  ok('nothing applied: refuses (20261264 not recorded)', !r.ok && r.msg.includes('20261264_events_photos_security.sql is not recorded'), r.msg)
  compare('  and leaves nothing behind', s0, await snapshot(d))
}
{
  const d = await fresh(); await apply(d, P1, P2); const s0 = await snapshot(d)
  const r = await applyFile(d, UNDO_PATH)
  ok('20261265 recorded: refuses', !r.ok && r.msg.includes('20261265_place_photos_admin_insert.sql is recorded'), r.msg)
  compare('  and leaves nothing behind', s0, await snapshot(d))
  const e = await d.query(`SELECT count(*)::int n FROM pg_policies WHERE schemaname='storage' AND policyname='place_photos_admin_insert'`)
  ok('  positive control: that state really had 1265 applied', e.rows[0].n === 1)
}
{
  const d = await fresh(); await apply(d, P1)
  await d.exec(`CREATE OR REPLACE FUNCTION public.ev_guard_write() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$;`)
  const r = await applyFile(d, UNDO_PATH)
  ok('an ev_guard_write body nobody has seen: refuses', !r.ok && r.msg.includes('neither the 7 Dec one nor 20261264'), r.msg)
}
{
  const d = await fresh(); await apply(d, P1)
  await d.exec(`CREATE OR REPLACE FUNCTION public.ev_guard_write() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN /* ev_guard_write v2 (20261264) */ RETURN NEW; END $f$;`)
  const r = await applyFile(d, UNDO_PATH)
  ok('a body that only carries the 20261264 marker text: refuses', !r.ok && r.msg.includes('neither the 7 Dec one nor 20261264'), r.msg)
}

console.log(`\ncounts: ok ${nOk}, BAD ${bad}`)
console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
