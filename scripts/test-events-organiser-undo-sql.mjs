// 20261291 (the UNDO of 20261290, Events organiser) against the PGlite harness (PostgreSQL 18; prod is 17.6).
// Fixture: scripts/lib/events-organiser-fixture.mjs (the live 7 Dec definitions + stubs; every id here is fabricated).
//
// THE QUESTION: after 20261290 and then the undo, is every catalog row EXACTLY what it was before 20261290, is the row data of events /
// places / profiles / content_reports / event_going unchanged, does the undo refuse where it must (each refusal red-first: nothing changed after
// it, and the same database WITHOUT the bad row undoes fine), do 20261268 and 20261290 run again afterwards, and do the verify_schema.sql
// pieces (the undone-state token, the report filter, every count token that switches on 20261290) read right in the four states
// (neither; 20261290; undone; undone then 20261268) and after a re-apply.
// Where the fixture records nothing about the live catalog (events table ACLs, bucket rows, other triggers) "exactly" means "what the
// harness built", NOT live. NOT evidence of: pg_cron / Storage / PostgREST on the real database, PG 17 renderings.
// Run by hand: node scripts/test-events-organiser-undo-sql.mjs
//   node scripts/test-events-organiser-undo-sql.mjs --print-md5   prints the md5(prosrc) pairs the undo file must carry (recomputed from 20261290)
//   UNDO_TEST_FILE=<mutated copy> [UNDO_TEST_STRIP_VERIFY=1] node scripts/test-events-organiser-undo-sql.mjs   red-first runs by hand
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshDb, applyFile as applyRaw } from './migration-harness.mjs'
import { FIXTURE, dir, SOC1, SOC2, P1, PC, MIG, UNDO, UNDO_PHOTOS, CUST, OTHER, ADMIN, U5, U6 } from './lib/events-organiser-fixture.mjs'
import { P2 } from './lib/events-photos-fixture.mjs'

let UNDO_PATH = process.env.UNDO_TEST_FILE || dir(UNDO)
if (process.env.UNDO_TEST_STRIP_VERIFY) {
  UNDO_PATH = stripVerify(UNDO_PATH)
  console.log('(the undo file runs WITHOUT its own verification section: only the compare below can notice a break)')
}
function stripVerify(path) {
  const sql = readFileSync(path, 'utf8')
  const a = sql.indexOf('-- verification:begin'), b = sql.indexOf('-- verification:end')
  if (a < 0 || b < a) throw new Error('verification section not found')
  const p = join(mkdtempSync(join(tmpdir(), 'undo-')), UNDO)
  writeFileSync(p, sql.slice(0, a) + sql.slice(b)); return p
}
const mutantOf = (from, to, base = UNDO_PATH) => {
  const sql = readFileSync(base, 'utf8')
  if (!sql.includes(from)) throw new Error(`anchor not found: ${from}`)
  const p = join(mkdtempSync(join(tmpdir(), 'undo-')), UNDO)
  writeFileSync(p, sql.replace(from, to)); return p
}

let bad = 0, nOk = 0
const ok = (name, cond, detail = '') => { if (cond) nOk++; else bad++; console.log(`  ${cond ? 'ok ' : 'BAD'} ${name}${cond || !detail ? '' : `  -- ${detail}`}`) }
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
const applyFile = async (d, p) => { const r = await applyRaw(d, p); if (!r.ok) await d.exec('ROLLBACK;').catch(() => {}); return r }
const apply = async (d, ...files) => { for (const f of files) { const r = await applyFile(d, f.includes('/') ? f : dir(f)); if (!r.ok) return { ...r, file: f } } return { ok: true } }
const q = async (d, who, sql) => {
  await d.exec('RESET ROLE;')
  if (who === 'pg') await d.query("SELECT set_config('request.jwt.claims','',false)")
  else {
    const claims = who === 'anon' ? '' : JSON.stringify({ sub: { cust: CUST, other: OTHER, admin: ADMIN }[who], role: 'authenticated' })
    await d.query("SELECT set_config('request.jwt.claims', $1, false)", [claims])
    await d.exec(`SET ROLE ${who === 'anon' ? 'anon' : 'authenticated'};`)
  }
  try { const r = await d.query(sql); return { ok: true, rows: r.rows } }
  catch (e) { return { ok: false, msg: String(e.message || e).split('\n')[0] } }
  finally { await d.exec('RESET ROLE;') }
}

// ── the 9 md5(prosrc) pairs, recomputed from 20261290 itself ───────────────────────────────────────────────
const SIGS = ['public.event_public_card(uuid)', 'public.event_going_count(uuid)', 'public.event_going_counts(uuid[])', 'public.my_event_plans()',
  'public.explore_category_counts()', 'public.check_in(uuid,double precision,double precision,double precision)',
  'public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)', 'public.auto_hide_reported_content()', 'public.ev_guard_write()']
const BASE = [SOC1, SOC2, P1, PC]

// ── the verify_schema.sql pieces under test, cut out of the real file ───────────────────────────────────────
const VERIFY = readFileSync(fileURLToPath(new URL('../supabase/verify_schema.sql', import.meta.url)), 'utf8')
const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
const TOK_UNDO = cut('  -- 20261291-BEGIN', '  -- 20261291-END')
const TOK_268 = cut('  -- 20261268 (the undo of 20261264 + 20261266)', '  -- 20261264 (a): events.')
const TOK_1290 = cut('  -- 20261290-BEGIN', '  -- 20261290-END')
const FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
const TOK1042 = cut("UNION ALL SELECT '1042_capture_dashboard_storage_policies'", "UNION ALL SELECT '1041_avatars_drop_dashboard_policies'")
const TOK_LIST = cut("UNION ALL SELECT '1026_student_education','content_reports admits the 5 old types", '-- ► BUMPED FROM 9 TO 10')
const TOK_1066 = cut("UNION ALL SELECT '1066_notification_type','", '-- ── 1067:')
const CASE_1066 = (() => { const m = TOK_1066.match(/count\(\*\) = (11[\s\S]*?)\n\s*AND bool_and/); if (!m) throw new Error('1066 CASE anchor missing'); return m[1] })()
const TOK_GOING = (() => { const a = VERIFY.indexOf("UNION ALL SELECT '20261261_event_going'"); const b = VERIFY.indexOf('UNION ALL SELECT', a + 30); if (a < 0 || b < 0) throw new Error('going token'); return VERIFY.slice(a, b) })()
const TOK_64A = cut("UNION ALL SELECT '20261264_events_photos_security','events: admin-only INSERT", '-- 20261264 (b)')
const TOK_64B = cut("UNION ALL SELECT '20261264_events_photos_security','admin_event_organizers: DEFINER", '-- 20261264 (c)')
const NAMES_1042 = TOK1042.slice(TOK1042.indexOf('policyname NOT IN ('), TOK1042.indexOf(')) = 0')).match(/'([^']+)'/g).map(x => x.slice(1, -1))
const tokenRows = async (d, tok) => { const r = await q(d, 'pg', `SELECT status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${tok}\n) z`); return r.ok ? r.rows.map(x => x.status) : [`ERROR ${r.msg}`] }
const keptByFilter = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES
    ('A','20261264_events_photos_security','x','OK'),('H','20261266_place_photo_changes','x','OK'),('H','20261290_events_organiser','x','OK'),('H','20261291_undo_events_organiser','x','OK'),('H','1042_capture_dashboard_storage_policies','x','OK'))
    ${FILTER} ORDER BY r.migration`)).rows?.map(r => r.migration.slice(0, 8))

// ── catalog snapshots ──────────────────────────────────────────────────────────────────────────────────────
const SNAP = {
  policies: `SELECT concat_ws('|', schemaname, tablename, policyname, permissive, roles::text, cmd, coalesce(qual,'<null>'), coalesce(with_check,'<null>')) x FROM pg_policies WHERE schemaname IN ('public','storage')`,
  'table ACL + RLS + comment': `SELECT concat_ws('|', n.nspname, c.relname, c.relkind, coalesce(c.relacl::text,'<null>'), c.relrowsecurity, coalesce(obj_description(c.oid,'pg_class'),'<null>')) x FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','storage','private') AND c.relkind IN ('r','p','v','m','S')`,
  'column ACL': `SELECT concat_ws('|', n.nspname, c.relname, a.attname, a.attacl::text) x FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE a.attacl IS NOT NULL AND NOT a.attisdropped AND n.nspname IN ('public','storage')`,
  'column comments': `SELECT concat_ws('|', c.relname, a.attname, col_description(c.oid, a.attnum)) x FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped AND col_description(c.oid, a.attnum) IS NOT NULL`,
  triggers: `SELECT concat_ws('|', n.nspname, c.relname, t.tgname, t.tgenabled, pg_get_triggerdef(t.oid)) x FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE NOT t.tgisinternal AND n.nspname IN ('public','storage','private')`,
  'functions (def md5 + ACL + owner + path + comment)': `SELECT concat_ws('|', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), p.prosecdef, coalesce(p.proconfig::text,'<null>'), coalesce(p.proacl::text,'<null>'), pg_get_userbyid(p.proowner), md5(pg_get_functiondef(p.oid)), coalesce(obj_description(p.oid,'pg_proc'),'<null>')) x FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private','storage','auth') AND p.prokind='f'`,
  'tables in public + private': `SELECT n.nspname||'.'||c.relname x FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','private') AND c.relkind IN ('r','p')`,
  'columns of public tables': `SELECT concat_ws('|', c.relname, a.attname, format_type(a.atttypid,a.atttypmod), a.attnotnull, coalesce(pg_get_expr(d.adbin,d.adrelid),'<null>')) x FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped`,
  'constraints + indexes (public)': `SELECT c.conrelid::regclass::text||'|'||c.conname||'|'||pg_get_constraintdef(c.oid) x FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' UNION ALL SELECT tablename||'|'||indexdef FROM pg_indexes WHERE schemaname='public'`,
  'ledger rows (filename+checksum, without the undo files)': `SELECT filename||'|'||checksum x FROM public.schema_migrations_applied WHERE filename NOT IN ('${UNDO}', '${UNDO_PHOTOS}')`,
  'buckets (without event-submissions)': `SELECT concat_ws('|', id, public, coalesce(file_size_limit::text,'<null>'), coalesce(allowed_mime_types::text,'<null>')) x FROM storage.buckets WHERE id <> 'event-submissions'`,
  'cron jobs': `SELECT concat_ws('|', jobname, schedule, active, command) x FROM cron.job`,
  'data_jobs rows': `SELECT to_jsonb(j)::text x FROM public.data_jobs j`,
  'event_going + other row-level settings': `SELECT concat_ws('|', policyname, cmd, coalesce(with_check,'<null>')) x FROM pg_policies WHERE tablename = 'event_going'`,
}
const snapshot = async d => { const o = {}; for (const [k, sql] of Object.entries(SNAP)) o[k] = (await d.query(sql)).rows.map(r => r.x).sort(); return o }
const diff = (a, b, skip = []) => Object.keys(SNAP).filter(k => !skip.includes(k)).flatMap(k => {
  const A = new Set(a[k]), B = new Set(b[k])
  return [...a[k].filter(x => !B.has(x)).map(x => `${k}: ONLY BEFORE  ${x.slice(0, 220)}`), ...b[k].filter(x => !A.has(x)).map(x => `${k}: ONLY AFTER   ${x.slice(0, 220)}`)]
})
const compare = (name, before, after, { quiet = false, skip = [] } = {}) => {
  const dif = diff(before, after, skip)
  if (!quiet) console.log(`  rows per catalog (before / after): ${Object.keys(SNAP).filter(k => !skip.includes(k)).map(k => `${k} ${before[k].length}/${after[k].length}`).join('; ')}`)
  ok(`${name} (${dif.length} difference(s))`, dif.length === 0, dif.length ? `\n      ${dif.slice(0, 12).join('\n      ')}` : '')
  return dif
}
const DATA = [
  ['events', `SELECT md5(coalesce(string_agg(to_jsonb(e)::text, ',' ORDER BY id), '')) FROM public.events e`],
  ['places', `SELECT md5(coalesce(string_agg(to_jsonb(p)::text, ',' ORDER BY id), '')) FROM public.places p`],
  ['profiles', `SELECT md5(coalesce(string_agg(to_jsonb(p)::text, ',' ORDER BY id), '')) FROM public.profiles p`],
  ['content_reports', `SELECT md5(coalesce(string_agg(to_jsonb(c)::text, ',' ORDER BY id), '')) FROM public.content_reports c`],
  ['event_going', `SELECT md5(coalesce(string_agg(to_jsonb(g)::text, ',' ORDER BY user_id, event_id), '')) FROM public.event_going g`],
  ['notifications', `SELECT md5(coalesce(string_agg(to_jsonb(n)::text, ',' ORDER BY id), '')) FROM public.notifications n`],
]
const dataHash = async d => Object.fromEntries(await Promise.all(DATA.map(async ([k, sql]) => [k, (await d.query(sql)).rows[0].md5])))
const sqlText = s => String(s).replace(/'/g, "''")

// ── fixtures ───────────────────────────────────────────────────────────────────────────────────────────────
const fresh = async ({ mig = false, p2 = false } = {}) => {
  const d = await freshDb(FIXTURE)
  // pad storage.objects to the production count of 43 with policies whose names the 1042 token knows (the fixture has 7), BEFORE 20261264 adds 4
  await d.exec(`DROP POLICY "other bucket read" ON storage.objects;`)
  const have = new Set((await d.query(`SELECT policyname FROM pg_policies WHERE schemaname='storage' AND tablename='objects'`)).rows.map(r => r.policyname))
  const reserved = new Set(['event_images_admin_insert', 'event_images_admin_delete', 'place_submissions_insert', 'place_submissions_select', 'place_submissions_delete', 'place_submissions_admin_move', 'place_photos_admin_insert',
    'event_submissions_insert', 'event_submissions_select', 'event_submissions_delete', 'event_submissions_admin_move', 'event_images_admin_unpublish'])
  const spare = NAMES_1042.filter(n => !have.has(n) && !reserved.has(n))
  for (let i = 0; have.size + i < 43; i++) await d.exec(`CREATE POLICY "${spare[i]}" ON storage.objects FOR SELECT TO public USING (bucket_id = 'pad-${i}');`)
  const r = await apply(d, ...BASE, ...(p2 ? [P2] : []), ...(mig ? [MIG] : []))
  if (!r.ok) throw new Error(`fixture ${r.file}: ${r.msg}`)
  return d
}
// rows that must survive an apply + undo byte for byte
const seedData = async d => {
  await d.exec(`
    DELETE FROM public.events;
    INSERT INTO public.events (id, organizer_name, title, start_date, status, source, external_id, category, last_seen_at) VALUES
      ('11111111-1111-4111-8111-111111111111', 'Org A', 'seed one', now() + interval '3 days', 'approved', 'gisekibris', 'seed-1', 'music', now()),
      ('22222222-2222-4222-8222-222222222222', 'Org B', 'seed two', now() + interval '4 days', 'approved', 'gisekibris', 'seed-2', 'nightlife', now()),
      ('33333333-3333-4333-8333-333333333333', 'Org C', 'seed three', now() + interval '5 days', 'cancelled', 'manual', NULL, 'sports', NULL);
    INSERT INTO public.places (id, name, category, status, latitude, longitude) VALUES
      ('66666666-6666-4666-8666-666666666661', 'Seed venue', 'venue', 'active', 35.1, 33.4),
      ('66666666-6666-4666-8666-666666666662', 'Seed cafe', 'cafe', 'active', 35.2, 33.5);
    INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${U5}', 'place', '66666666-6666-4666-8666-666666666662', 'spam');
    INSERT INTO public.event_going (user_id, event_id) VALUES ('${U5}', '11111111-1111-4111-8111-111111111111'), ('${U6}', '22222222-2222-4222-8222-222222222222');
    INSERT INTO public.notifications (user_id, title, body, type) VALUES ('${U5}', 'seed', 'seed', 'message');`)
}
const keysOf = (r) => r.rows.map(x => Object.values(x)[0])

// ═════ 0. the md5 constants in the undo file are the ones 20261290 installs ═══════════════════════════════
console.log('0. the md5(prosrc) constants of the undo file against 20261290\'s own bodies')
{
  const d = await fresh({ mig: true })
  const live = Object.fromEntries((await Promise.all(SIGS.map(async s => [s, (await d.query(`SELECT md5(prosrc) m FROM pg_proc WHERE oid = to_regprocedure('${s}')`)).rows[0].m]))))
  if (process.argv.includes('--print-md5')) { for (const s of SIGS) console.log(`    ('${s}', '${live[s]}'),`); process.exit(0) }
  const text = readFileSync(UNDO_PATH, 'utf8')
  const pre = text.slice(text.indexOf('-- ─── 0. Pre-flight'), text.indexOf('-- ─── 1. Timers'))
  const pairs = [...pre.matchAll(/\('(public\.[^']+)', '([0-9a-f]{32})'\)/g)].map(m => [m[1], m[2]])
  eq('the pre-flight lists exactly the 9 signatures, in the order of the header', pairs.map(p => p[0]), SIGS)
  for (const [s, m] of pairs) eq(`  ${s}: the constant equals md5(prosrc) after 20261290`, m, live[s])
  const mut = mutantOf(pairs[1][1], pairs[1][1].replace(/.$/, c => (c === '0' ? '1' : '0')))
  const r = await applyFile(d, mut)
  ok('POSITIVE CONTROL: a constant that is off by one digit makes the undo refuse (the check bites)', !r.ok && r.msg.includes('is not the body 20261290 installed') && r.msg.includes('event_going_count'), r.msg)
}

// ═════ A. 20261290 applied, then undone ═══════════════════════════════════════════════════════════════════
console.log('\nA. BASE + 20261290 applied, then the undo (20261265 NOT recorded)')
const A = await fresh()
await seedData(A)
const preA = await snapshot(A), dataPre = await dataHash(A)
eq('fixture: storage.objects carries the production 47 policies (43 + the four of 20261264)', (await A.query(`SELECT count(*)::int n FROM pg_policies WHERE schemaname='storage' AND tablename='objects'`)).rows[0].n, 47)
ok('20261290 applies (its own assertions pass)', (await apply(A, MIG)).ok)
const midA = await snapshot(A)
ok('POSITIVE CONTROL: the snapshot sees 20261290 (every catalog family but the buckets and the ledger-less ones differs)',
  ['policies', 'table ACL + RLS + comment', 'column ACL', 'triggers', 'functions (def md5 + ACL + owner + path + comment)', 'tables in public + private', 'columns of public tables', 'constraints + indexes (public)', 'cron jobs', 'data_jobs rows', 'ledger rows (filename+checksum, without the undo files)']
    .every(k => JSON.stringify(preA[k]) !== JSON.stringify(midA[k])), 'a catalog family did not change')
eq('events: 46 columns, 33 readable by the app roles, 13 private after 20261290', (await A.query(`SELECT count(*) FILTER (WHERE NOT attisdropped)::int n FROM pg_attribute WHERE attrelid='public.events'::regclass AND attnum>0`)).rows[0].n, 46)

// the registered objects of 20261290 (verify_schema lists A-G) all exist now
const REG = (() => {
  const rows = []; let sec = null
  for (const line of VERIFY.split('\n')) {
    const h = /^\s*-- ── ([A-G])\./.exec(line); if (h) sec = h[1]
    if (/^-- ═══ QUERY 2/.test(line)) sec = null
    const m = /^\s*\('20261290_events_organiser','([^']+)'(?:,'([^']+)')?\),?\s*$/.exec(line)
    if (m && sec) rows.push({ sec, a: m[1], b: m[2] })
  }
  return rows
})()
const EXISTS_SQL = r => ({
  A: `SELECT (to_regclass('public.${r.a}') IS NOT NULL) AS present`,
  B: `SELECT (EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.${r.a}') AND attname = '${r.b}' AND NOT attisdropped)) AS present`,
  C: `SELECT (EXISTS (SELECT 1 FROM pg_proc WHERE proname = '${r.a}' AND pronamespace = 'public'::regnamespace)) AS present`,
  D: `SELECT (EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = '${r.a}' AND NOT tgisinternal)) AS present`,
  E: `SELECT (EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${r.a}')) AS present`,
  F: `SELECT (to_regclass('public.${r.a}') IS NOT NULL) AS present`,
  G: `SELECT (EXISTS (SELECT 1 FROM pg_proc WHERE proname = '${r.a}' AND pronamespace = 'public'::regnamespace AND has_function_privilege('authenticated', oid, 'EXECUTE'))) AS present`,
}[r.sec])
const regState = async d => { const o = []; for (const r of REG) o.push((await d.query(EXISTS_SQL(r))).rows[0].present); return o }
console.log(`  registered rows of 20261290 in verify_schema.sql lists A-G: ${REG.length} (${['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(s => `${s} ${REG.filter(r => r.sec === s).length}`).join(', ')})`)
ok('the file registers rows in every one of the seven lists', ['A', 'B', 'C', 'D', 'E', 'F', 'G'].every(s => REG.some(r => r.sec === s)))
{
  const st = await regState(A)
  const missing = REG.filter((_, i) => !st[i]).map(r => `${r.sec}:${r.a}${r.b ? '.' + r.b : ''}`)
  ok('every registered object of 20261290 exists after it applies (derived from the file, not remembered)', missing.length === 0, `missing: ${missing.join(', ')}`)
  for (const [n, want] of [['events_music_genre_idx', 'F'], ['event_music_genres', 'A'], ['admin_save_music_genre', 'C'], ['admin_set_event_genre', 'G'], ['events_performers_check', 'E']])
    ok(`  the genre round registers ${n} in list ${want}`, REG.some(r => r.sec === want && r.a === n))
  ok('  ...and the new events columns', ['performers', 'music_genre', 'first_approved_at', 'notify_followers'].every(c => REG.some(r => r.sec === 'B' && r.a === 'events' && r.b === c)))
}
// the 1290 H tokens in state 1290-applied
{
  const rows = await tokenRows(A, TOK_1290)
  console.log(`  20261290 H token rows: ${rows.length}, true: ${rows.filter(x => x === true).length}`)
  ok('every 20261290 H token is green after it applies', rows.length > 0 && rows.every(x => x === true), JSON.stringify(rows))
}
// every token that switches on the ledger row of 20261290, in the state "20261290 applied"
async function tokensNow(d, label, want) {
  eq(`${label}: 1042 storage policy count token`, await tokenRows(d, TOK1042), [want.t1042])
  eq(`${label}: content_reports list token`, await tokenRows(d, TOK_LIST), [true])
  eq(`${label}: 20261261 event_going insert-policy token`, await tokenRows(d, TOK_GOING), [true])
  eq(`${label}: undone-state token`, await tokenRows(d, TOK_UNDO), [true])
  eq(`${label}: 20261268 undone-state token`, await tokenRows(d, TOK_268), [true])
  if (want.t64) {
    eq(`${label}: 20261264 (a) events token (columns ${want.cols} / readable ${want.readable})`, await tokenRows(d, TOK_64A), [true])
    eq(`${label}: 20261264 (b) organizer_id function list token`, await tokenRows(d, TOK_64B), [true])
  }
  const cnt = (await q(d, 'pg', `SELECT count(*)::int n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosrc ~* 'insert\\s+into\\s+(public\\.)?notifications\\M'`)).rows[0].n
  const caseOf = (await q(d, 'pg', `SELECT (${CASE_1066}) n`)).rows[0].n
  eq(`${label}: 1066 notification writers: the token's CASE (${want.writers}) and the real count differ by the same constant as in the base state`, [caseOf, cnt - want.writersBase], [want.writers, want.writers])
}
const baseWriters = (await q(await fresh(), 'pg', `SELECT count(*)::int n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosrc ~* 'insert\\s+into\\s+(public\\.)?notifications\\M'`)).rows[0].n
console.log(`  (the fixture has ${baseWriters} public notification writers before 20261290; production has 11)`)
const W = { writersBase: baseWriters - 11 }
{
  const S0 = await fresh()
  await tokensNow(S0, 'state neither', { t1042: true, t64: true, cols: 25, readable: 24, writers: 11, ...W })
  eq('state neither: report filter keeps every row (nothing is recorded: all red-until-it-runs rows count)', await keptByFilter(S0), ['1042_cap', '20261264', '20261266', '20261290', '20261291'])
  const rows = await tokenRows(S0, TOK_1290)
  ok('state neither: every 20261290 H token reads RED, none raises an error (red until it runs, never an error)', rows.length > 0 && rows.every(x => x === false), JSON.stringify(rows))
}
await tokensNow(A, 'state 20261290', { t1042: true, t64: true, cols: 46, readable: 33, writers: 12, ...W })
eq('state 20261290: report filter keeps the 20261264 / 20261266 / 20261290 rows (the undo is not recorded)', await keptByFilter(A), ['1042_cap', '20261264', '20261266', '20261290', '20261291'])
{
  // red first: the 20261264 (a) token with the OLD column count (42 / 31) would fail on the applied state: show a stray column turns it red
  await A.exec(`ALTER TABLE public.events ADD COLUMN zz_stray int`)
  eq('state 20261290 + a stray events column: the (a) token goes red (the count is real)', await tokenRows(A, TOK_64A), [false])
  await A.exec(`ALTER TABLE public.events DROP COLUMN zz_stray`)
  eq('  ...dropped again: green', await tokenRows(A, TOK_64A), [true])
}

const rU = await apply(A, UNDO_PATH)
ok('the undo applies, its own assertions pass', rU.ok, rU.msg)
if (!rU.ok) { console.log(`\nthe undo did not apply: ${bad} FAILED`); process.exit(1) }
const postA = await snapshot(A)
compare('undo vs the state before 20261290: every catalog identical', preA, postA)
eq('row data unchanged by apply + undo', await dataHash(A), dataPre)
{
  const h = await dataHash(A)
  ok('POSITIVE CONTROL: the row-data hash sees a change', (await (async () => { await A.exec(`UPDATE public.events SET title = 'seed one!' WHERE external_id = 'seed-1'`); const x = (await dataHash(A)).events; await A.exec(`UPDATE public.events SET title = 'seed one' WHERE external_id = 'seed-1'`); return x })()) !== h.events)
  eq('  ...and the data is back to the same hash after the control', await dataHash(A), dataPre)
}
eq('the ledger after the undo: 1290 gone, the undo recorded', (await A.query(`SELECT filename FROM public.schema_migrations_applied ORDER BY 1`)).rows.map(r => r.filename.slice(0, 8)), ['20261260', '20261261', '20261264', '20261266', '20261291'])
eq('event-submissions bucket STAYS, private (a migration cannot delete Storage objects)', (await A.query(`SELECT id, public FROM storage.buckets WHERE id = 'event-submissions'`)).rows, [{ id: 'event-submissions', public: false }])
eq('...with no policy left that names it', (await A.query(`SELECT count(*)::int n FROM pg_policies WHERE schemaname='storage' AND (coalesce(qual,'')||coalesce(with_check,'')) LIKE '%event-submissions%'`)).rows[0].n, 0)
{
  const st = await regState(A)
  const present = REG.filter((_, i) => st[i]).map(r => `${r.sec}:${r.a}${r.b ? '.' + r.b : ''}`)
  ok('NOTHING 20261290 registered is left (every row of lists A-G reads absent): derived from verify_schema.sql', present.length === 0, `still there: ${present.join(', ')}`)
}
await tokensNow(A, 'state undone', { t1042: true, t64: true, cols: 25, readable: 24, writers: 11, ...W })
eq('state undone: report filter drops every 20261290 row, keeps the 20261264 / 20261266 and the undo row', await keptByFilter(A), ['1042_cap', '20261264', '20261266', '20261291'])
{
  const rows = await tokenRows(A, TOK_1290)
  ok('POSITIVE CONTROL: the 20261290 tokens ARE red once it is undone (that is why the filter hides them)', rows.some(x => x === false), JSON.stringify(rows))
}
// the cron rows of verify_schema QUERY 2
{
  const q2 = cut("SELECT '20261290_events_organiser', 'event-review-alerts: exactly one job", 'UNION ALL\n-- ─── 20261321')
  const run = async d => { const r = await q(d, 'pg', `SELECT migration, status FROM (${q2}\n) z(migration, object, status)`); if (!r.ok) throw new Error(`QUERY 2 piece: ${r.msg}`); return r.rows }
  const afterUndo = await run(A)
  eq('QUERY 2: the two timer rows vanish while the undo is recorded and 20261290 is not', afterUndo, [])
  const D2 = await fresh({ mig: true })
  const applied = await run(D2)
  eq('QUERY 2: ...and both read OK while 20261290 is applied (positive control)', applied.map(r => r.status), ['OK', 'OK'])
  const e = cut('SELECT e.m migration, e.o job,', 'UNION ALL\n-- ─── 1052')
  ok('QUERY 2: the registered-jobs list carries the filter for the two 20261290 jobs', e.includes("WHERE NOT (e.m = '20261290_events_organiser' AND") && e.includes("'event-review-alerts'"))
  const evalE = async d => (await q(d, 'pg', `SELECT m, o, status FROM (${e.replace('SELECT e.m migration, e.o job,', 'SELECT e.m m, e.o o,').replace(/FROM \(VALUES[\s\S]*\) e\(m,o\)/, `FROM (VALUES ('20261290_events_organiser','event-review-alerts'),('20261290_events_organiser','event-draft-heads-up'),('x','x')) e(m,o)`)}) z ORDER BY o`)).rows
  const afterE = await evalE(A)
  eq('QUERY 2 list rows after the undo: only the unrelated control row is left (it reads MISSING, by design of that control)', afterE.map(r => r.o), ['x'])
  eq('QUERY 2 list rows while applied: both timers OK', (await evalE(D2)).filter(r => r.o !== 'x').map(r => r.status), ['OK', 'OK'])
}

// ── behaviour after the undo: the 20261264 state is back ─────────────────────────────────────────────────
console.log(' behaviour after the undo (the 20261264 state is back)')
{
  const pol = async who => keysOf(await q(A, who, `SELECT count(*)::int FROM public.events`))[0]
  ok('anon reads events again through the 24 granted columns; organizer_id stays unreadable (the 20261264 rule)', (await q(A, 'anon', `SELECT id, title FROM public.events`)).ok && !(await q(A, 'anon', `SELECT organizer_id FROM public.events`)).ok)
  ok('a customer cannot INSERT an event (20261264 events_insert_admin_only is back)', !(await q(A, 'cust', `INSERT INTO public.events (organizer_id, organizer_name, title, start_date, status) VALUES ('${CUST}','o','t',now(),'draft')`)).ok)
  ok('POSITIVE CONTROL: an admin can', (await q(A, 'admin', `INSERT INTO public.events (organizer_name, title, start_date, status) VALUES ('o','t',now(),'approved')`)).ok)
  eq('the organiser RPCs and the genre table are gone', (await Promise.all(['public.save_event_draft(uuid,jsonb)', 'public.admin_save_music_genre(text,integer,boolean,jsonb)', 'public.event_music_genres'].map(async s => (await A.query(`SELECT to_regclass('${s}') IS NULL AND to_regprocedure('${s}') IS NULL AS gone`)).rows[0].gone))), [true, true, true])
  eq('a minor-style nightlife filter is gone: places readable as before (no places_hide_nightlife)', (await A.query(`SELECT count(*)::int n FROM pg_policies WHERE tablename='places' AND policyname='places_hide_nightlife'`)).rows[0].n, 0)
  void pol
}

// ── 20261268 and 20261290 afterwards ─────────────────────────────────────────────────────────────────────
console.log(' after the undo: 20261268 applies; 20261290 applies again and can be undone again')
{
  const S3 = await fresh()
  await seedData(S3)
  await apply(S3, MIG); await apply(S3, UNDO_PATH)
  const r268 = await applyFile(S3, dir(UNDO_PHOTOS))
  ok('20261268 (undo of 20261264 + 20261266) passes its preflight and applies on the undone state', r268.ok, r268.msg)
  await tokensNow(S3, 'state undone then 20261268', { t1042: true, t64: false, cols: 25, readable: 25, writers: 11, ...W })
  eq('state undone then 20261268: the filter drops the 20261264 / 20261266 / 20261290 rows (and keeps the two undo rows)', await keptByFilter(S3), ['1042_cap', '20261291'])
  const T = await fresh(); await seedData(T)
  await apply(T, UNDO_PHOTOS)
  compare('undo of 20261290 followed by 20261268 = 20261268 alone on the same base (ledger rows of the undo files left out)', await snapshot(T), await snapshot(S3), { quiet: true })
  void 0
}
{
  const S4 = await fresh(); await seedData(S4)
  await apply(S4, MIG); await apply(S4, UNDO_PATH)
  const r1 = await applyFile(S4, dir(MIG))
  ok('20261290 applies AGAIN after its undo (its pre-checks accept the restored state)', r1.ok, r1.msg)
  compare('re-applied 20261290 vs the first time: every catalog identical', midA, await snapshot(S4), { quiet: true })
  await tokensNow(S4, 'state re-applied', { t1042: true, t64: true, cols: 46, readable: 33, writers: 12, ...W })
  eq('state re-applied: the filter keeps every row again', await keptByFilter(S4), ['1042_cap', '20261264', '20261266', '20261290', '20261291'])
  const rows = await tokenRows(S4, TOK_1290)
  ok('state re-applied: every 20261290 H token is green again', rows.every(x => x === true), JSON.stringify(rows))
  const r2 = await applyFile(S4, UNDO_PATH)
  ok('...and the undo applies a SECOND time (the harness ignores the ledger; the production workflow records one undo run per row, as for 20261268)', r2.ok, r2.msg)
  compare('second undo vs the state before 20261290', preA, await snapshot(S4), { quiet: true })
}

// ═════ B. with 20261265 recorded ═══════════════════════════════════════════════════════════════════════
console.log('\nB. BASE + 20261265 + 20261290, then the undo (20261265 recorded)')
{
  const B = await fresh({ p2: true })
  await seedData(B)
  const preB = await snapshot(B), dataB = await dataHash(B)
  ok('20261290 applies on top of 20261265', (await apply(B, MIG)).ok)
  const rUB = await applyFile(B, UNDO_PATH)
  ok('the undo applies (nothing here touches the place-photo policies)', rUB.ok, rUB.msg)
  compare('undo vs the state before 20261290 (20261265 recorded)', preB, await snapshot(B))
  eq('row data unchanged', await dataHash(B), dataB)
  const sB = await snapshot(B)
  const r268 = await applyFile(B, dir(UNDO_PHOTOS))
  ok('20261268 REFUSES by its OWN rule while 20261265 is recorded (positive: that state really has 20261265)', !r268.ok && r268.msg.includes('20261265'), r268.msg)
  compare('  and the refused 20261268 changes nothing', sB, await snapshot(B), { quiet: true })
  eq('undone-state token green (20261265 state)', await tokenRows(B, TOK_UNDO), [true])
  eq('1042 token (47 storage policies) green', await tokenRows(B, TOK1042), [true])
  const re = await applyFile(B, dir(MIG))
  ok('20261290 applies again here too', re.ok, re.msg)
}

// ═════ C. refusals: each red first, nothing changed, and the control without the bad row ═══════════════
console.log('\nC. the undo refuses (each: refuses with its own message, leaves nothing behind, and the same DB without the bad row undoes fine)')
const REFUSALS = {}
const refusal = async (key, name, setup, expect, fixup, { fixture = {} } = {}) => {
  const d = await fresh({ mig: true, ...fixture })
  await seedData(d)
  await setup(d)
  const s0 = await snapshot(d), h0 = await dataHash(d)
  const r = await applyFile(d, UNDO_PATH)
  ok(`${name}: REFUSES`, !r.ok && r.msg.includes('REFUSING') && r.msg.includes(expect), r.ok ? 'the undo APPLIED' : r.msg)
  ok(`${name}: the message names no total (no digits)`, r.ok || !/\d/.test(r.msg.replace(/20261\d{3}/g, '').replace(/\bv3\b|\bv2\b/g, '')), r.msg)
  compare(`${name}: nothing changed after the refusal`, s0, await snapshot(d), { quiet: true })
  eq(`${name}: row data unchanged by the refusal`, await dataHash(d), h0)
  REFUSALS[key] = name
  await fixup(d)
  const r2 = await applyFile(d, UNDO_PATH)
  ok(`${name}: the same DB WITHOUT the bad row undoes fine`, r2.ok, r2.msg)
  return d
}
{
  const d = await fresh(); await seedData(d)
  const s0 = await snapshot(d)
  const r = await applyFile(d, UNDO_PATH)
  ok('20261290 not recorded: REFUSES (nothing to undo)', !r.ok && r.msg.includes('is not recorded in the ledger'), r.msg)
  compare('  and leaves nothing behind', s0, await snapshot(d), { quiet: true })
  REFUSALS.ledger = '20261290 not recorded'
  await apply(d, MIG)
  const r2 = await applyFile(d, UNDO_PATH)
  ok('  control: the same DB with 20261290 recorded undoes fine', r2.ok, r2.msg)
}
{
  const d = await fresh({ mig: true }); await seedData(d)
  await d.exec(`DROP TABLE public.event_cancel_notices; DROP TABLE public.event_music_genres CASCADE`)
  const r = await applyFile(d, UNDO_PATH)
  ok('objects missing (partly undone): REFUSES', !r.ok && r.msg.includes('objects are missing'), r.msg)
  REFUSALS.missing = 'objects missing (partly undone)'
}
// each table the undo locks and checks: dropping it leaves the undo with ITS OWN message (the existence check runs before the LOCK), never a raw "relation does not exist"
for (const tbl of ['event_submissions', 'place_members', 'place_link_requests', 'event_cancel_notices']) {
  const d = await fresh({ mig: true }); await seedData(d)
  await d.exec(`DROP TABLE public.${tbl} CASCADE`)
  const r = await applyFile(d, UNDO_PATH)
  ok(`${tbl} missing (partly undone): REFUSES with the file's own message, not a raw SQL error`, !r.ok && r.msg.includes('REFUSING') && r.msg.includes('objects are missing') && !/does not exist/i.test(r.msg), r.msg)
}
// the LOCK: every table the checks read is locked ACCESS EXCLUSIVE before the first check; the in-file lock check names the one that is not
{
  const LOCKED = ['event_submissions', 'events', 'place_members', 'place_link_requests', 'content_reports', 'notifications', 'event_cancel_notices', 'profiles']
  const text = readFileSync(UNDO_PATH, 'utf8')
  const m = /LOCK TABLE ([^;]+) IN ACCESS EXCLUSIVE MODE;/.exec(text)
  ok('the LOCK statement names exactly the 8 tables the checks read, in ACCESS EXCLUSIVE mode', !!m && JSON.stringify(m[1].split(',').map(x => x.trim().replace('public.', '')).sort()) === JSON.stringify([...LOCKED].sort()), m ? m[1] : 'no LOCK TABLE')
  const iLock = text.indexOf('LOCK TABLE'), iCheck = text.indexOf("IF EXISTS (SELECT 1 FROM public.event_submissions)"), iTimeout = text.indexOf("SET LOCAL lock_timeout"), iExists = text.indexOf("objects are missing")
  ok('order: lock_timeout, then the existence check, then the LOCK, then the first emptiness check (storage.objects is not locked)', iTimeout > 0 && iTimeout < iExists && iExists < iLock && iLock < iCheck && !/LOCK TABLE[^;]*storage\./.test(text), `${iTimeout} ${iExists} ${iLock} ${iCheck}`)
  const moved = text.replace(m[0], '').replace("IF EXISTS (SELECT 1 FROM public.events WHERE source = 'organizer')", m[0] + "\n  IF EXISTS (SELECT 1 FROM public.events WHERE source = 'organizer')")
  ok('  red once: the same order check on a copy with the LOCK moved behind the first check', !(moved.indexOf('LOCK TABLE') < moved.indexOf("IF EXISTS (SELECT 1 FROM public.event_submissions)")), 'the order check cannot tell')
  for (const tbl of LOCKED) {
    const list = m[1].split(',').map(x => x.trim()).filter(x => x !== `public.${tbl}`).join(', ')
    const d = await fresh({ mig: true }); await seedData(d)
    const s0 = await snapshot(d)
    const r = await applyFile(d, mutantOf(m[0], `LOCK TABLE ${list} IN ACCESS EXCLUSIVE MODE;`))
    ok(`  red once: a LOCK without ${tbl} is REFUSED by the file's own lock check, naming it, nothing applied`, !r.ok && r.msg.includes('REFUSING') && r.msg.includes(`${tbl} is not locked by this transaction`), r.ok ? 'the undo APPLIED' : r.msg)
    compare(`    ${tbl}: nothing changed after the refusal`, s0, await snapshot(d), { quiet: true })
  }
  const d = await fresh({ mig: true }); await seedData(d)
  const r = await applyFile(d, UNDO_PATH)
  ok('  POSITIVE CONTROL: the real file (all 8 locked) undoes fine on the same kind of database', r.ok, r.msg)
}
const U = (sql) => d => d.exec(sql)
await refusal('submission', 'an event_submissions row', U(`INSERT INTO public.event_submissions (author_id, kind, state, title) VALUES ('${U5}', 'new', 'draft', 'zz')`), 'event submissions exist', U(`DELETE FROM public.event_submissions`))
await refusal('organizer', 'an events row with source organizer', U(`INSERT INTO public.events (organizer_name, title, start_date, status, source) VALUES ('o', 'zz', now() + interval '2 days', 'approved', 'organizer')`), 'source organizer', U(`DELETE FROM public.events WHERE source = 'organizer'`))
await refusal('members', 'a place_members row', U(`INSERT INTO public.place_members (place_id, user_id, linked_via) VALUES ('66666666-6666-4666-8666-666666666661', '${U5}', 'admin')`), 'place links', U(`DELETE FROM public.place_members`))
await refusal('requests', 'a place_link_requests row', U(`INSERT INTO public.place_link_requests (user_id, place_id, short_code) VALUES ('${U5}', '66666666-6666-4666-8666-666666666661', 'ABCDEFGH')`), 'place link requests', U(`DELETE FROM public.place_link_requests`))
await refusal('report', 'a content_reports row of type event', async d => {
  await d.exec(`INSERT INTO public.events (id, organizer_name, title, start_date, status, source) VALUES ('77777777-7777-4777-8777-777777777777', 'o', 'rep', now() + interval '2 days', 'approved', 'organizer')`)
  await d.exec(`INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${U6}', 'event', '77777777-7777-4777-8777-777777777777', 'spam')`)
  await d.exec(`UPDATE public.events SET source = 'manual' WHERE id = '77777777-7777-4777-8777-777777777777'`)
}, 'reports on events', U(`DELETE FROM public.content_reports WHERE content_type = 'event'`))
await refusal('notice', 'a notifications row of type event_draft', U(`INSERT INTO public.notifications (user_id, title, body, type) VALUES ('${U5}', 't', 'b', 'event_draft')`), 'draft-reminder notices', U(`DELETE FROM public.notifications WHERE type = 'event_draft'`))
await refusal('cancel', 'an unsent event_cancel_notices row', U(`INSERT INTO public.event_cancel_notices (recipient, title, start_date) VALUES ('${U5}', 't', now())`), 'cancel notices that were not sent', U(`DELETE FROM public.event_cancel_notices`))
{
  const d = await fresh({ mig: true }); await seedData(d)
  await d.exec(`INSERT INTO public.event_cancel_notices (recipient, title, start_date, sent_at) VALUES ('${U5}', 't', now(), now())`)
  const r = await applyFile(d, UNDO_PATH)
  ok('  control: a SENT cancel notice does not block the undo', r.ok, r.msg)
}
for (const [key, label, set, clear] of [
  ['stamp_name', 'organizer_display_name', `organizer_display_name = 'Org Name'`, `organizer_display_name = NULL`],
  ['stamp_nightlife', 'nightlife_confirmed_at', `nightlife_confirmed_at = now()`, `nightlife_confirmed_at = NULL`],
  ['stamp_terms_at', 'organiser_terms_at', `organiser_terms_at = now()`, `organiser_terms_at = NULL`],
  ['stamp_terms_version', 'organiser_terms_version', `organiser_terms_version = '2026-12-01'`, `organiser_terms_version = NULL`]])
  await refusal(key, `a profile with ${label}`, U(`UPDATE public.profiles SET ${set} WHERE id = '${U5}'`), 'organiser or nightlife stamps', U(`UPDATE public.profiles SET ${clear} WHERE id = '${U5}'`))
await refusal('bucket', 'an object in the event-submissions bucket', U(`INSERT INTO storage.objects (bucket_id, name) VALUES ('event-submissions', '${U5}/x/0.jpg')`), 'event-submissions bucket', U(`DELETE FROM storage.objects WHERE bucket_id = 'event-submissions'`))
await refusal('images', 'an object in event-images under organiser/', U(`INSERT INTO storage.objects (bucket_id, name) VALUES ('event-images', 'organiser/${U5}/0.jpg')`), 'under organiser/', U(`DELETE FROM storage.objects WHERE bucket_id = 'event-images'`))
{
  const d = await fresh({ mig: true }); await seedData(d)
  await d.exec(`INSERT INTO storage.objects (bucket_id, name) VALUES ('event-images', 'events/${U5}/old.jpg')`)
  const r = await applyFile(d, UNDO_PATH)
  ok('  control: an old event-images object NOT under organiser/ does not block the undo (and is left alone)', r.ok && (await d.query(`SELECT count(*)::int n FROM storage.objects WHERE bucket_id='event-images'`)).rows[0].n === 1, r.msg)
}
await refusal('write_all', "write_mode 'all'", U(`UPDATE public.event_admin_settings SET write_mode = 'all'`), 'write_mode is all', U(`UPDATE public.event_admin_settings SET write_mode = 'testers'`))
await refusal('gate_on', "nightlife_gate 'on'", U(`UPDATE public.event_admin_settings SET nightlife_gate = 'on'`), 'nightlife_gate is on', U(`UPDATE public.event_admin_settings SET nightlife_gate = 'off'`))
{
  for (const m of ['off', 'testers']) {
    const d = await fresh({ mig: true }); await seedData(d)
    await d.exec(`UPDATE public.event_admin_settings SET write_mode = '${m}', nightlife_gate = 'testers'`)
    const r = await applyFile(d, UNDO_PATH)
    ok(`  control: write_mode '${m}' with nightlife_gate 'testers' does not block the undo`, r.ok, r.msg)
  }
}
for (const sig of SIGS) {
  const d = await fresh({ mig: true }); await seedData(d)
  const orig = (await d.query(`SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('${sig}')`)).rows[0].prosrc
  await d.query(`UPDATE pg_proc SET prosrc = prosrc || E'\\n-- changed after 20261290' WHERE oid = to_regprocedure('${sig}')`)
  const s0 = await snapshot(d)
  const r = await applyFile(d, UNDO_PATH)
  const short = sig.slice(0, sig.indexOf('('))
  ok(`a changed body of ${short}: REFUSES, naming it`, !r.ok && r.msg.includes('is not the body 20261290 installed') && r.msg.includes(short), r.ok ? 'the undo APPLIED' : r.msg)
  compare(`  ${short}: nothing changed after the refusal`, s0, await snapshot(d), { quiet: true })
  REFUSALS[`body ${short}`] = `a changed body of ${short}`
  await d.query(`UPDATE pg_proc SET prosrc = $1 WHERE oid = to_regprocedure('${sig}')`, [orig])
  const r2 = await applyFile(d, UNDO_PATH)
  ok(`  ${short}: restored to 20261290's text, the same DB undoes fine`, r2.ok, r2.msg)
}
{
  const d = await fresh({ mig: true }); await seedData(d)
  await d.exec(`CREATE OR REPLACE FUNCTION public.event_going_count(p_event uuid) RETURNS integer LANGUAGE sql AS $f$ SELECT 1 $f$`)
  const r = await applyFile(d, UNDO_PATH)
  ok('a replaced body written by hand (not 20261290\'s): refuses', !r.ok && r.msg.includes('event_going_count'), r.msg)
  const d2 = await fresh({ mig: true }); await seedData(d2)
  await d2.exec(`CREATE OR REPLACE FUNCTION public.ev_guard_write() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN /* ev_guard_write v3 (20261290) */ RETURN NEW; END $f$;`)
  const r2 = await applyFile(d2, UNDO_PATH)
  ok('a body that only carries the 20261290 marker text: refuses (md5, not a marker)', !r2.ok && r2.msg.includes('ev_guard_write'), r2.msg)
}

// ═════ D. the undo file's own assertions bite (mutants) ═════════════════════════════════════════════════
console.log('\nD. mutant runs of the undo file: each break is caught by the file\'s OWN assertions (nothing changed), and the compare catches it when they are stripped')
{
  const base = await fresh({ mig: true }); await seedData(base)
  const sBase = await snapshot(base)
  const cases = [
    ['a policy not restored ("read approved events" left out)', `CREATE POLICY "read approved events" ON public.events AS PERMISSIVE FOR SELECT TO authenticated USING ((status = 'approved'::text));`, `SELECT 1;`, 'events policies are not the 7'],
    ['a grant left behind (anon keeps SELECT on all events columns)', `-- ─── 6. Verification`, `GRANT SELECT ON public.events TO anon;\n-- ─── 6. Verification`, 'anon reads'],
    ['ev_guard_write v3 left in place (the restore writes a differently named function)', `CREATE OR REPLACE FUNCTION public.ev_guard_write()\n RETURNS trigger`, `CREATE OR REPLACE FUNCTION public.ev_guard_write_zz()\n RETURNS trigger`, 'ev_guard_write'],
    ['a table left behind (the genre table is not dropped)', `DROP TABLE IF EXISTS public.event_music_genres;`, `SELECT 1;`, 'table is still there'],
    ['a new events column left behind (performers)', `  DROP COLUMN IF EXISTS performers,\n`, ``, 'events has'],
    ['the event_going insert policy not restored', `DROP POLICY IF EXISTS "event_going_insert_own" ON public.event_going;`, `SELECT 1;`, 'event_going'],
    ['a cron job left behind', `SELECT cron.unschedule('event-review-alerts')  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'event-review-alerts');`, `SELECT 1;`, 'cron job'],
    ['the events trigger not recreated as BEFORE INSERT OR UPDATE', `CREATE TRIGGER ev_guard_write BEFORE INSERT OR UPDATE ON public.events`, `CREATE TRIGGER ev_guard_write BEFORE UPDATE ON public.events`, 'ev_guard_write'],
  ]
  for (const [name, from, to, want] of cases) {
    const mut = mutantOf(from, to)
    const r = await applyFile(base, mut)
    ok(`mutant "${name}": REFUSED at apply by the file's own verification`, !r.ok, 'it applied: the file did not notice')
    ok(`  ...with a message that names the break (${want})`, !r.ok && r.msg.toLowerCase().includes(want.toLowerCase()), r.msg)
    compare(`  ...and the refused mutant left the database exactly as it was`, sBase, await snapshot(base), { quiet: true })
    // verification stripped: it applies, and the compare (the red-first instrument) finds the difference
    const fresh2 = await fresh({ mig: true }); await seedData(fresh2)
    const pre = await snapshot(fresh2)
    const stripped = stripVerify(mut)
    const rs = await applyFile(fresh2, stripped)
    if (rs.ok) { const dif = diff(pre, await snapshot(fresh2), ['ledger rows (filename+checksum, without the undo files)']); ok(`  ...and with the verification section stripped the compare against the pre-20261290 catalog still names a difference`, dif.length > 0, 'the compare saw nothing') }
    else ok(`  ...stripped, it still fails at apply (a statement of its own broke)`, true)
  }
  // the unmutated file is fine on the same database (positive control for every mutant above)
  const rOk = await applyFile(base, UNDO_PATH)
  ok('POSITIVE CONTROL: the unmutated undo applies on the very database the mutants were refused on', rOk.ok, rOk.msg)
}

// ═════ E. the undone-state token bites ══════════════════════════════════════════════════════════════════
console.log('\nE. the undone-state token goes red on each leftover, green again when it is put right')
{
  const d = await fresh({ mig: true }); await seedData(d)
  ok('undo applies', (await apply(d, UNDO_PATH)).ok)
  eq('green on the undone state', await tokenRows(d, TOK_UNDO), [true])
  const tamper = async (name, bad, good) => {
    await d.exec(bad)
    eq(`${name}: red`, await tokenRows(d, TOK_UNDO), [false])
    await d.exec(good)
    eq(`  ...put right: green`, await tokenRows(d, TOK_UNDO), [true])
  }
  await tamper('a leftover organiser function', `CREATE FUNCTION public.admin_set_event_genre(a uuid, b text) RETURNS int LANGUAGE sql AS $f$ SELECT 1 $f$`, `DROP FUNCTION public.admin_set_event_genre(uuid, text)`)
  await tamper('a leftover private function', `CREATE FUNCTION private.submission_problems() RETURNS int LANGUAGE sql AS $f$ SELECT 1 $f$`, `DROP FUNCTION private.submission_problems()`)
  await tamper('the genre table back', `CREATE TABLE public.event_music_genres (key text)`, `DROP TABLE public.event_music_genres`)
  await tamper('a leftover events column', `ALTER TABLE public.events ADD COLUMN performers text[]`, `ALTER TABLE public.events DROP COLUMN performers`)
  await tamper('a leftover profiles column', `ALTER TABLE public.profiles ADD COLUMN organiser_terms_at timestamptz`, `ALTER TABLE public.profiles DROP COLUMN organiser_terms_at`)
  await tamper('the nightlife policy on places', `CREATE POLICY places_hide_nightlife ON public.places AS RESTRICTIVE FOR SELECT TO authenticated USING (true)`, `DROP POLICY places_hide_nightlife ON public.places`)
  await tamper('the nightlife policy on events', `CREATE POLICY events_hide_nightlife ON public.events AS RESTRICTIVE FOR SELECT TO authenticated USING (true)`, `DROP POLICY events_hide_nightlife ON public.events`)
  await tamper('a storage policy of 20261290', `CREATE POLICY event_submissions_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK (false)`, `DROP POLICY event_submissions_insert ON storage.objects`)
  await tamper('a cron job', `INSERT INTO cron.job (jobname, schedule, command) VALUES ('event-review-alerts', '*/5 * * * *', 'x')`, `DELETE FROM cron.job WHERE jobname = 'event-review-alerts'`)
  await tamper('a data_jobs row', `INSERT INTO public.data_jobs (key, runner, kind) VALUES ('event-draft-heads-up', 'cron_sql', 'reminder')`, `DELETE FROM public.data_jobs WHERE key = 'event-draft-heads-up'`)
  await tamper('a trigger of 20261290', `CREATE FUNCTION public.zz_t() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$; CREATE TRIGGER places_after_category AFTER UPDATE ON public.places FOR EACH ROW EXECUTE FUNCTION public.zz_t()`, `DROP TRIGGER places_after_category ON public.places; DROP FUNCTION public.zz_t()`)
  const guardDef = (await d.query(`SELECT pg_get_functiondef('public.ev_guard_write()'::regprocedure) d`)).rows[0].d
  await tamper('the guard body not 20261264\'s', `CREATE OR REPLACE FUNCTION public.ev_guard_write() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$`, guardDef)
  await tamper('the event_going insert policy of 20261290 back', `CREATE FUNCTION public.event_joinable(u uuid) RETURNS boolean LANGUAGE sql AS $f$ SELECT true $f$; DROP POLICY event_going_insert_own ON public.event_going; CREATE POLICY event_going_insert_own ON public.event_going FOR INSERT TO authenticated WITH CHECK (public.event_joinable(event_id))`,
    `DROP POLICY event_going_insert_own ON public.event_going; CREATE POLICY event_going_insert_own ON public.event_going FOR INSERT TO authenticated WITH CHECK (user_id = (select auth.uid()) AND NOT (select public.is_anonymous_session()) AND EXISTS (SELECT 1 FROM public.events e WHERE e.id = event_going.event_id AND e.status = 'approved' AND e.start_date > now())); DROP FUNCTION public.event_joinable(uuid)`)
  await tamper('the event-submissions bucket made public', `UPDATE storage.buckets SET public = true WHERE id = 'event-submissions'`, `UPDATE storage.buckets SET public = false WHERE id = 'event-submissions'`)
}

console.log('\nthe approval lock goes with the undo, in both states (locked as 20261290 leaves it, and opened the way the slice-4 migration will)')
{
  const OPEN_SQL = `ALTER TABLE public.event_admin_settings DROP CONSTRAINT event_admin_settings_approvals_locked; UPDATE public.event_admin_settings SET approvals_open = true WHERE id;`
  const trace = async d => (await q(d, 'pg', `SELECT (SELECT count(*) FROM pg_constraint WHERE conname = 'event_admin_settings_approvals_locked')::int AS c,
      (SELECT count(*) FROM pg_attribute WHERE attname = 'approvals_open' AND NOT attisdropped AND attrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace))::int AS a,
      (CASE WHEN to_regclass('public.event_admin_settings') IS NULL THEN 0 ELSE 1 END) AS t`)).rows[0]
  for (const [state, pre] of [['locked', ''], ['opened', OPEN_SQL]]) {
    const d = await fresh({ mig: true }); await seedData(d)
    if (pre) await d.exec(pre)
    const before = await trace(d)
    eq(`${state}: before the undo the lock is there as expected (constraint, column, table)`, before, state === 'locked' ? { c: 1, a: 1, t: 1 } : { c: 0, a: 1, t: 1 })
    eq(`${state}: the value is ${state === 'locked' ? 'false' : 'true'}`, (await q(d, 'pg', `SELECT approvals_open FROM public.event_admin_settings`)).rows[0].approvals_open, state !== 'locked')
    const r = await applyFile(d, UNDO_PATH)
    ok(`${state}: the undo applies`, r.ok, r.msg)
    eq(`${state}: NO TRACE after the undo (constraint, column, table all gone)`, await trace(d), { c: 0, a: 0, t: 0 })
  }
  {
    const d = await fresh({ mig: true }); await seedData(d)
    await d.exec(`CREATE TABLE public.zz_stray (approvals_open boolean)`)
    const r = await applyFile(d, UNDO_PATH)
    ok('a stray approvals_open column left behind makes the undo REFUSE at its own end-state check (red: the assertion bites)', !r.ok && r.msg.includes('approval lock'), r.ok ? 'the undo APPLIED' : r.msg)
    await d.exec(`DROP TABLE public.zz_stray`)
    ok('...and the same database without the stray column undoes fine (positive control)', (await applyFile(d, UNDO_PATH)).ok)
  }
  {
    const d = await fresh({ mig: true }); await seedData(d)
    await d.exec(OPEN_SQL)
    await d.exec(`INSERT INTO public.events (organizer_name, title, start_date, status, source) VALUES ('o', 'zz', now() + interval '2 days', 'approved', 'organizer')`)
    const r = await applyFile(d, UNDO_PATH)
    ok('opened with a live organiser event: the undo still REFUSES (the data rule holds in the opened state)', !r.ok && r.msg.includes('REFUSING') && r.msg.includes('source organizer'), r.ok ? 'the undo APPLIED' : r.msg)
  }
}

console.log('\nthe undo refusals -> test names')
for (const [k, v] of Object.entries(REFUSALS)) console.log(`  ${k.padEnd(22)} -> "${v}: REFUSES" / "nothing changed after the refusal" / "the same DB WITHOUT the bad row undoes fine"`)
console.log(`\ncounts: ok ${nOk}, BAD ${bad}`)
console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
