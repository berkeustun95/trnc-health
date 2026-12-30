// 20261344 (check-in photos) and its held undo 20261347, against the PGlite harness (PostgreSQL 18; prod is 17.6).
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-checkin-photos-sql.mjs
// Every person, place and file name is made up.
// NOT evidence of: the Storage API (signing a link, removing a file, the bucket limits), the two server functions (metadata stripping,
// broken or oversized files), PostgREST, pg_cron firing, or two concurrent sessions (PGlite is one connection).
import { build, q, rows, one, val, ok, eq, done, refused, person, lit, applyFile, dir, read, ADMIN, GUEST, U, P } from './lib/checkin-draw-fixture.mjs'

const QF = '20261343_checkin_questions.sql', PF = '20261344_checkin_photos.sql', PU = '20261347_undo_checkin_photos.sql'
const OTHER_UNDOS = ['20261348_undo_checkin_questions.sql', '20261349_undo_checkin_draw.sql', '20261350_undo_checkin_parts.sql']
const REPLACED = ['public.auto_hide_reported_content()', 'public.admin_moderate_report(uuid,text,text)', 'public.admin_content_author(text,uuid)']

const cut = (file, re) => { const m = read(dir(file)).match(re); if (!m) throw new Error(`not found in ${file}: ${re}`); return m[0] }
const fn = (file, name) => cut(file, new RegExp(`CREATE (OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?(\\$[a-z_]*\\$)[\\s\\S]*?\\2;`))
const tbl = (file, name) => cut(file, new RegExp(`CREATE TABLE (IF NOT EXISTS )?${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`))

// what 20261344 builds on and the check-ins fixture does not have
async function world(db) {
  await db.exec(`
    ${tbl('20260712_ugc_moderation.sql', 'content_reports')}
    ${cut('20261290_events_organiser.sql', /ALTER TABLE public\.content_reports DROP CONSTRAINT IF EXISTS content_reports_content_type_check;[\s\S]*?\]\)\);/)}
    ALTER TABLE public.content_reports ENABLE ROW LEVEL SECURITY;
    CREATE POLICY cr_insert_own ON public.content_reports FOR INSERT TO authenticated WITH CHECK (reporter_id = auth.uid());
    ${tbl('20261270_admin_users_audit_lock.sql', 'private.admin_audit')}
    ${tbl('20261290_events_organiser.sql', 'public.event_admin_settings')}
    INSERT INTO public.event_admin_settings (id) VALUES (true);
    ${tbl('20261290_events_organiser.sql', 'public.event_testers')}
    ${fn('20261290_events_organiser.sql', 'private.is_event_tester')}
    ${fn('20261290_events_organiser.sql', 'private.nightlife_gate_applies')}
    ${fn('20261290_events_organiser.sql', 'private.can_see_nightlife')}
    ALTER TABLE public.reviews ADD COLUMN id uuid, ADD COLUMN hidden_at timestamptz, ADD COLUMN hidden_reason text;
    ${fn('20261290_events_organiser.sql', 'public.auto_hide_reported_content')}
    ${fn('20261272_admin_search_moderation.sql', 'public.admin_moderate_report')}
    ${fn('20261181_vehicle_admin_author.sql', 'public.admin_content_author')}
    REVOKE ALL ON FUNCTION public.admin_moderate_report(uuid,text,text) FROM PUBLIC, anon, service_role;
    CREATE TRIGGER auto_hide_on_report AFTER INSERT ON public.content_reports FOR EACH ROW EXECUTE FUNCTION public.auto_hide_reported_content();

    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
    GRANT ALL ON storage.objects TO anon, authenticated, service_role;
    CREATE POLICY other_bucket_read ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'something-else');
    INSERT INTO public.schema_migrations_applied (filename) VALUES ('20261181_vehicle_admin_author.sql'),
      ('20261272_admin_search_moderation.sql'), ('20261290_events_organiser.sql') ON CONFLICT DO NOTHING;
    INSERT INTO public.schema_migrations_applied (filename) VALUES ('20261341_checkin_parts.sql'), ('20261342_checkin_draw.sql') ON CONFLICT DO NOTHING;`)
  return db
}
const md5s = db => Promise.all(REPLACED.map(f => val(db, `SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('${f}')`)))
const src = db => Promise.all(REPLACED.map(f => val(db, `SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('${f}')`)))

async function fresh({ mutate = [] } = {}) {
  const db = await world(await build())
  let sql = read(dir(PF))
  for (const [from, to] of mutate) {
    if (!sql.includes(from)) throw new Error(`mutant anchor not found: ${from}`)
    sql = sql.replace(from, () => to)
  }
  await db.exec(sql.replace(/^NOTIFY pgrst.*$/m, ''))
  return db
}
const mode = async (db, m, ...testers) => {
  await rows(db, `UPDATE public.checkin_part_settings SET mode = '${m}' WHERE part = 'photos'`)
  for (const u of testers) await rows(db, `INSERT INTO public.checkin_testers (user_id, added_by) VALUES ('${u}', '${ADMIN}') ON CONFLICT DO NOTHING`)
}
const NAME = n => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}.jpg`
let serial = 0
const checkin = async (db, user, place = 101, ago = '1 minute') => val(db, `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot, created_at, verified_at)
  VALUES ('${user}', '${P(place)}', (now() - interval '${ago}')::date, 'Snap', now() - interval '${ago}', now()) RETURNING id`)
const save = (db, u, c, name = NAME(++serial), who = 'service') => q(db, who, `SELECT public.checkin_photo_save('${u}', '${c}', '${name}', 1280, 960, 200000) AS v`)
const word = r => { if (!r.ok) throw new Error(r.msg); return r.rows[0].v }
const can = async (db, u, c) => word(await q(db, 'service', `SELECT public.checkin_photo_can_upload('${u}', '${c}') AS v`))
const photo = (db, c) => one(db, `SELECT * FROM public.checkin_photos WHERE checkin_id = '${c}'`)
const upload = async (db, u, place = 101) => {
  const c = await checkin(db, u, place)
  eq('upload ok', word(await save(db, u, c)), 'ok')
  const p = await photo(db, c)
  await rows(db, `INSERT INTO storage.objects (bucket_id, name) VALUES ('checkin-photos', '${p.path}')`)
  return p
}
const review = (db, id, good = true, reason = null, who = ADMIN) => q(db, who, `SELECT public.admin_review_checkin_photo('${id}', ${good}, ${lit(reason)})`)
const approve = async (db, p) => { const r = await review(db, p.id); if (!r.ok) throw new Error(r.msg) }
const count = (db, t, where = 'true') => val(db, `SELECT count(*)::int FROM public.${t} WHERE ${where}`)
const trash = async (db, path) => (await count(db, 'checkin_photo_trash', `path = '${path}'`)) === 1
const sees = async (db, who, p) => (await q(db, who, `SELECT count(*)::int AS n FROM storage.objects WHERE name = '${p.path}'`)).rows?.[0]?.n === 1
const strip = async (db, who, place = 101) => { const r = await q(db, who, `SELECT * FROM public.get_place_checkin_photos('${P(place)}')`); return r.ok ? r.rows : r.msg }
const inStrip = async (db, who, p, place) => { const r = await strip(db, who, place); return Array.isArray(r) && r.some(x => x.photo_id === p.id) }
const report = (db, who, p) => q(db, who, `INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${who}', 'checkin_photo', '${p.id}', 'other')`)
const sharing = (db, u, on) => rows(db, `UPDATE public.profiles SET checkins_public = ${on} WHERE id = '${u}'`)

// uploader, viewer; photos on, one approved photo
async function scene(opts) {
  const db = await fresh(opts)
  const a = await person(db, 1), b = await person(db, 2)
  await mode(db, 'on'); await sharing(db, a, true)
  const p = await upload(db, a)
  await approve(db, p)
  return { db, a, b, p }
}

// ── 1. apply, shipped off, apply twice ──────────────────────────────────────
{
  const db = await world(await build())
  const q43 = await applyFile(db, dir(QF)); ok('1: 20261343 applies first (release order)', q43.ok, q43)
  const before = await src(db)
  const r = await applyFile(db, dir(PF)); ok('1: applies', r.ok, r)
  const after = await src(db)
  const stripped = after.map(s => s
    .replace(/ {2}-- check-in photos \(20261344\) branch: begin[\s\S]*?branch: end\n/, '')
    .replace("'listing', 'checkin_photo')", "'listing')")
    .replace(/ {6}WHEN 'checkin_photo' THEN .*\n/g, '')
    .replace(/ {2}ELSIF p_content_type = 'checkin_photo'.*\n.*\n/g, '')
    .replace(/ {4}WHEN 'checkin_photo' THEN[\s\S]*?\n(?= {4}ELSE)/g, ''))
  REPLACED.forEach((f, i) => { ok(`1: ${f} changed`, after[i] !== before[i]); eq(`1: ${f} minus the photo lines is the old body`, stripped[i], before[i]) })
  eq('1: mode is off', await val(db, `SELECT mode FROM public.checkin_part_settings WHERE part = 'photos'`), 'off')
  const u = await person(db, 1)
  eq('1: PART_OFF while off', await can(db, u, await checkin(db, u)), 'PART_OFF')
  const twice = await applyFile(db, dir(PF)); ok('1: applies a second time', twice.ok, twice)
  eq('1: one policy of ours', await val(db, `SELECT count(*)::int FROM pg_policies WHERE schemaname = 'storage' AND policyname = 'checkin_photos_select'`), 1)
  eq('1: one cron job', await val(db, `SELECT count(*)::int FROM cron.job WHERE jobname = 'checkin-photo-cleanup'`), 1)
  for (const f of OTHER_UNDOS) { const x = await applyFile(db, dir(f)); ok(`1: ${f} refuses while 20261344 is recorded`, !x.ok && /20261344_checkin_photos\.sql/.test(x.msg), x) }
  await rows(db, `DELETE FROM public.schema_migrations_applied WHERE filename = '20261341_checkin_parts.sql'`)
  const no = await applyFile(db, dir(PF)); ok('1: refuses without its ledger rows', !no.ok && /REFUSING/.test(no.msg), no)
  const db2 = await world(await build())
  await db2.exec(`CREATE OR REPLACE FUNCTION public.admin_content_author(p_content_type text, p_content_id uuid) RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid'`)
  const changed = await applyFile(db2, dir(PF))
  ok('1: refuses a replaced function it does not know, naming it', !changed.ok && /admin_content_author\(text,uuid\) is not the repo/.test(changed.msg), changed)
  eq('1: nothing left behind by the refusal', await val(db2, `SELECT to_regclass('public.checkin_photos') IS NULL`), true)
}

// ── 2. who may call what; the tables are closed ─────────────────────────────
{
  const { db, a, b, p } = await scene()
  for (const t of ['checkin_photos', 'checkin_photo_trash']) {
    for (const who of ['anon', a, ADMIN, 'service']) await refused(db, `2: ${t} select by ${who}`, who, `SELECT * FROM public.${t}`, /permission denied/)
    await refused(db, `2: ${t} delete by the uploader`, a, `DELETE FROM public.${t}`, /permission denied/)
  }
  for (const call of [`checkin_photo_can_upload('${a}','${p.checkin_id}')`, `checkin_photo_save('${a}','${p.checkin_id}','${NAME(900)}',10,10,10)`,
    `checkin_photo_trash_take(5)`, `checkin_photo_trash_done(ARRAY['x'])`]) {
    for (const who of ['anon', a, ADMIN]) await refused(db, `2: ${call.split('(')[0]} by ${who}`, who, `SELECT public.${call}`, /permission denied/)
    ok(`2: ${call.split('(')[0]} by service_role (control)`, (await q(db, 'service', `SELECT public.${call}`)).ok)
  }
  for (const call of ['checkin_faces_allowed()', `get_place_checkin_photos('${P(101)}')`, 'get_my_checkin_photos()', `delete_my_checkin_photo('${p.id}')`,
    'admin_list_checkin_photos()', `admin_get_checkin_photo('${p.id}')`, `admin_review_checkin_photo('${p.id}', true)`]) {
    await refused(db, `2: ${call.split('(')[0]} by anon`, 'anon', `SELECT public.${call}`, /permission denied/)
    await refused(db, `2: ${call.split('(')[0]} by service_role`, 'service', `SELECT public.${call}`, /permission denied/)
  }
  for (const call of ['admin_list_checkin_photos()', `admin_get_checkin_photo('${p.id}')`, `admin_review_checkin_photo('${p.id}', true)`]) {
    for (const who of [b, a, GUEST]) await refused(db, `2: ${call.split('(')[0]} by a non-admin`, who, `SELECT public.${call}`, /ADMIN_ONLY/)
  }
  for (const call of [`get_place_checkin_photos('${P(101)}')`, 'get_my_checkin_photos()', `delete_my_checkin_photo('${p.id}')`]) {
    await refused(db, `2: ${call.split('(')[0]} by a guest`, GUEST, `SELECT * FROM public.${call}`, /AUTH_REQUIRED/)
  }
  await refused(db, '2: no client upload into the bucket', a, `INSERT INTO storage.objects (bucket_id, name) VALUES ('checkin-photos', '${NAME(901)}')`, /row-level security/)
  eq('2: no client rename', (await q(db, a, `UPDATE storage.objects SET name = '${NAME(902)}' WHERE name = '${p.path}' RETURNING 1`)).rows.length, 0)
  eq('2: no client file delete', (await q(db, a, `DELETE FROM storage.objects WHERE name = '${p.path}' RETURNING 1`)).rows.length, 0)
}

// ── 3. the one read rule, each condition with its positive control ──────────
{
  const { db, a, b, p } = await scene()
  const view = async () => [await sees(db, b, p), await inStrip(db, b, p)]
  eq('3: another account sees an approved photo (file, strip)', await view(), [true, true])
  eq('3: guest and anon never', [await sees(db, GUEST, p), await sees(db, 'anon', p)], [false, false])
  const row = (await strip(db, b))[0]
  eq('3: strip columns', [row.display_name, row.is_mine, row.path], ['Snap', false, p.path])
  const cases = [
    ['pending', `UPDATE public.checkin_photos SET status='pending'`, `UPDATE public.checkin_photos SET status='approved'`],
    ['rejected', `UPDATE public.checkin_photos SET status='rejected', reject_reason='unclear', reviewed_at=now()`, `UPDATE public.checkin_photos SET status='approved', reject_reason=NULL`],
    ['hidden', `UPDATE public.checkin_photos SET hidden_at=now()`, `UPDATE public.checkin_photos SET hidden_at=NULL`],
    ['uploader not sharing', `UPDATE public.profiles SET checkins_public=false WHERE id='${a}'`, `UPDATE public.profiles SET checkins_public=true WHERE id='${a}'`],
    ['uploader banned', `UPDATE public.profiles SET ugc_banned_until=now()+interval '1 day' WHERE id='${a}'`, `UPDATE public.profiles SET ugc_banned_until=NULL WHERE id='${a}'`],
    ['uploader without a name', `UPDATE public.profiles SET display_name=NULL WHERE id='${a}'`, `UPDATE public.profiles SET display_name='Person1' WHERE id='${a}'`],
    ['viewer blocked the uploader', `INSERT INTO public.blocks (blocker_id, blocked_id) VALUES ('${b}','${a}')`, `DELETE FROM public.blocks`],
    ['uploader blocked the viewer', `INSERT INTO public.blocks (blocker_id, blocked_id) VALUES ('${a}','${b}')`, `DELETE FROM public.blocks`],
    ['place inactive', `UPDATE public.places SET status='pending' WHERE id='${P(101)}'`, `UPDATE public.places SET status='active' WHERE id='${P(101)}'`],
    ['place hidden', `UPDATE public.places SET hidden_at=now() WHERE id='${P(101)}'`, `UPDATE public.places SET hidden_at=NULL WHERE id='${P(101)}'`],
  ]
  for (const [name, set, unset] of cases) {
    await rows(db, set)
    eq(`3: ${name}: others see nothing`, await view(), [false, false])
    ok(`3: ${name}: the admin still sees the file`, await sees(db, ADMIN, p))
    await rows(db, unset)
    eq(`3: ${name}: control after undo`, await view(), [true, true])
  }
  await sharing(db, a, false)
  eq('3: the uploader sees their own while not sharing', [await sees(db, a, p), await inStrip(db, a, p)], [true, true])
  await sharing(db, a, true)

  // event venue and a known minor, as the check-in feed
  const kid = await person(db, 3, { dob: '2015-01-01' })
  await rows(db, `UPDATE public.places SET category='venue' WHERE id='${P(101)}'`)
  eq('3: venue, gate off: a minor sees it', await sees(db, kid, p), true)
  await rows(db, `UPDATE public.event_admin_settings SET nightlife_gate='on'`)
  eq('3: venue, gate on: a minor does not, an adult does', [await sees(db, kid, p), await inStrip(db, kid, p), await sees(db, b, p)], [false, false, true])
  await rows(db, `UPDATE public.places SET category='cafe' WHERE id='${P(101)}'`)
  eq('3: a cafe: the minor sees it (control)', await sees(db, kid, p), true)

  await mode(db, 'off')
  eq('3: switch off: nobody but the admin', [await sees(db, a, p), await sees(db, b, p), await sees(db, ADMIN, p)], [false, false, true])
  await mode(db, 'testers', b)
  eq('3: testers: the listed viewer only', [await sees(db, b, p), await sees(db, a, p)], [true, false])
  eq('3: an unknown file name is invisible', (await q(db, b, `SELECT private.checkin_photo_object_visible('${NAME(999)}') AS v`)).rows[0].v, false)
  await refused(db, '3: the read rule itself is not callable', b, `SELECT private.can_see_checkin_photo('${p.id}', '${a}')`, /permission denied/)
}

// ── 4. upload rules ─────────────────────────────────────────────────────────
{
  const db = await fresh()
  const a = await person(db, 1), b = await person(db, 2)
  await mode(db, 'on')
  const c = await checkin(db, a)
  eq('4: fresh check-in', await can(db, a, c), 'ok')
  eq('4: a guest', await can(db, GUEST, c), 'NOT_SIGNED_IN')
  eq('4: an unknown account', await can(db, U(77), c), 'NOT_SIGNED_IN')
  eq('4: someone else\'s check-in', await can(db, b, c), 'NOT_YOURS')
  eq('4: save refuses it too', word(await save(db, b, c)), 'NOT_YOURS')
  eq('4: an unknown check-in', await can(db, a, U(5)), 'NOT_YOURS')
  eq('4: older than 24 hours', await can(db, a, await checkin(db, a, 102, '25 hours')), 'TOO_LATE')
  eq('4: 23 hours (control)', await can(db, a, await checkin(db, a, 103, '23 hours')), 'ok')
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = now() + interval '1 day' WHERE id = '${a}'`)
  eq('4: banned', await can(db, a, c), 'BANNED')
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = NULL, age_ineligible = true WHERE id = '${a}'`)
  eq('4: age ineligible', await can(db, a, c), 'BANNED')
  await rows(db, `UPDATE public.profiles SET age_ineligible = false WHERE id = '${a}'`)
  const g = await val(db, `INSERT INTO public.checkins (user_id, google_place_id, checked_in_on, display_name_snapshot, verified_at)
    VALUES ('${a}', 'made-up-google-id', current_date, 'Snap', now()) RETURNING id`)
  eq('4: a check-in without one of our places', await can(db, a, g), 'NO_PLACE')

  eq('4: save', word(await save(db, a, c, NAME(10))), 'ok')
  const p = await photo(db, c)
  eq('4: stored pending, owner and place taken from the check-in', [p.status, p.user_id, p.place_id, p.replaced], ['pending', a, P(101), false])
  eq('4: one per check-in', word(await save(db, a, c)), 'ALREADY_HAS_PHOTO')
  eq('4: a used name is refused', word(await save(db, a, await checkin(db, a, 104), NAME(10))), 'BAD_PATH')
  const bad = await save(db, a, await checkin(db, a, 105), `${a}/x.jpg`)
  ok('4: a name carrying anything but a random id is refused by the table', !bad.ok && /checkin_photos_path_check/.test(bad.msg), bad)
  eq('4: photos make no tickets', await count(db, 'draw_tickets'), 0)
}

// ── 5. review, rejection and the one replacement ────────────────────────────
{
  const db = await fresh()
  const adult = await person(db, 1), teen = await person(db, 2, { dob: '2012-01-01' }), nodob = await person(db, 3, { dob: null })
  await mode(db, 'on')
  for (const u of [adult, teen, nodob]) await sharing(db, u, true)
  const faces = async u => (await q(db, u, 'SELECT public.checkin_faces_allowed() AS v')).rows[0].v
  eq('5: faces allowed: adult, teen, no birth date, guest', [await faces(adult), await faces(teen), await faces(nodob), await faces(GUEST)], [true, false, false, false])
  const pa = await upload(db, adult), pt = await upload(db, teen, 102), pn = await upload(db, nodob, 103)
  const list = (await q(db, ADMIN, 'SELECT * FROM public.admin_list_checkin_photos()')).rows
  eq('5: queue oldest first with the adult flag', list.map(x => [x.photo_id, x.adult, x.waiting]), [[pa.id, true, 3], [pt.id, false, 3], [pn.id, false, 3]])
  ok('5: the queue carries no birth date or e-mail', !Object.keys(list[0]).some(k => /birth|dob|email|user/.test(k)), Object.keys(list[0]))
  await sharing(db, teen, false)
  eq('5: a not-sharing uploader leaves the queue', (await q(db, ADMIN, 'SELECT * FROM public.admin_list_checkin_photos()')).rows.length, 2)
  await sharing(db, teen, true)
  for (const [name, args] of [['reject without a reason', [false]], ['approve with a reason', [true, 'unclear']], ['unknown reason', [false, 'rude']],
    ['face_not_allowed for an adult', [false, 'face_not_allowed']]]) {
    const r = await review(db, pa.id, ...args); ok(`5: ${name}`, !r.ok && /BAD_REASON/.test(r.msg), r)
  }
  ok('5: face_not_allowed for a teen (control)', (await review(db, pt.id, false, 'face_not_allowed')).ok)
  ok('5: reviewed once', /ALREADY_REVIEWED/.test((await review(db, pt.id)).msg))
  ok('5: unknown photo', /NOT_FOUND/.test((await review(db, U(5))).msg))
  eq('5: who reviewed is kept', (await photo(db, pt.checkin_id)).reviewed_by, ADMIN)

  const mine = async (u, c) => (await q(db, u, 'SELECT * FROM public.get_my_checkin_photos()')).rows.find(x => x.checkin_id === c)
  const m = await mine(teen, pt.checkin_id)
  ok('5: the uploader sees status, reason, file and a replace deadline', m.status === 'rejected' && m.reject_reason === 'face_not_allowed' && m.path === pt.path && m.replace_until, m)
  eq('5: get_my shows only own', (await q(db, teen, 'SELECT * FROM public.get_my_checkin_photos()')).rows.length, 1)
  // within 48 h, even after the 24 h upload window
  await rows(db, `UPDATE public.checkins SET created_at = now() - interval '40 hours' WHERE id = '${pt.checkin_id}'`)
  await rows(db, `UPDATE public.checkin_photos SET reviewed_at = now() - interval '47 hours' WHERE id = '${pt.id}'`)
  eq('5: replace at 47 h', await can(db, teen, pt.checkin_id), 'ok')
  await rows(db, `UPDATE public.checkin_photos SET reviewed_at = now() - interval '49 hours' WHERE id = '${pt.id}'`)
  eq('5: not at 49 h', await can(db, teen, pt.checkin_id), 'TOO_LATE')
  await rows(db, `UPDATE public.checkin_photos SET reviewed_at = now() WHERE id = '${pt.id}'`)
  eq('5: replacement saved', word(await save(db, teen, pt.checkin_id, NAME(50))), 'ok')
  const r2 = await photo(db, pt.checkin_id)
  eq('5: same row, pending again, review cleared', [r2.id, r2.status, r2.reject_reason, r2.reviewed_at, r2.replaced, r2.path], [pt.id, 'pending', null, null, true, NAME(50)])
  ok('5: the old file is queued for removal', await trash(db, pt.path))
  ok('5: second rejection', (await review(db, pt.id, false, 'unclear')).ok)
  eq('5: only one replacement', await can(db, teen, pt.checkin_id), 'ALREADY_HAS_PHOTO')
  eq('5: no deadline offered', (await mine(teen, pt.checkin_id)).replace_until, null)

  ok('5: not_suitable', (await review(db, pn.id, false, 'not_suitable')).ok)
  const ns = await mine(nodob, pn.checkin_id)
  eq('5: not_suitable: row and reason stay, no file name, no replacement', [ns.reject_reason, ns.path, ns.replace_until], ['not_suitable', null, null])
  eq('5: not_suitable: the uploader cannot open the file, the admin can', [await sees(db, nodob, pn), await sees(db, ADMIN, pn)], [false, true])
  eq('5: not_suitable: no new upload', await can(db, nodob, pn.checkin_id), 'ALREADY_HAS_PHOTO')
  await refused(db, '5: not_suitable cannot be deleted to upload again', nodob, `SELECT public.delete_my_checkin_photo('${pn.id}')`, /NOT_FOUND/)

  // thirty days
  await rows(db, `SELECT private.checkin_photo_cleanup(now() + interval '29 days')`)
  eq('5: kept at 29 days', await count(db, 'checkin_photos', `status = 'rejected'`), 2)
  await approve(db, pa)
  await rows(db, `SELECT private.checkin_photo_cleanup(now() + interval '31 days')`)
  eq('5: rejected rows gone at 31 days, the approved one stays', [await count(db, 'checkin_photos'), await trash(db, pn.path), await trash(db, NAME(50))], [1, true, true])
}

// ── 6. every way a photo goes away queues its file ──────────────────────────
{
  const db = await fresh()
  const a = await person(db, 1), b = await person(db, 2), c = await person(db, 3), d = await person(db, 4)
  await mode(db, 'on')
  const pa = await upload(db, a), pb = await upload(db, b, 102), pc = await upload(db, c, 103), pd = await upload(db, d, 104)
  await refused(db, '6: another person cannot delete it', b, `SELECT public.delete_my_checkin_photo('${pa.id}')`, /NOT_FOUND/)
  await mode(db, 'off')
  ok('6: the uploader can, also with the switch off', (await q(db, a, `SELECT public.delete_my_checkin_photo('${pa.id}')`)).ok)
  ok('6: queued', await trash(db, pa.path))
  await rows(db, `DELETE FROM public.checkins WHERE id = '${pb.checkin_id}'`)
  ok('6: check-in delete queues', await trash(db, pb.path))
  const gone = await q(db, c, 'SELECT public.delete_own_account()')
  ok('6: delete_own_account runs', gone.ok, gone)
  eq('6: account deletion removes the row and queues the file', [await count(db, 'checkin_photos', `id = '${pc.id}'`), await trash(db, pc.path)], [0, true])
  await rows(db, `DELETE FROM public.places WHERE id = '${P(104)}'`)
  ok('6: place delete queues', await trash(db, pd.path))
  const taken = (await q(db, 'service', 'SELECT public.checkin_photo_trash_take(100) AS path')).rows.map(x => x.path)
  eq('6: the clean-up function gets all four', taken.sort(), [pa.path, pb.path, pc.path, pd.path].sort())
  eq('6: done removes them', (await q(db, 'service', `SELECT public.checkin_photo_trash_done(ARRAY[${taken.map(lit).join(',')}]) AS n`)).rows[0].n, 4)
}

// ── 7. reports ──────────────────────────────────────────────────────────────
{
  const { db, a, b, p } = await scene()
  const c = await person(db, 3)
  const notAllowed = async (name, who, x = p) => { const r = await report(db, who, x); ok(`7: ${name}`, !r.ok && /REPORT_NOT_ALLOWED|row-level/.test(r.msg), r) }
  await notAllowed('own photo', a)
  await notAllowed('a guest', GUEST)
  await notAllowed('an unknown photo', b, { id: U(5) })
  const pend = await upload(db, a, 102)
  await notAllowed('a pending photo', b, pend)
  await sharing(db, a, false); await notAllowed('a photo the reporter cannot see', b); await sharing(db, a, true)
  eq('7: nothing hidden by refused reports', (await photo(db, p.checkin_id)).hidden_at, null)
  const r = await report(db, b, p); ok('7: a viewer can report', r.ok, r)
  const h = await photo(db, p.checkin_id)
  ok('7: one report hides', h.hidden_at !== null && h.hidden_reason === 'auto_reports', h)
  eq('7: hidden from others, uploader still sees it flagged', [await sees(db, c, p), await sees(db, a, p),
    (await q(db, a, 'SELECT * FROM public.get_my_checkin_photos()')).rows.find(x => x.photo_id === p.id).hidden], [false, true, true])
  eq('7: admin_content_author', (await q(db, ADMIN, `SELECT public.admin_content_author('checkin_photo', '${p.id}') AS v`)).rows[0].v, a)
  eq('7: admin_get_checkin_photo gives the report card its file', (await q(db, ADMIN, `SELECT * FROM public.admin_get_checkin_photo('${p.id}')`)).rows[0].path, p.path)
  const rid = await val(db, `SELECT id FROM public.content_reports WHERE content_id = '${p.id}'`)
  const mod = (action, id = rid, ban = null) => q(db, ADMIN, `SELECT public.admin_moderate_report('${id}', '${action}', ${lit(ban)}) AS v`)
  const rs = await mod('restore')
  eq('7: restore brings it back, no notice type for restore', [rs.ok, rs.rows?.[0].v.notify, await sees(db, c, p)], [true, null, true])
  ok('7: the same person cannot report it again', !(await report(db, b, p)).ok)
  ok('7: another person can, and it hides again', (await report(db, c, p)).ok && (await photo(db, p.checkin_id)).hidden_at !== null)
  const rid2 = await val(db, `SELECT id FROM public.content_reports WHERE content_id = '${p.id}' AND status = 'pending'`)
  const ban = await mod('remove_ban', rid2, '7d')
  eq('7: remove and ban', [ban.ok, ban.rows?.[0].v.notify, ban.rows?.[0].v.author_id, (await photo(db, p.checkin_id)).hidden_reason], [true, 'banned', a, 'admin_removed'])
  eq('7: the ban took', await val(db, `SELECT ugc_banned_until > now() FROM public.profiles WHERE id = '${a}'`), true)
  await rows(db, `INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${c}', 'review', '${U(40)}', 'other')`)
  await rows(db, `INSERT INTO public.reviews (id) VALUES ('${U(40)}'), ('${U(41)}')`)
  eq('7: other types still need three reports', await val(db, `SELECT hidden_at IS NULL FROM public.reviews WHERE id = '${U(40)}'`), true)
  for (const u of [a, b, c]) await rows(db, `INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason) VALUES ('${u}', 'review', '${U(41)}', 'other')`)
  eq('7: and hide on the third', await val(db, `SELECT hidden_reason FROM public.reviews WHERE id = '${U(41)}'`), 'auto_reports')
  await rows(db, `DELETE FROM public.checkin_photos WHERE id = '${p.id}'`)
  const late = await val(db, `INSERT INTO public.content_reports (reporter_id, content_type, content_id, reason, status)
    VALUES ('${U(2)}', 'checkin_photo', '${U(6)}', 'other', 'pending') RETURNING id`).catch(e => e.message)
  ok('7: even the owner role cannot file a report on a missing photo', /REPORT_NOT_ALLOWED/.test(late), late)
}

// ── 8. the undo ─────────────────────────────────────────────────────────────
{
  const db = await world(await build())
  const before = await md5s(db)
  ok('8: apply', (await applyFile(db, dir(PF))).ok)
  const a = await person(db, 1), b = await person(db, 2)
  await mode(db, 'on'); await sharing(db, a, true)
  const p = await upload(db, a)
  await approve(db, p)
  ok('8: a report exists', (await report(db, b, p)).ok)
  const no = async (name, re) => { const r = await applyFile(db, dir(PU)); ok(`8: undo refuses ${name}`, !r.ok && re.test(r.msg), r) }
  await no('while the switch is on', /switch is not off/)
  await mode(db, 'testers'); await no('while testers', /switch is not off/)
  await mode(db, 'off')
  await rows(db, `INSERT INTO public.schema_migrations_applied (filename) VALUES ('20261345_hidden_spots.sql')`)
  await no('while 20261345 is applied', /20261345/)
  await rows(db, `DELETE FROM public.schema_migrations_applied WHERE filename = '20261345_hidden_spots.sql'`)
  await no('while a photo row exists', /photo rows exist/)
  await rows(db, `DELETE FROM public.checkin_photos`)
  await no('while a file waits', /waiting for removal/)
  await rows(db, `DELETE FROM public.checkin_photo_trash`)
  await no('while an object is in the bucket', /still in the checkin-photos bucket/)
  await rows(db, `DELETE FROM storage.objects`)
  const u = await applyFile(db, dir(PU)); ok('8: undo applies', u.ok, u)
  eq('8: the three functions are byte for byte back', await md5s(db), before)
  eq('8: the type stays while a report of it exists', await val(db, `SELECT pg_get_constraintdef(oid) LIKE '%checkin_photo%' FROM pg_constraint WHERE conname = 'content_reports_content_type_check'`), true)
  eq('8: the empty private bucket stays', await val(db, `SELECT count(*)::int FROM storage.buckets WHERE id = 'checkin-photos' AND NOT public`), 1)
  eq('8: the ledger row is gone', await count(db, 'schema_migrations_applied', `filename = '${PF}'`), 0)
  ok('8: a second undo refuses', /not in the ledger/.test((await applyFile(db, dir(PU))).msg))
  await rows(db, `DELETE FROM public.content_reports`)
  ok('8: apply again after the undo', (await applyFile(db, dir(PF))).ok)
  ok('8: undo again', (await applyFile(db, dir(PU))).ok)
  eq('8: without such reports the type is removed', await val(db, `SELECT pg_get_constraintdef(oid) LIKE '%checkin_photo%' FROM pg_constraint WHERE conname = 'content_reports_content_type_check'`), false)
}

// ── 9. red-first: each break lands and is noticed ───────────────────────────
{
  const leaks = [
    ['sharing switch ignored', 'AND up.checkins_public IS TRUE', '', async ({ db, a, b, p }) => { await sharing(db, a, false); return sees(db, b, p) }],
    ['blocks ignored', 'WHERE (b.blocker_id = p_uid AND b.blocked_id = ph.user_id)\n                               OR (b.blocker_id = ph.user_id AND b.blocked_id = p_uid))', 'WHERE false)',
      async ({ db, a, b, p }) => { await rows(db, `INSERT INTO public.blocks (blocker_id, blocked_id) VALUES ('${a}','${b}')`); return sees(db, b, p) }],
    ['pending visible', "ELSE ph.status = 'approved'", 'ELSE true', async ({ db, b, p }) => { await rows(db, `UPDATE public.checkin_photos SET status='pending'`); return sees(db, b, p) }],
    ['hidden visible', 'AND ph.hidden_at IS NULL\n           AND up', 'AND up', async ({ db, b, p }) => { await rows(db, `UPDATE public.checkin_photos SET hidden_at=now()`); return sees(db, b, p) }],
    ['switch ignored', "WHEN private.part_mode(p_uid, 'photos') = 'off' THEN false", '', async ({ db, b, p }) => { await mode(db, 'off'); return sees(db, b, p) }],
    ['24 hours ignored', "ELSIF p_now > c.created_at + interval '24 hours' THEN", 'ELSIF false THEN',
      async ({ db, a }) => (await can(db, a, await checkin(db, a, 102, '30 hours'))) === 'ok'],
    ['any check-in', 'IF NOT FOUND OR c.user_id IS DISTINCT FROM p_user THEN', 'IF NOT FOUND THEN', async ({ db, b, p }) => (await can(db, b, p.checkin_id)) !== 'NOT_YOURS'],
    ['no delete trigger', 'CREATE TRIGGER checkin_photo_to_trash_on_delete AFTER DELETE ON public.checkin_photos\n  FOR EACH ROW EXECUTE FUNCTION private.checkin_photo_trash_add();', '', null],
    ['own report allowed', 'AND ph.user_id IS DISTINCT FROM NEW.reporter_id', '', async ({ db, a, p }) => (await report(db, a, p)).ok],
    ['save open to clients', "'service_role'),\n      ('public.checkin_photo_trash_take", "'authenticated'),\n      ('public.checkin_photo_trash_take", null],
    ['second policy', 'CREATE POLICY "checkin_photos_select" ON storage.objects', 'CREATE POLICY "extra" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = \'checkin-photos\');\nCREATE POLICY "checkin_photos_select" ON storage.objects', null],
    ['public bucket', "'checkin-photos', false, 1048576", "'checkin-photos', true, 1048576", null],
  ]
  for (const [name, from, to, probe] of leaks) {
    let noticed
    try { noticed = probe ? await probe(await scene({ mutate: [[from, to]] })) : (await fresh({ mutate: [[from, to]] }), false) }
    catch (e) {
      if (/mutant anchor not found/.test(e.message)) throw e
      // no probe: the migration's own verification block has to refuse it
      noticed = !probe && /1344:/.test(e.message)
      if (!noticed) console.log(name, e.message.split('\n')[0])
    }
    ok(`9: red-first ${name}`, noticed === true)
  }
}

// ── 10. verify_schema.sql ───────────────────────────────────────────────────
{
  const VERIFY = read(dir('../verify_schema.sql'))
  const slice = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
  const TOK = slice('  -- 1344-BEGIN', '  -- 1347-END')
  const TYPES = slice("    UNION ALL SELECT '1026_student_education','content_reports admits", '    -- ► BUMPED FROM 10 TO 11')
  const FILTER = slice('-- undo-filter:begin', '-- undo-filter:end')
  const tokens = async d => { const r = await q(d, 'pg', `SELECT migration, object, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${TOK}\n) z`); return r.ok ? r.rows : [{ migration: 'ERROR', status: r.msg }] }
  const types = async d => Object.values((await q(d, 'pg', `SELECT migration, object, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${TYPES}\n) z`)).rows[0]).at(-1)
  const redOnes = t => t.filter(r => r.migration === '20261344_checkin_photos' && r.status !== true).length
  const kept = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES ('H','20261344_checkin_photos','x','OK'), ('H','20261347_undo_checkin_photos','x','OK')) ${FILTER} ORDER BY r.migration`)).rows.length

  const d = await world(await build())
  const before = await tokens(d)
  ok('10 before apply: no error, the five photo tokens red, the undo token pending-green', before.length === 6 && redOnes(before) === 5 && before[5].status === true, before)
  eq('10 before apply: report types token green', await types(d), true)
  ok('10: applies', (await applyFile(d, dir(PF))).ok)
  const up = await tokens(d)
  ok('10 applied: every token green', up.every(r => r.status === true), up)
  eq('10 applied: report types token green with the new value', await types(d), true)
  for (const [name, breakIt, heal] of [
    ['a client grant on the photo table', 'GRANT SELECT ON public.checkin_photos TO authenticated', 'REVOKE SELECT ON public.checkin_photos FROM authenticated'],
    ['the save call open to clients', 'GRANT EXECUTE ON FUNCTION public.checkin_photo_save(uuid,uuid,text,integer,integer,integer) TO authenticated', 'REVOKE EXECUTE ON FUNCTION public.checkin_photo_save(uuid,uuid,text,integer,integer,integer) FROM authenticated'],
    ['a public bucket', `UPDATE storage.buckets SET public = true WHERE id = 'checkin-photos'`, `UPDATE storage.buckets SET public = false WHERE id = 'checkin-photos'`],
    ['the report guard off', 'ALTER TABLE public.content_reports DISABLE TRIGGER a_checkin_photo_report_guard', 'ALTER TABLE public.content_reports ENABLE TRIGGER a_checkin_photo_report_guard'],
    ['the job row missing', `DELETE FROM public.data_jobs WHERE key='checkin-photo-cleanup'`, `INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort) VALUES ('checkin-photo-cleanup','cron_sql','retention',ARRAY['checkin-photo-cleanup'],NULL,false,interval '36 hours',73)`]]) {
    await rows(d, breakIt)
    eq(`10 RED: ${name} turns one token red`, redOnes(await tokens(d)), 1)
    await rows(d, heal)
  }
  ok('10: undo applies', (await applyFile(d, dir(PU))).ok)
  const down = await tokens(d)
  ok('10 undone: the undo-state token is green', down.at(-1).migration === '20261347_undo_checkin_photos' && down.at(-1).status === true, down)
  eq('10 undone: report types token green again', await types(d), true)
  eq('10 undone: the 1344 rows are filtered, the undo row stays', await kept(d), 1)
}

done()
