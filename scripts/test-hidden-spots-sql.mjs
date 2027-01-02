// 20261345 (hidden spots) and its held undo 20261346, against the PGlite harness (PostgreSQL 18; prod is 17.6).
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-hidden-spots-sql.mjs
// Every person, place, name and position is made up.
// NOT evidence of: PostgREST, the google-places server function, prod's own places data, grants or planner, or two concurrent sessions.
import { build, q, rows, one, val, ok, eq, done, refused, person, lit, applyFile, dir, read, setMode, join, week, tickets, ADMIN, GUEST, U, P } from './lib/checkin-draw-fixture.mjs'

const QF = '20261343_checkin_questions.sql', PF = '20261344_checkin_photos.sql', PU = '20261347_undo_checkin_photos.sql'
const QU = '20261348_undo_checkin_questions.sql', DU = '20261349_undo_checkin_draw.sql'
const HF = '20261345_hidden_spots.sql', HU = '20261346_undo_hidden_spots.sql'
const REPLACED = ['public.check_in(uuid,double precision,double precision,double precision)', 'public.get_checkin_feed(uuid,timestamptz,uuid,integer,text)',
  'public.explore_category_counts()', 'private.can_see_checkin_photo(uuid,uuid)',
  'private.grant_ticket(uuid,text,timestamptz)']

const cut = (file, re) => { const m = read(dir(file)).match(re); if (!m) throw new Error(`not found in ${file}: ${re}`); return m[0] }
const fn = (file, name) => cut(file, new RegExp(`CREATE (OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?(\\$[a-z_]*\\$)[\\s\\S]*?\\2;`))
const tbl = (file, name) => cut(file, new RegExp(`CREATE TABLE (IF NOT EXISTS )?${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`))
const policy = (file, name) => cut(file, new RegExp(`CREATE POLICY "${name}" ON public\\.places[\\s\\S]*?;`))

// what 20261345 builds on: the photos test's world, then the real places row rules and everything that can point at a place
async function world() {
  const db = await build()
  await db.exec(`
    ${tbl('20260712_ugc_moderation.sql', 'content_reports')}
    ${cut('20261290_events_organiser.sql', /ALTER TABLE public\.content_reports DROP CONSTRAINT IF EXISTS content_reports_content_type_check;[\s\S]*?\]\)\);/)}
    ALTER TABLE public.content_reports ENABLE ROW LEVEL SECURITY;
    ${tbl('20261270_admin_users_audit_lock.sql', 'private.admin_audit')}
    ${tbl('20261290_events_organiser.sql', 'public.event_admin_settings')}
    INSERT INTO public.event_admin_settings (id) VALUES (true);
    ${tbl('20261290_events_organiser.sql', 'public.event_testers')}
    ${fn('20261290_events_organiser.sql', 'private.is_event_tester')}
    ${fn('20261290_events_organiser.sql', 'private.nightlife_gate_applies')}
    ${fn('20261290_events_organiser.sql', 'private.can_see_nightlife')}
    ${fn('20261290_events_organiser.sql', 'public.can_see_nightlife')}
    ALTER TABLE public.reviews ADD COLUMN id uuid, ADD COLUMN hidden_at timestamptz, ADD COLUMN hidden_reason text;
    ${fn('20261290_events_organiser.sql', 'public.auto_hide_reported_content')}
    ${fn('20261272_admin_search_moderation.sql', 'public.admin_moderate_report')}
    ${fn('20261181_vehicle_admin_author.sql', 'public.admin_content_author')}
    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
    GRANT ALL ON storage.objects TO anon, authenticated, service_role;
    INSERT INTO public.schema_migrations_applied (filename) VALUES ('20261181_vehicle_admin_author.sql'),
      ('20261272_admin_search_moderation.sql'), ('20261290_events_organiser.sql'), ('20261341_checkin_parts.sql'),
      ('20261342_checkin_draw.sql') ON CONFLICT DO NOTHING;

    ALTER TABLE public.places ADD COLUMN region text, ADD COLUMN source text, ADD COLUMN submitted_by uuid, ADD COLUMN provider_id uuid,
      ADD COLUMN featured_until timestamptz, ADD COLUMN featured_requested_at timestamptz, ADD COLUMN official_visit jsonb;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.places TO anon, authenticated, service_role;
    ALTER TABLE public.places ENABLE ROW LEVEL SECURITY;
    ${policy('20260822_places_consolidation.sql', 'places_select')}
    ${policy('20260824_place_moderation.sql', 'places_hide_reported')}
    ${policy('20261290_events_organiser.sql', 'places_hide_nightlife')}
    ${fn('20260824_place_moderation.sql', 'public.explore_category_counts')}
    REVOKE ALL ON FUNCTION public.explore_category_counts() FROM public;
    GRANT EXECUTE ON FUNCTION public.explore_category_counts() TO authenticated, anon;
    ${fn('20261290_events_organiser.sql', 'public.explore_category_counts')}
    ${fn('20261290_events_organiser.sql', 'public.check_in')}
    ${fn('20261290_events_organiser.sql', 'public.get_checkin_feed')}

    CREATE TABLE public.walking_route_stops (route_id uuid, position smallint, place_id uuid);
    CREATE TABLE public.walking_legs (from_place_id uuid, to_place_id uuid);
    ${tbl('20260826_place_claims.sql', 'public.place_claims')}
    ${tbl('20261290_events_organiser.sql', 'public.place_members')}
    ${tbl('20261290_events_organiser.sql', 'public.place_link_codes')}
    ${tbl('20261290_events_organiser.sql', 'public.place_link_requests')}
    ${tbl('20261290_events_organiser.sql', 'public.place_event_terms')}
    CREATE TABLE public.events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text, location text, status text, start_date timestamptz,
      place_id uuid, owner_place_id uuid);
    CREATE TABLE public.event_submissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), place_id uuid, owner_place_id uuid);
    ${tbl('20261007_home_strip_pin.sql', 'public.home_strip_pin')}

    ALTER TABLE public.facilities ADD COLUMN name text, ADD COLUMN name_official text, ADD COLUMN address text, ADD COLUMN type text,
      ADD COLUMN latitude double precision, ADD COLUMN longitude double precision, ADD COLUMN hidden_at timestamptz, ADD COLUMN status text;
    CREATE TABLE public.home_services (id uuid, name text, district text, status text);
    CREATE TABLE public.transport_providers (id uuid, name text, type text, status text);
    CREATE TABLE public.job_postings (id uuid, job_title text, employer_name text, district text, status text, expires_at timestamptz);
    CREATE TABLE public.towing_companies (id uuid, name text, base_region text, is_active boolean);
    ${fn('20260912_search_tokenised_and_public_health_slice2.sql', 'public.search_fold')}
    ${fn('20260912_search_tokenised_and_public_health_slice2.sql', 'public.search_all_tokens')}
    ${fn('20260912_search_tokenised_and_public_health_slice2.sql', 'public.search_token_hits')}
    ${fn('20261047_search_content_places_arm.sql', 'public.search_content')}`)
  for (const f of [QF, PF]) { const r = await applyFile(db, dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
  return db
}

// the file as written, or a broken copy with its own checks cut out, so the probes are what must notice
function source({ mutate = [] } = {}) {
  let sql = read(dir(HF))
  if (mutate.length) {
    const a = sql.indexOf('--- verification:begin'), b = sql.indexOf('--- verification:end')
    if (a < 0 || b < a || !sql.slice(a, b).includes('VERIFY:')) throw new Error('verification block not found')
    sql = sql.slice(0, a) + sql.slice(b)
  }
  for (const [from, to] of mutate) {
    if (!sql.includes(from)) throw new Error(`mutant anchor not found: ${from}`)
    sql = sql.replace(from, () => to)
  }
  return sql.replace(/^NOTIFY pgrst.*$/m, '')
}

const SPOT = { PUB: P(1001), BORN: P(1002) }
const NAME = { PUB: 'Zulu Lookout', BORN: 'Yankee Spring' }
const CAT = { PUB: 'cat_one', BORN: 'cat_two' }
const POS = { PUB: [35.10, 33.20], BORN: [35.20, 33.40] }
const HINT = { English: 'A made-up clue', Turkish: 'Uydurma ipucu', Russian: 'r', German: 'd', Arabic: 'a', Persian: 'f', French: 'fr', Spanish: 's', Greek: 'g' }
const GOOGLE = { PUB: 'made-up-google-id-pub-0001', BORN: 'made-up-google-id-born-0001' }
const place = (db, id, name, { cat = 'cafe', status = 'active', lat = 35.0, lng = 33.0, source = null } = {}) =>
  rows(db, `INSERT INTO public.places (id, name, category, latitude, longitude, status, region, source)
    VALUES ('${id}', ${lit(name)}, ${lit(cat)}, ${lat ?? 'NULL'}, ${lng ?? 'NULL'}, ${lit(status)}, 'nowhere', ${lit(source)})`)

const word = r => { if (!r.ok) throw new Error(r.msg); return r.rows }
const rpc = async (db, who, sql) => word(await q(db, who, sql))
const data = o => `${lit(JSON.stringify(o))}::jsonb`
const GOOD = k => ({ safety_method: 'visit', safety_checked_on: '2026-01-02', sells_nothing: true, hint: HINT, google_place_id: GOOGLE[k] })
const save = (db, id, o, who = ADMIN) => q(db, who, `SELECT public.admin_set_hidden_spot('${id}', ${data(o)}) AS v`)
const approve = (db, id, who = ADMIN) => q(db, who, `SELECT public.admin_approve_hidden_spot('${id}')`)
const activate = (db, id, on = true, who = ADMIN) => q(db, who, `SELECT public.admin_set_hidden_spot_active('${id}', ${on})`)
const remove = (db, id, who = ADMIN) => q(db, who, `SELECT public.admin_remove_hidden_spot('${id}')`)
const spot = (db, id) => one(db, `SELECT * FROM public.hidden_spots WHERE place_id = '${id}'`)
const mode = (db, m, part = 'hidden') => rows(db, `UPDATE public.checkin_part_settings SET mode = '${m}' WHERE part = '${part}'`)
const past = (db, u, placeId, days = 2) => val(db, `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot, created_at, verified_at)
  VALUES ('${u}', '${placeId}', (now() - interval '${days} days')::date, 'Snap', now() - interval '${days} days', now() - interval '${days} days') RETURNING id`)
const ready = (db, u) => rows(db, `UPDATE public.profiles SET checkins_notice_at = now(), checkins_public = true WHERE id = '${u}'`)
  .catch(async () => { await db.exec('ALTER TABLE public.profiles DISABLE TRIGGER USER'); await rows(db, `UPDATE public.profiles SET checkins_notice_at = now(), checkins_public = true WHERE id = '${u}'`); await db.exec('ALTER TABLE public.profiles ENABLE TRIGGER USER') })

async function people(db) {
  const u = { customer: await person(db, 1), opener: await person(db, 2), tester: await person(db, 3), provider: await person(db, 4, { role: 'provider' }) }
  for (const id of [...Object.values(u), ADMIN]) await ready(db, id)
  await rows(db, `INSERT INTO public.checkin_testers (user_id, added_by) VALUES ('${u.tester}', '${ADMIN}') ON CONFLICT DO NOTHING`)
  return { ...u, admin: ADMIN, guest: GUEST, anon: 'anon' }
}
// two approved and active spots: PUB was public when saved, BORN was not. The opener has checked in at both, with an approved photo at each.
async function scene(opts) {
  const db = await world()
  await db.exec(source(opts))
  const who = await people(db)
  await place(db, SPOT.PUB, NAME.PUB, { cat: CAT.PUB, lat: POS.PUB[0], lng: POS.PUB[1], source: 'osm' })
  await place(db, SPOT.BORN, NAME.BORN, { cat: CAT.BORN, lat: POS.BORN[0], lng: POS.BORN[1], status: 'pending' })
  for (const k of ['PUB', 'BORN']) {
    for (const r of [await save(db, SPOT[k], GOOD(k)), await approve(db, SPOT[k])]) if (!r.ok) throw new Error(r.msg)
  }
  await rows(db, `UPDATE public.places SET status = 'active' WHERE id = '${SPOT.BORN}'`)
  for (const k of ['PUB', 'BORN']) { const r = await activate(db, SPOT[k]); if (!r.ok) throw new Error(r.msg) }
  await mode(db, 'on', 'photos')
  const photo = {}
  let n = 0
  for (const k of ['PUB', 'BORN']) {
    // uploaded inside its 24 hours, then moved into the past so it opens the place without counting as today's visit
    const c = await past(db, who.opener, SPOT[k], 0)
    const file = `d0000000-0000-4000-8000-00000000000${++n}.jpg`
    await rpc(db, 'service', `SELECT public.checkin_photo_save('${who.opener}', '${c}', '${file}', 100, 100, 100) AS v`)
    await rows(db, `UPDATE public.checkin_photos SET status = 'approved' WHERE checkin_id = '${c}'`)
    await rows(db, `UPDATE public.checkins SET created_at = now() - interval '${2 + n} days', verified_at = now() - interval '${2 + n} days', checked_in_on = current_date - ${2 + n} WHERE id = '${c}'`)
    photo[k] = (await one(db, `SELECT path FROM public.checkin_photos WHERE checkin_id = '${c}'`))
    if (!photo[k]) throw new Error('photo not saved')
    await rows(db, `INSERT INTO storage.objects (bucket_id, name) VALUES ('checkin-photos', '${photo[k].path}')`)
    photo[k].checkin = c
  }
  return { db, who, photo }
}

// check_in as a person, then take the row away again so it opens nothing for the next probe
async function tryCheckIn(db, u, k) {
  const r = await q(db, u, `SELECT * FROM public.check_in('${SPOT[k]}', ${POS[k][0]}, ${POS[k][1]}, 10)`)
  if (r.ok) await rows(db, `DELETE FROM public.checkins WHERE id = '${r.rows[0].checkin_id}'`)
  return r
}
// every read path for one person and one spot
async function look(db, who, label, k, photo) {
  const u = who[label], id = SPOT[k]
  const replies = []
  const ask = async sql => { const r = await q(db, u, sql); replies.push(r.ok ? r.rows : r.msg); return r }
  const byId = await ask(`SELECT * FROM public.places WHERE id = '${id}'`)
  const list = await ask(`SELECT * FROM public.places WHERE status = 'active' ORDER BY id`)
  const search = await ask(`SELECT * FROM public.search_content(${lit(NAME[k])})`)
  const counts = await ask('SELECT * FROM public.explore_category_counts()')
  const feed = await ask('SELECT * FROM public.get_checkin_feed()')
  const feedOne = await ask(`SELECT * FROM public.get_checkin_feed('${id}')`)
  const strip = await ask(`SELECT * FROM public.get_place_checkin_photos('${id}')`)
  const files = await ask(`SELECT name FROM storage.objects WHERE name = '${photo[k].path}'`)
  const seen = {
    byId: byId.rows.length === 1,
    list: list.rows.some(x => x.id === id),
    search: search.rows.some(x => x.id === id),
    counts: counts.rows.some(x => x.category === CAT[k]),
  }
  if (feed.ok) { seen.feed = feed.rows.some(x => x.place_id === id); seen.feedOne = feedOne.rows.length > 0 }
  if (strip.ok) { seen.strip = strip.rows.length === 1; seen.file = files.rows.length === 1 }
  return { seen, replies }
}

// ── 1. apply, shipped off and empty, apply twice, refusals ──────────────────
{
  const db = await world()
  const r = await applyFile(db, dir(HF)); ok('1: applies', r.ok, r)
  eq('1: mode is off', await val(db, `SELECT mode FROM public.checkin_part_settings WHERE part = 'hidden'`), 'off')
  eq('1: no spot', await val(db, `SELECT count(*)::int FROM public.hidden_spots`), 0)
  const twice = await applyFile(db, dir(HF)); ok('1: applies a second time', twice.ok, twice)
  eq('1: one policy of ours', await val(db, `SELECT count(*)::int FROM pg_policies WHERE tablename = 'places' AND policyname = 'places_hide_secret'`), 1)
  const x = await applyFile(db, dir(PU)); ok('1: the photos undo refuses while 20261345 is recorded', !x.ok && /20261345/.test(x.msg), x)
  const db2 = await world()
  await rows(db2, `DELETE FROM public.schema_migrations_applied WHERE filename = '${PF}'`)
  const no = await applyFile(db2, dir(HF)); ok('1: refuses without its ledger rows', !no.ok && /REFUSING/.test(no.msg), no)
  const db3 = await world()
  await db3.exec(`CREATE OR REPLACE FUNCTION public.explore_category_counts() RETURNS TABLE(category text, n bigint) LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS 'SELECT category, count(*) FROM places GROUP BY category'`)
  const changed = await applyFile(db3, dir(HF))
  ok('1: refuses a replaced function it does not know, naming it', !changed.ok && /explore_category_counts\(\) is not the repo/.test(changed.msg), changed)
  eq('1: nothing left behind by the refusal', await val(db3, `SELECT to_regclass('public.hidden_spots') IS NULL`), true)
}

// ── 2. with no row and the switch off, everyone reads exactly what they read before ─
{
  const db = await world()
  const who = await people(db)
  await place(db, P(2001), 'Place Plain', { cat: 'beach' })
  await place(db, P(2002), 'Place Pending', { status: 'pending' })
  await place(db, P(2003), 'Place Hidden By Reports')
  await rows(db, `UPDATE public.places SET hidden_at = now() WHERE id = '${P(2003)}'`)
  await place(db, P(2004), 'Place Venue', { cat: 'venue' })
  await rows(db, `UPDATE public.places SET submitted_by = '${who.customer}' WHERE id = '${P(2002)}'`)
  await rows(db, `UPDATE public.places SET provider_id = '${who.provider}' WHERE id = '${P(2003)}'`)
  await past(db, who.opener, P(2001))
  const snapshot = async () => {
    const out = {}
    for (const [label, u] of Object.entries(who)) {
      out[label] = []
      for (const sql of [
        'SELECT * FROM public.places ORDER BY id',
        // what builds already in the stores ask
        `SELECT * FROM public.places WHERE status = 'active' ORDER BY category, name, id`,
        `SELECT * FROM public.places WHERE id = '${P(2001)}'`,
        'SELECT * FROM public.explore_category_counts() ORDER BY 1',
        `SELECT * FROM public.search_content('Place')`,
        'SELECT * FROM public.get_checkin_feed()']) {
        const r = await q(db, u, sql)
        out[label].push(r.ok ? r.rows : r.msg)
      }
    }
    return out
  }
  const before = await snapshot()
  ok('2: the snapshot reads something (control)', before.anon[0].length > 30 && before.admin[0].length > before.anon[0].length, [before.anon[0].length, before.admin[0].length])
  ok('2: applies', (await applyFile(db, dir(HF))).ok)
  eq('2: after apply, every role reads exactly the same', await snapshot(), before)
  for (const m of ['testers', 'on']) { await mode(db, m); eq(`2: still the same with no spot and the switch ${m}`, await snapshot(), before) }
  await mode(db, 'off')
  await save(db, P(2001), {})
  eq('2: an unfinished spot on a public place changes nothing', await snapshot(), before)

  // ── the rule is worked out once per query, not once per row
  for (const label of ['anon', 'customer']) {
    const plan = (await q(db, who[label], `EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) SELECT * FROM public.places`)).rows.map(x => x['QUERY PLAN'])
    const filter = plan.filter(l => /Filter:/.test(l)).join(' ')
    const inits = plan.flatMap((l, i) => /^\s*InitPlan/.test(l) ? [plan[i + 1]] : [])
    ok(`2: InitPlan for ${label}, each run once over many rows`, inits.length >= 2 && inits.every(l => /loops=1\b/.test(l)) && /id <> ALL \(\(InitPlan \d\)/.test(filter), plan)
    ok(`2: the row filter does not call the helper (${label})`, /InitPlan|\$\d/.test(filter) && !/hidden_closed_ids/.test(filter), filter)
  }
}

// ── 3. the matrix: who reads what, by switch, kind of spot and active ───────
{
  const { db, who, photo } = await scene()
  eq('3: born_hidden decided by the server', [(await spot(db, SPOT.PUB)).born_hidden, (await spot(db, SPOT.BORN)).born_hidden], [false, true])
  let cells = 0
  for (const m of ['off', 'testers', 'on']) for (const active of [true, false]) {
    await mode(db, m)
    await rows(db, `UPDATE public.hidden_spots SET is_active = ${active}`)
    for (const k of ['PUB', 'BORN']) for (const label of Object.keys(who)) {
      cells++
      const at = `3: ${m} ${k} active=${active} ${label}`
      const part = m === 'on' || (m === 'testers' && label === 'tester')
      const exempt = label === 'admin' || label === 'opener'
      const closed = !exempt && (k === 'BORN' || (active && part))
      const { seen, replies } = await look(db, who, label, k, photo)
      const signedIn = !['anon', 'guest'].includes(label)
      const want = { byId: !closed, list: !closed, search: !closed, counts: !closed }
      if (signedIn) { want.feed = !closed; want.feedOne = !closed }
      // the admin always opens a file; everyone else only while the place is open to them
      if (signedIn) { want.strip = !closed; want.file = !closed }
      if (!signedIn) { want.strip = seen.strip === undefined ? undefined : false; want.file = false }
      for (const key of Object.keys(want)) if (want[key] !== undefined) eq(`${at}: ${key}`, seen[key] ?? (key === 'file' || key === 'strip' ? false : undefined), want[key])

      const pinsR = await q(db, who[label], `SELECT * FROM public.get_hidden_pins('English')`)
      ok(`${at}: pins callable`, pinsR.ok, pinsR)
      const pins = pinsR.rows ?? []
      const mine = pins.find(p => p.latitude === POS[k][0])
      eq(`${at}: pin`, !!mine, part && active)
      if (mine) eq(`${at}: opened flag`, mine.opened, label === 'opener')
      const pinText = JSON.stringify(pins)
      ok(`${at}: pins carry no name, category or place id`, ![...Object.values(NAME), ...Object.values(SPOT), ...Object.values(CAT)].some(s => pinText.includes(s)), pins)

      const opened = await q(db, who[label], 'SELECT * FROM public.get_my_opened_spots()')
      if (label === 'anon') ok(`${at}: opened spots not for anon`, !opened.ok, opened)
      else eq(`${at}: opened spots`, opened.rows.some(x => x.place_id === SPOT[k]), label === 'opener' && part && (active || k === 'BORN'))

      if (signedIn) {
        const c = await tryCheckIn(db, who[label], k)
        replies.push(c.ok ? c.rows : c.msg)
        if (k === 'BORN' && closed) eq(`${at}: check_in by id`, c.msg, 'PLACE_NOT_FOUND')
        else ok(`${at}: check_in by id works`, c.ok, c)
      }
      if (closed) {
        const all = JSON.stringify([replies, pins, opened.rows ?? opened.msg])
        ok(`${at}: no reply carries the name or the place id`, !all.includes(NAME[k]) && !all.includes(SPOT[k]), all.slice(0, 400))
      }
    }
  }
  eq('3: cells run', cells, 3 * 2 * 2 * 7)
  await rows(db, `UPDATE public.hidden_spots SET is_active = true`); await mode(db, 'on')

  const unknown = await tryCheckIn(db, who.customer, 'BORN')
  const nobody = await q(db, who.customer, `SELECT * FROM public.check_in('${U(123)}', 35.2, 33.4, 10)`)
  eq('3: a closed born place and an unknown id answer alike', unknown.msg, nobody.msg)
  const pin = (await rpc(db, who.customer, `SELECT * FROM public.get_hidden_pins('Turkish')`))
  eq('3: hint in the asked language, osm credit only for the osm pin', pin.map(p => [p.hint, p.osm_credit]).sort(), [['Uydurma ipucu', false], ['Uydurma ipucu', true]])
  eq('3: unknown language falls back to English', (await rpc(db, 'anon', `SELECT * FROM public.get_hidden_pins('Klingon')`))[0].hint, HINT.English)

  // a guest holding a check-in row is still not an opener
  await rows(db, `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot, verified_at) VALUES ('${GUEST}', '${SPOT.BORN}', current_date, 'x', now())`)
  eq('3: a guest is never an opener', (await rpc(db, GUEST, `SELECT id FROM public.places WHERE id = '${SPOT.BORN}'`)).length, 0)
  await rows(db, `DELETE FROM public.checkins WHERE user_id = '${GUEST}'`)

  // switch off: the opener keeps the born place, everyone else still not
  await mode(db, 'off')
  eq('3: off: no pins', (await rpc(db, who.opener, 'SELECT * FROM public.get_hidden_pins()')).length, 0)

  // ── delete the check-in and it closes again
  await mode(db, 'on')
  await rows(db, `DELETE FROM public.checkins WHERE user_id = '${who.opener}' AND place_id = '${SPOT.BORN}'`)
  const gone = await look(db, who, 'opener', 'BORN', photo)
  eq('3: check-in deleted: closed again', gone.seen, { byId: false, list: false, search: false, counts: false, feed: false, feedOne: false, strip: false, file: false })
}

// ── 4. opening a spot with its pin ──────────────────────────────────────────
{
  const { db, who } = await scene()
  await mode(db, 'on')
  const pinOf = async id => (await spot(db, id)).pin_id
  const pin = await pinOf(SPOT.BORN)
  const go = (u, p = pin, lat = POS.BORN[0], acc = 10) => q(db, u, `SELECT * FROM public.check_in_hidden('${p}', ${lat}, ${POS.BORN[1]}, ${acc})`)
  const no = async (name, u, re, ...a) => { const r = await go(u, ...a); ok(`4: ${name}`, !r.ok && re.test(r.msg), r)
    ok(`4: ${name}: the refusal names nothing`, !String(r.msg).includes(NAME.BORN) && !String(r.msg).includes(SPOT.BORN), r.msg) }
  await no('signed out', 'anon', /permission denied/)
  await no('a guest', GUEST, /^AUTH_REQUIRED$/)
  await no('unknown pin', who.customer, /^PIN_NOT_FOUND$/, U(55))
  await no('the place id is not a pin id', who.customer, /^PIN_NOT_FOUND$/, SPOT.BORN)
  await no('too far', who.customer, /^TOO_FAR$/, pin, 35.3)
  await no('bad accuracy', who.customer, /^LOW_ACCURACY$/, pin, POS.BORN[0], 500)
  await rows(db, `UPDATE public.hidden_spots SET is_active = false WHERE place_id = '${SPOT.BORN}'`)
  await no('inactive', who.customer, /^PIN_NOT_FOUND$/)
  await rows(db, `UPDATE public.hidden_spots SET is_active = true WHERE place_id = '${SPOT.BORN}'`)
  await rows(db, `UPDATE public.places SET status = 'pending' WHERE id = '${SPOT.BORN}'`)
  await no('place not active', who.customer, /^PIN_NOT_FOUND$/)
  await rows(db, `UPDATE public.places SET status = 'active' WHERE id = '${SPOT.BORN}'`)
  await mode(db, 'testers')
  await no('switch at testers, not a tester', who.customer, /^PART_OFF$/)
  await mode(db, 'off')
  await no('switch off', who.tester, /^PART_OFF$/)
  await mode(db, 'on')
  const nameless = await person(db, 9, { name: null }); await ready(db, nameless)
  await no('the same person rules as check_in', nameless, /^NAME_REQUIRED$/)
  const noNotice = await person(db, 10)
  await no('notice first', noNotice, /^NOTICE_REQUIRED$/)

  const first = await go(who.customer)
  ok('4: opens (control for every refusal above)', first.ok, first)
  const got = first.rows?.[0]
  eq('4: success names the place', [got?.place_id, got?.place_name, got?.place_category, got?.already], [SPOT.BORN, NAME.BORN, CAT.BORN, false])
  eq('4: and it is now readable', (await rpc(db, who.customer, `SELECT id FROM public.places WHERE id = '${SPOT.BORN}'`)).length, 1)
  eq('4: listed under own opened spots', (await rpc(db, who.customer, 'SELECT place_id FROM public.get_my_opened_spots()')).map(x => x.place_id), [SPOT.BORN])
  eq('4: again the same day', (await go(who.customer)).rows?.[0].already, true)
  eq('4: one check-in row', await val(db, `SELECT count(*)::int FROM public.checkins WHERE user_id = '${who.customer}'`), 1)
  await rows(db, `DELETE FROM public.checkins WHERE user_id = '${who.customer}'`)
  eq('4: delete it: closed again', (await rpc(db, who.customer, `SELECT id FROM public.places WHERE id = '${SPOT.BORN}'`)).length, 0)
}

// ── 5. who may call what; the table is closed ───────────────────────────────
{
  const { db, who } = await scene()
  await mode(db, 'on')
  for (const [label, u] of [...Object.entries(who), ['service', 'service']]) {
    for (const sql of ['SELECT * FROM public.hidden_spots', 'DELETE FROM public.hidden_spots', `UPDATE public.hidden_spots SET born_hidden = false`,
      `INSERT INTO public.hidden_spots (place_id, born_hidden) VALUES ('${P(101)}', false)`]) {
      await refused(db, `5: ${sql.split(' ')[0]} by ${label}`, u, sql, /permission denied/)
    }
  }
  const admin = [`admin_hidden_spot_nearby('${SPOT.PUB}')`, `admin_set_hidden_spot('${SPOT.PUB}', '{}')`, `admin_approve_hidden_spot('${SPOT.PUB}')`,
    `admin_set_hidden_spot_active('${SPOT.PUB}', true)`, `admin_remove_hidden_spot('${SPOT.PUB}')`, 'admin_list_hidden_spots()']
  for (const call of admin) {
    const n = call.split('(')[0]
    for (const label of ['customer', 'opener', 'tester', 'provider', 'guest']) await refused(db, `5: ${n} by ${label}`, who[label], `SELECT public.${call}`, /ADMIN_ONLY/)
    for (const u of ['anon', 'service']) await refused(db, `5: ${n} by ${u}`, u, `SELECT public.${call}`, /permission denied/)
  }
  eq('5: nothing changed by the refused calls', await val(db, 'SELECT count(*)::int FROM public.hidden_spots WHERE is_active'), 2)
  const list = await rpc(db, ADMIN, 'SELECT * FROM public.admin_list_hidden_spots()')
  eq('5: admin list (control)', list.map(x => [x.place_name, x.kind_refusal]).sort(), [[NAME.BORN, null], [NAME.PUB, null]])
  for (const sql of [`SELECT private.hidden_closed_ids_for('${ADMIN}')`, `SELECT private.hidden_spot_kind_refusal('${SPOT.PUB}')`,
    `SELECT * FROM private.hidden_spot_neighbours('${SPOT.PUB}')`]) {
    for (const u of ['anon', who.customer, ADMIN, 'service']) await refused(db, `5: helper ${sql.slice(15, 40)} not callable`, u, sql, /permission denied/)
  }
  for (const u of ['anon', who.customer, ADMIN]) await refused(db, '5: google ids are for the server only', u, `SELECT public.hidden_google_place_ids('${who.customer}')`, /permission denied/)
  const ids = async u => (await rpc(db, 'service', `SELECT public.hidden_google_place_ids(${lit(u)}) AS v`))[0].v.slice().sort()
  eq('5: google ids closed to a person, a guest, nobody, the opener, the admin',
    [await ids(who.customer), await ids(GUEST), await ids(null), await ids(who.opener), await ids(ADMIN)],
    [[GOOGLE.BORN, GOOGLE.PUB], [GOOGLE.BORN, GOOGLE.PUB], [GOOGLE.BORN, GOOGLE.PUB], [], []])
  await mode(db, 'off')
  eq('5: switch off: only the never-public one', await ids(who.customer), [GOOGLE.BORN])
}

// ── 6. admin: what is refused, each beside its control ──────────────────────
{
  const db = await world()
  await db.exec(source())
  const who = await people(db)
  const X = P(3001)
  await place(db, X, 'Place Xray', { lat: 35.5, lng: 33.5 })
  await place(db, P(3002), 'Place Near', { lat: 35.502, lng: 33.5, status: 'rejected' })
  await place(db, P(3003), 'Place Far', { lat: 35.504, lng: 33.5 })
  await place(db, P(3004), 'Place No Pin', { lat: null, lng: null })
  const says = async (name, r, code) => ok(`6: ${name}`, !r.ok && r.msg === code, r)
  await says('unknown place', await save(db, U(1234), {}), 'PLACE_NOT_FOUND')
  await says('no coordinates', await save(db, P(3004), {}), 'NO_PIN')
  for (const [name, o] of [['unknown key', { born_hidden: false }], ['is_active cannot be written', { is_active: true }], ['sells_nothing not a boolean', { sells_nothing: 'yes' }],
    ['unknown safety method', { safety_method: 'guess' }], ['bad date', { safety_checked_on: 'soon' }], ['bad signal', { signal: 'maybe' }],
    ['unknown hint language', { hint: { tr: 'x' } }], ['hint too long', { hint: { English: 'x'.repeat(301) } }], ['short google id', { google_place_id: 'abc' }]]) {
    await says(name, await save(db, X, o), 'BAD_FIELDS')
  }
  await says('not an object', await q(db, ADMIN, `SELECT public.admin_set_hidden_spot('${X}', '[]')`), 'BAD_FIELDS')
  eq('6: nothing was stored by refusals', await val(db, 'SELECT count(*)::int FROM public.hidden_spots'), 0)
  await says('approve before saving', await approve(db, X), 'SPOT_NOT_FOUND')
  await says('activate before saving', await activate(db, X), 'SPOT_NOT_FOUND')
  await says('remove before saving', await remove(db, X), 'SPOT_NOT_FOUND')

  const first = await save(db, X, {})
  ok('6: an empty save makes a draft', first.ok, first)
  eq('6: save returns born_hidden and all places within 300 m, any status', [first.rows?.[0].v.born_hidden, first.rows?.[0].v.nearby.map(n => [n.name, n.status, n.metres, n.gives_ticket])], [false, [['Place Near', 'rejected', 222, false]]])
  const d = await spot(db, X)
  eq('6: draft defaults', [d.is_active, d.born_hidden, d.signal, d.sells_nothing, d.approved_at, d.added_by], [false, false, 'unknown', false, null, ADMIN])
  await says('activate unapproved', await activate(db, X), 'NOT_APPROVED')
  await says('approve without safety', await approve(db, X), 'SAFETY_NOT_CONFIRMED')
  await save(db, X, { safety_method: 'desk', safety_checked_on: '2999-01-01' })
  await says('approve with a date in the future', await approve(db, X), 'SAFETY_NOT_CONFIRMED')
  await save(db, X, { safety_checked_on: '2026-01-02', signal: 'known_bad' })
  await says('approve a known bad signal', await approve(db, X), 'SIGNAL_BAD')
  await save(db, X, { signal: 'unknown' })
  await says('approve a place that sells', await approve(db, X), 'SELLS_THINGS')
  await save(db, X, { sells_nothing: true, hint: { English: 'only one' } })
  await says('approve with one language', await approve(db, X), 'HINT_INCOMPLETE')
  await save(db, X, { hint: HINT, google_place_id: GOOGLE.PUB })
  ok('6: approves (control)', (await approve(db, X)).ok)
  ok('6: activates (control)', (await activate(db, X)).ok)
  const held = await spot(db, X)
  eq('6: approved by the admin and active', [held.approved_by, held.is_active, held.approved_at !== null], [ADMIN, true, true])
  const raw = await q(db, 'pg', `UPDATE public.hidden_spots SET approved_at = NULL WHERE place_id = '${X}'`)
  ok('6: the table itself refuses an active unapproved spot', !raw.ok && /hidden_spots_active/.test(raw.msg), raw)
  await save(db, X, { safety_method: 'desk', hint: HINT })
  eq('6: saving the same values keeps approval and switch', [(await spot(db, X)).is_active, (await spot(db, X)).approved_at !== null], [true, true])
  await save(db, X, { safety_method: 'visit' })
  eq('6: any change clears approval and switches off', [(await spot(db, X)).is_active, (await spot(db, X)).approved_at], [false, null])
  await place(db, P(3005), 'Place Other', { lat: 36.0, lng: 34.0 })
  await says('a google id belongs to one spot', await save(db, P(3005), { google_place_id: GOOGLE.PUB }), 'GOOGLE_ID_TAKEN')

  // place kinds: at save, again at approve, again at switch-on
  const Y = P(3006)
  await place(db, Y, 'Place Yoke', { lat: 36.5, lng: 34.5 })
  const owner = who.provider
  const KINDS = [
    ['IS_MUSEUM_SITE', `UPDATE public.places SET official_visit = '{}' WHERE id = '${Y}'`, `UPDATE public.places SET official_visit = NULL WHERE id = '${Y}'`],
    ['IS_ROUTE_STOP', `INSERT INTO public.walking_route_stops VALUES ('${U(1)}', 1, '${Y}')`, 'DELETE FROM public.walking_route_stops'],
    ['IS_ROUTE_STOP', `INSERT INTO public.walking_legs VALUES ('${U(1)}', '${Y}')`, 'DELETE FROM public.walking_legs'],
    ['IS_PARTNER_OR_VENUE', `UPDATE public.places SET category = 'venue' WHERE id = '${Y}'`, `UPDATE public.places SET category = 'cafe' WHERE id = '${Y}'`],
    ['IS_PARTNER_OR_VENUE', `UPDATE public.places SET provider_id = '${owner}' WHERE id = '${Y}'`, `UPDATE public.places SET provider_id = NULL WHERE id = '${Y}'`],
    ['IS_PARTNER_OR_VENUE', `UPDATE public.places SET featured_until = now() + interval '1 day' WHERE id = '${Y}'`, `UPDATE public.places SET featured_until = now() - interval '1 day' WHERE id = '${Y}'`],
    ['IS_PARTNER_OR_VENUE', `UPDATE public.places SET featured_requested_at = now() WHERE id = '${Y}'`, `UPDATE public.places SET featured_requested_at = NULL WHERE id = '${Y}'`],
    ['IS_PARTNER_OR_VENUE', `INSERT INTO public.place_claims (place_id, requester_id) VALUES ('${Y}', '${owner}')`, `UPDATE public.place_claims SET status = 'rejected'`],
    ['IS_PARTNER_OR_VENUE', `INSERT INTO public.place_members (place_id, user_id, linked_via) VALUES ('${Y}', '${owner}', 'admin')`, 'DELETE FROM public.place_members'],
    ['IS_PARTNER_OR_VENUE', `INSERT INTO public.place_link_requests (user_id, place_id, short_code) VALUES ('${owner}', '${Y}', 'ABCDEFGH')`, `UPDATE public.place_link_requests SET status = 'rejected'`],
    ['IS_PARTNER_OR_VENUE', `INSERT INTO public.place_link_codes (place_id, code_hash) VALUES ('${Y}', repeat('a', 64))`, 'UPDATE public.place_link_codes SET revoked_at = now()'],
    ['IS_PARTNER_OR_VENUE', `INSERT INTO public.place_event_terms (place_id) VALUES ('${Y}')`, 'DELETE FROM public.place_event_terms'],
    ['HAS_EVENT', `INSERT INTO public.events (place_id) VALUES ('${Y}')`, 'DELETE FROM public.events'],
    ['HAS_EVENT', `INSERT INTO public.events (owner_place_id) VALUES ('${Y}')`, 'DELETE FROM public.events'],
    ['HAS_EVENT', `INSERT INTO public.event_submissions (place_id) VALUES ('${Y}')`, 'DELETE FROM public.event_submissions'],
    ['HAS_EVENT', `INSERT INTO public.event_submissions (owner_place_id) VALUES ('${Y}')`, 'DELETE FROM public.event_submissions'],
    ['IS_HOME_PIN', `INSERT INTO public.home_strip_pin (kind, target_id) VALUES ('place', '${Y}')`, 'DELETE FROM public.home_strip_pin'],
    ['IS_HOME_PIN', `INSERT INTO public.home_strip_pin (kind, target_id, pin_date) VALUES ('place', '${Y}', current_date + 3)`, `UPDATE public.home_strip_pin SET pin_date = current_date - 3`],
  ]
  for (const [i, [code, make, unmake]] of KINDS.entries()) {
    await rows(db, make)
    await says(`${code} #${i} at save`, await save(db, Y, GOOD()), code)
    await rows(db, unmake)
    ok(`6: ${code} #${i} control: saves once gone`, (await save(db, Y, { ...GOOD(), google_place_id: '' })).ok)
    await rows(db, make)
    await says(`${code} #${i} at approve`, await approve(db, Y), code)
    eq(`6: ${code} #${i} shown in the admin list`, (await rpc(db, ADMIN, 'SELECT * FROM public.admin_list_hidden_spots()')).find(x => x.place_id === Y).kind_refusal, code)
    await rows(db, unmake)
    ok(`6: ${code} #${i} control: approves once gone`, (await approve(db, Y)).ok)
    await rows(db, make)
    await says(`${code} #${i} at switch-on`, await activate(db, Y), code)
    ok(`6: ${code} #${i}: switching off is always allowed`, (await activate(db, Y, false)).ok)
    await rows(db, unmake)
    ok(`6: ${code} #${i} control: switches on once gone`, (await activate(db, Y)).ok)
    await rows(db, 'DELETE FROM public.hidden_spots WHERE place_id = ' + lit(Y))
  }

  // born_hidden is set once; removing never reveals
  const Z = P(3007)
  await place(db, Z, 'Place Zed', { status: 'pending', lat: 37, lng: 35 })
  eq('6: saved while not public: born hidden', (await save(db, Z, {})).rows?.[0].v.born_hidden, true)
  await rows(db, `UPDATE public.places SET status = 'active' WHERE id = '${Z}'`)
  eq('6: a later save does not change it', (await save(db, Z, { sells_nothing: true })).rows?.[0].v.born_hidden, true)
  await says('remove a born-hidden spot of a public place', await remove(db, Z), 'WOULD_REVEAL')
  await rows(db, `UPDATE public.places SET hidden_at = now() WHERE id = '${Z}'`)
  ok('6: allowed once the place is not public (control)', (await remove(db, Z)).ok)
  eq('6: saved while hidden by reports: born hidden too', (await save(db, Z, {})).rows?.[0].v.born_hidden, true)
  ok('6: a public spot can be removed', (await remove(db, X)).ok)
  await rows(db, `DELETE FROM public.places WHERE id = '${Z}'`)
  eq('6: deleting the place deletes the spot', await val(db, `SELECT count(*)::int FROM public.hidden_spots WHERE place_id = '${Z}'`), 0)
}

// ── 7. account deletion: an opener and the admin who added the spots ─────────
{
  const { db, who, photo } = await scene()
  await mode(db, 'on')
  await rows(db, `UPDATE public.profiles SET role = 'admin' WHERE id = '${who.customer}'`)
  const a = await q(db, who.opener, 'SELECT public.delete_own_account()')
  ok('7: an opener deletes their account', a.ok, a)
  eq('7: their check-ins are gone, the spots stay', [await val(db, `SELECT count(*)::int FROM public.checkins`), await val(db, 'SELECT count(*)::int FROM public.hidden_spots WHERE is_active')], [0, 2])
  const b = await q(db, ADMIN, 'SELECT public.delete_own_account()')
  ok('7: the admin who added and approved the spots deletes their account', b.ok, b)
  eq('7: spots keep working, names of admins cleared', await rows(db, 'SELECT added_by, approved_by, is_active, approved_at IS NOT NULL AS approved FROM public.hidden_spots'),
    Array(2).fill({ added_by: null, approved_by: null, is_active: true, approved: true }))
  eq('7: still closed to others', (await rpc(db, who.provider, `SELECT id FROM public.places WHERE id IN ('${SPOT.PUB}', '${SPOT.BORN}')`)).length, 0)
}

// ── 8. the undo ─────────────────────────────────────────────────────────────
{
  const db = await world()
  const bodies = () => Promise.all(REPLACED.map(f => one(db, `SELECT p.prosrc, p.prosecdef, p.proconfig::text AS config, p.proacl::text AS acl, pg_get_function_result(p.oid) AS result,
    obj_description(p.oid) AS comment FROM pg_proc p WHERE p.oid = to_regprocedure('${f}')`)))
  const before = await bodies()
  ok('8: apply', (await applyFile(db, dir(HF))).ok)
  const after = await bodies()
  REPLACED.forEach((f, i) => { ok(`8: ${f} changed`, after[i].prosrc !== before[i].prosrc); eq(`8: ${f} keeps result, grants, comment, definer`, { ...after[i], prosrc: 0 }, { ...before[i], prosrc: 0 }) })
  await place(db, P(4001), 'Place Undo')
  const no = async (name, re) => { const r = await applyFile(db, dir(HU)); ok(`8: undo refuses ${name}`, !r.ok && re.test(r.msg), r) }
  await mode(db, 'on'); await no('while the switch is on', /switch is not off/)
  await mode(db, 'testers'); await no('while testers', /switch is not off/)
  await mode(db, 'off')
  await save(db, P(4001), {})
  await no('while a spot exists', /Admin/)
  ok('8: removed through the admin call', (await remove(db, P(4001))).ok)
  const u = await applyFile(db, dir(HU)); ok('8: undo applies', u.ok, u)
  eq('8: the five functions are exactly back', await bodies(), before)
  eq('8: table, policy and new functions gone', await val(db, `SELECT to_regclass('public.hidden_spots') IS NULL
    AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'places_hide_secret')
    AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname ~ 'hidden_spot|hidden_closed|hidden_pins|opened_spots|check_in_hidden|hidden_google')`), true)
  eq('8: the ledger row is gone', await val(db, `SELECT count(*)::int FROM public.schema_migrations_applied WHERE filename = '${HF}'`), 0)
  ok('8: a second undo refuses', /not recorded in the ledger/.test((await applyFile(db, dir(HU))).msg))
  ok('8: apply again after the undo', (await applyFile(db, dir(HF))).ok)
  eq('8: same new bodies', await bodies(), after)
  ok('8: undo again', (await applyFile(db, dir(HU))).ok)
  const pu = await applyFile(db, dir(PU)); ok('8: the photos undo then runs', pu.ok, pu)
  const qu = await applyFile(db, dir(QU)); ok('8: then the questions undo', qu.ok, qu)
  const du = await applyFile(db, dir(DU)); ok('8: then the draw undo', du.ok, du)
}

// ── 9. red-first: each break lands and a probe notices ──────────────────────
{
  const sees = async ({ db, who, photo }, m, label, k) => { await mode(db, m); return (await look(db, who, label, k, photo)).seen }
  const RULE = 'WHERE (h.born_hidden OR (h.is_active AND private.part_mode(p_uid, \'hidden\') <> \'off\'))'
  const LEAKS = [
    ['no policy', `CREATE POLICY places_hide_secret ON public.places AS RESTRICTIVE FOR SELECT TO authenticated, anon\n  USING (NOT (id = ANY ((SELECT private.hidden_closed_ids())::uuid[])));`, '',
      async s => (await sees(s, 'on', 'customer', 'PUB')).byId],
    ['permissive policy', 'AS RESTRICTIVE FOR SELECT TO authenticated, anon', 'AS PERMISSIVE FOR SELECT TO authenticated, anon', async s => (await sees(s, 'on', 'customer', 'BORN')).byId],
    ['born treated as public while off', RULE, 'WHERE (h.is_active AND private.part_mode(p_uid, \'hidden\') <> \'off\')', async s => (await sees(s, 'off', 'anon', 'BORN')).byId],
    ['born_hidden dropped', RULE, 'WHERE (h.is_active)', async s => { await rows(s.db, 'UPDATE public.hidden_spots SET is_active = false'); return (await sees(s, 'off', 'customer', 'BORN')).byId }],
    ['is_active dropped', RULE, 'WHERE (h.born_hidden OR private.part_mode(p_uid, \'hidden\') <> \'off\')',
      async s => { await rows(s.db, 'UPDATE public.hidden_spots SET is_active = false'); return !(await sees(s, 'on', 'customer', 'PUB')).byId }],
    ['switch dropped', RULE, 'WHERE (h.born_hidden OR h.is_active)', async s => !(await sees(s, 'off', 'customer', 'PUB')).byId],
    ['admin not exempt', `AND NOT EXISTS (SELECT 1 FROM public.profiles me WHERE me.id = p_uid AND me.role = 'admin')`, '', async s => !(await sees(s, 'on', 'admin', 'BORN')).byId],
    ['opener not exempt', 'WHERE c.user_id = p_uid AND c.place_id = h.place_id)', 'WHERE false)', async s => !(await sees(s, 'on', 'opener', 'BORN')).byId],
    ['a guest counted as opener', 'JOIN auth.users u ON u.id = c.user_id AND u.is_anonymous IS NOT TRUE\n                      WHERE c.user_id = p_uid', 'JOIN auth.users u ON u.id = c.user_id\n                      WHERE c.user_id = p_uid',
      async s => { await past(s.db, GUEST, SPOT.BORN); return (await sees(s, 'on', 'guest', 'BORN')).byId }],
    ['check_in condition dropped', 'AND h.place_id = ANY (private.hidden_closed_ids_for(v_me)))', 'AND false)', async s => { await mode(s.db, 'on'); return (await tryCheckIn(s.db, s.who.customer, 'BORN')).ok }],
    ['feed condition dropped', 'AND (pl.id IS NULL OR NOT (pl.id = ANY ((SELECT private.hidden_closed_ids_for(v_me))::uuid[])))', '', async s => (await sees(s, 'on', 'customer', 'BORN')).feed],
    ['counts condition dropped', 'AND NOT (id = ANY ((SELECT private.hidden_closed_ids())::uuid[])) GROUP BY category;', 'GROUP BY category;', async s => (await sees(s, 'on', 'customer', 'BORN')).counts],
    ['photo condition dropped', 'WHEN ph.place_id = ANY (private.hidden_closed_ids_for(p_uid)) THEN false', '', async s => (await sees(s, 'on', 'customer', 'BORN')).file],
    ['name in pins', `COALESCE(NULLIF(h.hint ->> private.question_lang(v_me, p_lang), ''), h.hint ->> 'English'),`, 'pl.name,',
      async s => { await mode(s.db, 'on'); return JSON.stringify(await rpc(s.db, 'anon', 'SELECT * FROM public.get_hidden_pins()')).includes(NAME.BORN) }],
    ['removal can reveal', `THEN RAISE EXCEPTION 'WOULD_REVEAL'; END IF;`, 'THEN NULL; END IF;', async s => (await remove(s.db, SPOT.BORN)).ok],
    ['a change keeps approval', 'approved_at = NULL, approved_by = NULL, is_active = false\n', 'approved_at = approved_at\n',
      async s => { await save(s.db, SPOT.PUB, { safety_method: 'desk' }); return (await spot(s.db, SPOT.PUB)).is_active }],
    ['a kind refusal dropped', `WHEN p.official_visit IS NOT NULL THEN 'IS_MUSEUM_SITE'`, `WHEN false THEN 'IS_MUSEUM_SITE'`,
      async s => { await rows(s.db, `UPDATE public.places SET official_visit = '{}' WHERE id = '${SPOT.PUB}'`); return (await approve(s.db, SPOT.PUB)).ok }],
  ]
  for (const [name, from, to, leaked] of LEAKS) {
    ok(`9: control, unbroken: ${name}`, !(await leaked(await scene())))
    ok(`9: red-first ${name}`, !!(await leaked(await scene({ mutate: [[from, to]] }))))
  }
}

// ── 10. verify_schema.sql ───────────────────────────────────────────────────
{
  const VERIFY = read(dir('../verify_schema.sql'))
  const slice = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
  const TOK = slice('  -- 1345-BEGIN', '  -- 1346-END')
  const FILTER = slice('-- undo-filter:begin', '-- undo-filter:end')
  ok('10: the slice holds what it must', ['places_hide_secret', 'hidden_spots_active', '20261346_undo_hidden_spots'].every(x => TOK.includes(x)))
  const tokens = async d => { const r = await q(d, 'pg', `SELECT migration, object, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${TOK}\n) z`); return r.ok ? r.rows : [{ migration: 'ERROR', status: r.msg }] }
  const redOnes = t => t.filter(r => r.status !== true).length
  const kept = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES ('H','20261345_hidden_spots','x','OK'), ('H','20261346_undo_hidden_spots','x','OK')) ${FILTER} ORDER BY r.migration`)).rows.length
  const d = await world()
  const before = await tokens(d)
  ok('10 before apply: no error, the five tokens red, the undo token pending-green', before.length === 6 && redOnes(before) === 5 && before[5].status === true, before)
  ok('10: applies', (await applyFile(d, dir(HF))).ok)
  const up = await tokens(d)
  ok('10 applied: every token green', up.length === 6 && redOnes(up) === 0, up)
  eq('10 applied: both rows are reported', await kept(d), 2)
  const policyOff = 'DROP POLICY places_hide_secret ON public.places'
  for (const [name, breakIt, heal] of [
    ['a grant on the table', 'GRANT SELECT ON public.hidden_spots TO authenticated', 'REVOKE SELECT ON public.hidden_spots FROM authenticated'],
    ['the server call open to clients', 'GRANT EXECUTE ON FUNCTION public.hidden_google_place_ids(uuid) TO authenticated', 'REVOKE EXECUTE ON FUNCTION public.hidden_google_place_ids(uuid) FROM authenticated'],
    ['the policy gone', policyOff, `CREATE POLICY places_hide_secret ON public.places AS RESTRICTIVE FOR SELECT TO authenticated, anon USING (NOT (id = ANY ((SELECT private.hidden_closed_ids())::uuid[])))`],
    ['the counts condition gone', `DO $b$ BEGIN EXECUTE replace(pg_get_functiondef('public.explore_category_counts()'::regprocedure), '-- hidden spots (20261345)', '-- x'); END $b$`,
      `DO $h$ BEGIN EXECUTE replace(pg_get_functiondef('public.explore_category_counts()'::regprocedure), '-- x', '-- hidden spots (20261345)'); END $h$`],
    ...[['the one-ticket condition gone', 'private.grant_ticket(uuid,text,timestamptz)', '-- hidden spots (20261345)', '-- x'],
      ['the near refusal gone from approve', 'public.admin_approve_hidden_spot(uuid)', 'private.hidden_spot_neighbours(', 'private.hidden_spot_neighbours (']]
      .map(([n, f, a, b]) => [n, ...[[a, b], [b, a]].map(([x, y]) => `DO $b$ BEGIN EXECUTE replace(pg_get_functiondef('${f}'::regprocedure), '${x}', '${y}'); END $b$`)])]) {
    await rows(d, breakIt)
    eq(`10 RED: ${name} turns one token red`, redOnes(await tokens(d)), 1)
    await rows(d, heal)
  }
  eq('10: healed', redOnes(await tokens(d)), 0)
  ok('10: undo applies', (await applyFile(d, dir(HU))).ok)
  const down = await tokens(d)
  ok('10 undone: the undo-state token is green', down.at(-1).migration === '20261346_undo_hidden_spots' && down.at(-1).status === true, down)
  eq('10 undone: the 1345 rows are filtered, the undo row stays', await kept(d), 1)
}

// ── 11. one stop, one ticket: approving and switching on ────────────────────
const NEAR = 0.002689, JUST_OVER = 0.002707   // degrees of latitude either side of 300 m
const metresBetween = (db, a, b) => val(db, `SELECT round(public.metres_between(x.latitude, x.longitude, y.latitude, y.longitude)::numeric, 1)::float
  FROM public.places x, public.places y WHERE x.id = '${a}' AND y.id = '${b}'`)
const move = (db, id, lat, lng = 33.0) => rows(db, `UPDATE public.places SET latitude = ${lat ?? 'NULL'}, longitude = ${lat === null ? 'NULL' : lng} WHERE id = '${id}'`)
const setPlace = (db, id, set) => rows(db, `UPDATE public.places SET ${set} WHERE id = '${id}'`)
const draft = { safety_method: 'visit', safety_checked_on: '2026-01-02', sells_nothing: true, hint: HINT }
const listed = async (db, id) => (await rpc(db, ADMIN, 'SELECT * FROM public.admin_list_hidden_spots()')).find(x => x.place_id === id).kind_refusal
const gives = async (db, id, other) => (await rpc(db, ADMIN, `SELECT * FROM public.admin_hidden_spot_nearby('${id}')`)).find(x => x.place_id === other)?.gives_ticket
{
  const db = await world()
  await db.exec(source())
  await people(db)
  const S = P(5001), N = P(5002), T = P(5003)
  await place(db, S, 'Place Sierra', { lat: 36.0 })
  await place(db, N, 'Place November', { lat: 36.0 + NEAR })
  const says = (name, r) => ok(`11: ${name}`, !r.ok && r.msg === 'NEAR_TICKET_PLACE', r)
  const inMetres = await metresBetween(db, S, N)
  const s1 = await save(db, S, draft)
  ok('11: saving a draft beside a ticket place is never refused', s1.ok, s1)
  eq('11: the save reply says it gives tickets', s1.rows?.[0].v.nearby.map(x => x.gives_ticket), [true])
  says('approve refused under 300 m', await approve(db, S))
  eq('11: nothing approved by the refusal', (await spot(db, S)).approved_at, null)
  eq('11: the list shows it', await listed(db, S), 'NEAR_TICKET_PLACE')
  eq('11: nearby gives_ticket', await gives(db, S, N), true)
  await move(db, N, 36.0 + JUST_OVER)
  const overMetres = await metresBetween(db, S, N)
  console.log(`11: neighbour at ${inMetres} m refused, at ${overMetres} m allowed`)
  ok('11: the two distances sit either side of 300 m', inMetres > 298 && inMetres <= 300 && overMetres > 300 && overMetres < 302, { inMetres, overMetres })
  ok('11: approves just over 300 m (control)', (await approve(db, S)).ok)
  ok('11: switches on just over 300 m (control)', (await activate(db, S)).ok)
  eq('11: and the list is clear', await listed(db, S), null)
  await move(db, N, 36.0 + NEAR)
  eq('11: a neighbour that came close later is visible in the list', await listed(db, S), 'NEAR_TICKET_PLACE')
  ok('11: switching off is never refused', (await activate(db, S, false)).ok)
  says('switch-on refused when the neighbour came close after approval', await activate(db, S))
  eq('11: still off', (await spot(db, S)).is_active, false)

  for (const [name, set, undo] of [['a draft place', `status = 'pending'`, `status = 'active'`], ['a place hidden by reports', 'hidden_at = now()', 'hidden_at = NULL']]) {
    await setPlace(db, N, set)
    eq(`11: ${name}: gives no ticket, still listed`, await gives(db, S, N), false)
    ok(`11: ${name}: approve allowed`, (await approve(db, S)).ok)
    ok(`11: ${name}: switch-on allowed`, (await activate(db, S)).ok)
    await activate(db, S, false)
    await setPlace(db, N, undo)
  }
  await move(db, N, null)
  ok('11: a place with no pin does not refuse', (await activate(db, S)).ok)
  await activate(db, S, false)
  await move(db, N, 36.0 + NEAR)
  await setPlace(db, N, `category = 'venue'`)
  says('a venue counts', await activate(db, S))
  await move(db, N, 37.0)

  // another spot: an active one counts whatever its place's status, an inactive one does not
  await place(db, T, 'Place Tango', { lat: 38.0, status: 'pending' })
  for (const r of [await save(db, T, draft), await approve(db, T), await activate(db, T)]) ok('11: the second spot is set up', r.ok, r)
  await move(db, T, 36.0 + NEAR)
  eq('11: an active spot on an unpublished place gives_ticket', await gives(db, S, T), true)
  says('refused beside another active spot (switch-on)', await activate(db, S))
  says('refused beside another active spot (approve)', await approve(db, S))
  await activate(db, T, false)
  eq('11: the same spot switched off gives none', await gives(db, S, T), false)
  ok('11: allowed beside an inactive spot (approve)', (await approve(db, S)).ok)
  ok('11: allowed beside an inactive spot (switch-on)', (await activate(db, S)).ok)
}

// ── 12. one stop, one ticket: at grant time ─────────────────────────────────
const S = P(6001), N = P(6002)
async function stops({ mutate, born = false, draw = 'on', hidden = 'on', nAt = NEAR, whileDraft } = {}) {
  const db = await world()
  await db.exec(source({ mutate }))
  await people(db)
  await place(db, S, 'Place Sierra', { lat: 36.0, status: born ? 'pending' : 'active' })
  await place(db, N, 'Place November', { lat: 36.0 + nAt, status: 'pending' })
  for (const r of [await save(db, S, draft), await approve(db, S), await activate(db, S)]) if (!r.ok) throw new Error(r.msg)
  await whileDraft?.(db)
  // published or added only after the spot is live
  await setPlace(db, S, `status = 'active'`); await setPlace(db, N, `status = 'active'`)
  await mode(db, hidden)
  const W = await val(db, 'SELECT private.cyprus_week_start(private.cyprus_day(now()))::text')
  await setMode(db, draw, W)
  await week(db, W, draw === 'testers')
  let n = 20
  const who = async ({ tester = false } = {}) => {
    const u = await person(db, ++n); await ready(db, u); await join(db, u)
    if (tester) await rows(db, `INSERT INTO public.checkin_testers (user_id, added_by) VALUES ('${u}', '${ADMIN}')`)
    return u
  }
  const at = async id => one(db, `SELECT latitude AS lat, longitude AS lng FROM public.places WHERE id = '${id}'`)
  // the travel-speed guard is not what is tested here: age the person's earlier check-ins (checked_in_on stays)
  const travelled = u => rows(db, `UPDATE public.checkins SET created_at = created_at - interval '3 hours' WHERE user_id = '${u}'`)
  const plain = async (u, id) => { await travelled(u); const p = await at(id); return word(await q(db, u, `SELECT * FROM public.check_in('${id}', ${p.lat}, ${p.lng}, 10)`)) }
  const found = async (u, id) => { await travelled(u); const p = await at(id); return word(await q(db, u, `SELECT * FROM public.check_in_hidden('${(await spot(db, id)).pin_id}', ${p.lat}, ${p.lng}, 10)`)) }
  const visits = u => val(db, `SELECT count(*)::int FROM public.checkins WHERE user_id = '${u}'`)
  const checkinAt = (u, id) => val(db, `SELECT id FROM public.checkins WHERE user_id = '${u}' AND place_id = '${id}'`)
  const bonus = async (u, id) => val(db, `SELECT private.grant_ticket('${await checkinAt(u, id)}', 'question')`)
  const spotFirst = async (u = null) => { u ??= await who(); await found(u, S); await plain(u, N); return u }
  const normalFirst = async (u = null) => { u ??= await who(); await plain(u, N); await found(u, S); return u }
  return { db, who, plain, found, visits, checkinAt, bonus, spotFirst, normalFirst }
}
const both = async (name, x, u, n) => eq(`12: ${name}: [check-ins, tickets]`, [await x.visits(u), await tickets(x.db, u)], [2, n])
{
  const x = await stops()
  const a = await x.spotFirst()
  await both('spot then neighbour', x, a, 1)
  eq('12: no bonus at the unpaid place', await x.bonus(a, N), 0)
  eq('12: bonus at the paid place (control)', await x.bonus(a, S), 2)
  const b = await x.normalFirst()
  await both('neighbour then spot', x, b, 1)
  eq('12: no bonus at the unpaid spot', await x.bonus(b, S), 0)

  await move(x.db, N, 36.0 + JUST_OVER)
  await both(`just over 300 m (${await metresBetween(x.db, S, N)} m), control`, x, await x.spotFirst(), 2)
  await move(x.db, N, 36.0 + NEAR)
  await both(`the neighbour's pin moved close (${await metresBetween(x.db, S, N)} m)`, x, await x.spotFirst(), 1)
  await move(x.db, N, 36.01)
  await both('far apart (control)', x, await x.normalFirst(), 2)
  await move(x.db, S, 36.01 - NEAR)
  await both(`the spot's pin moved close`, x, await x.normalFirst(), 1)
  await move(x.db, S, 36.0); await move(x.db, N, 36.01)
  const lost = await x.who(); await x.found(lost, S); await move(x.db, S, null); await x.plain(lost, N)
  await both('a missing pin counts as too close', x, lost, 1)
  await move(x.db, S, 36.0); await move(x.db, N, 36.0 + NEAR)

  const day = await x.who(); await x.found(day, S)
  await rows(x.db, `UPDATE public.checkins SET checked_in_on = checked_in_on - 1, created_at = created_at - interval '1 day' WHERE user_id = '${day}'`)
  await x.plain(day, N)
  await both('the next day gives a ticket again', x, day, 2)

  const r = await x.who(); await x.found(r, S)
  await rows(x.db, `DELETE FROM public.checkins WHERE user_id = '${r}'`)
  await x.plain(r, N)
  eq('12: first removed, the second place gives its one ticket', await tickets(x.db, r), 1)
  await x.found(r, S)
  await both('and going back gives no second', x, r, 1)

  // two spots close together
  const T = P(6003)
  await place(x.db, T, 'Place Tango', { lat: 38.0 })
  for (const res of [await save(x.db, T, draft), await approve(x.db, T), await activate(x.db, T)]) ok('12: second spot set up', res.ok, res)
  await move(x.db, T, 36.0 - NEAR)
  const two = await x.who(); await x.found(two, S); await x.found(two, T)
  await both('two spots close together', x, two, 1)

  // two normal places are not touched
  const A = P(6010), B = P(6011)
  await place(x.db, A, 'Place Alfa', { lat: 39.0 })
  await place(x.db, B, 'Place Bravo', { lat: 39.0 + NEAR })
  const pair = async () => { const u = await x.who(); await x.plain(u, A); await x.plain(u, B); return u }
  await both('two normal places under 300 m', x, await pair(), 2)
  ok('12: an inactive, never-hidden draft row on one', (await save(x.db, A, {})).ok)
  eq('12: that row is what it says', [(await spot(x.db, A)).born_hidden, (await spot(x.db, A)).is_active], [false, false])
  await both('two normal places, one with a draft row', x, await pair(), 2)
  // an active, already-public spot while the hidden switch is off is a normal place
  await move(x.db, N, 36.0 + NEAR)
  await mode(x.db, 'off')
  const off = await x.who(); await x.plain(off, S); await x.plain(off, N)
  await both('already-public spot, hidden switch off', x, off, 2)
  await mode(x.db, 'on')
}
{
  const x = await stops({ born: true })
  await both('a never-public spot', x, await x.spotFirst(), 1)
  await mode(x.db, 'off')
  const u = await x.who()
  await rows(x.db, `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot, verified_at) VALUES ('${u}', '${S}', private.cyprus_day(now()), 'x', now())`)
  await rows(x.db, `SELECT private.grant_ticket('${await x.checkinAt(u, S)}', 'checkin')`)
  await x.plain(u, N)
  await both('a never-public spot still counts with the hidden switch off', x, u, 1)
}
{
  const x = await stops({ draw: 'testers', hidden: 'testers' })
  const t = await x.who({ tester: true })
  await x.spotFirst(t)
  await both('test mode, a tester', x, t, 1)
  eq('12: and it is a test ticket', await val(x.db, `SELECT bool_and(is_test) FROM public.draw_tickets WHERE user_id = '${t}'`), true)
}
{
  const x = await stops({ draw: 'off' })
  await both('draw off: check-ins as before, no tickets', x, await x.spotFirst(), 0)
}

// ── 13. red-first for one stop, one ticket ──────────────────────────────────
{
  const REFUSE = `IF EXISTS (SELECT 1 FROM private.hidden_spot_neighbours(p_place_id) n WHERE n.gives_ticket) THEN RAISE EXCEPTION 'NEAR_TICKET_PLACE'; END IF;\n`
  const refusal = async (mutate, which) => {
    const db = await world()
    await db.exec(source({ mutate }))
    await people(db)
    await place(db, S, 'Place Sierra', { lat: 36.0 })
    await place(db, N, 'Place November', { lat: 37.0 })
    for (const r of [await save(db, S, draft), ...(which === 'activate' ? [await approve(db, S)] : [])]) if (!r.ok) throw new Error(r.msg)
    await move(db, N, 36.0 + NEAR)
    return (await (which === 'approve' ? approve : activate)(db, S)).ok
  }
  const paid = async (mutate, run) => { const x = await stops({ mutate }); return run(x) }
  const near = async x => (await tickets(x.db, await x.spotFirst())) !== 1
  const normals = async x => {
    await place(x.db, P(6010), 'Place Alfa', { lat: 39.0 }); await place(x.db, P(6011), 'Place Bravo', { lat: 39.0 + NEAR })
    const u = await x.who(); await x.plain(u, P(6010)); await x.plain(u, P(6011))
    return (await tickets(x.db, u)) !== 2
  }
  for (const [name, mutate, broken] of [
    ['refusal removed from approve', [[`  ${REFUSE}  IF h.safety_method IS NULL`, '  IF h.safety_method IS NULL']], m => refusal(m, 'approve')],
    ['refusal removed from switch-on', [[`    ${REFUSE}  END IF;`, '  END IF;']], m => refusal(m, 'activate')],
    ['grant condition removed', [['AND k.place_id IS DISTINCT FROM c.place_id', 'AND false']], m => paid(m, near)],
    ['grant condition applied to normal places', [['AND EXISTS (SELECT 1 FROM public.hidden_spots h WHERE h.place_id IN', 'AND true OR EXISTS (SELECT 1 FROM public.hidden_spots h WHERE h.place_id IN']], m => paid(m, normals)],
  ]) {
    ok(`13: control, unbroken: ${name}`, !(await broken([])))
    const red = !!(await broken(mutate))
    console.log(`13: mutant "${name}" ${red ? 'noticed' : 'NOT NOTICED'}`)
    ok(`13: red-first ${name}`, red)
  }
}

// ── 14. the admin note ──────────────────────────────────────────────────────
const NOTE = 'QUOKKA-7731 made-up standing condition'
// like q(), but keeps everything an error can carry to the caller
async function full(db, who, sql) {
  await db.exec('RESET ROLE;')
  const uid = ['pg', 'anon', 'service'].includes(who) ? null : who
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [uid ? JSON.stringify({ sub: uid, role: 'authenticated', is_anonymous: uid === GUEST }) : ''])
  if (who !== 'pg') await db.exec(`SET ROLE ${who === 'anon' ? 'anon' : who === 'service' ? 'service_role' : 'authenticated'};`)
  try { return { ok: true, rows: (await db.query(sql)).rows } }
  catch (e) { return { ok: false, msg: e.message, detail: e.detail, hint: e.hint, where: e.where } }
  finally { await db.exec('RESET ROLE;') }
}
const saveFull = (db, id, o, who = ADMIN) => full(db, who, `SELECT public.admin_set_hidden_spot('${id}', ${data(o)}) AS v`)
const noteOf = async (db, id) => (await spot(db, id)).admin_note
const state = async (db, id) => { const s = await spot(db, id); return [s.is_active, s.approved_at === null ? null : String(s.approved_at), s.approved_by] }
// true when changing only the note took the approval or the switch with it
const noteUnapproves = async mutate => {
  const { db } = await scene({ mutate })
  const before = await state(db, SPOT.PUB)
  const r = await save(db, SPOT.PUB, { admin_note: NOTE })
  if (!r.ok) throw new Error(r.msg)
  return JSON.stringify(await state(db, SPOT.PUB)) !== JSON.stringify(before)
}
{
  const { db, who } = await scene()
  await mode(db, 'on')
  const approved = await state(db, SPOT.PUB)
  ok('14: the spot is approved and active to begin with (control)', approved[0] === true && approved[1] !== null && approved[2] === ADMIN, approved)

  ok('14: note-only save', (await save(db, SPOT.PUB, { admin_note: `  \n\t${NOTE} \r\n ` })).ok)
  eq('14: stored trimmed', await noteOf(db, SPOT.PUB), NOTE)
  eq('14: note only: approval, approver and switch untouched', await state(db, SPOT.PUB), approved)
  ok('14: unchanged other fields resent with a new note', (await save(db, SPOT.PUB, { ...GOOD('PUB'), admin_note: `${NOTE} two` })).ok)
  eq('14: counts as note-only', [await state(db, SPOT.PUB), await noteOf(db, SPOT.PUB)], [approved, `${NOTE} two`])

  for (const [name, value] of [['null', null], ['blanks', '  \n\t  ']]) {
    await save(db, SPOT.PUB, { admin_note: NOTE })
    ok(`14: cleared with ${name}`, (await save(db, SPOT.PUB, { admin_note: value })).ok)
    eq(`14: ${name}: no note, still approved and active`, [await noteOf(db, SPOT.PUB), await state(db, SPOT.PUB)], [null, approved])
  }

  const thousand = NOTE + 'x'.repeat(1000 - NOTE.length)
  ok('14: 1000 characters saved', (await save(db, SPOT.PUB, { admin_note: `  ${thousand}  ` })).ok)
  eq('14: all 1000 kept', (await noteOf(db, SPOT.PUB)).length, 1000)
  await save(db, SPOT.PUB, { admin_note: NOTE })

  const control = await full(db, 'pg', `UPDATE public.hidden_spots SET signal = 'zzz' WHERE place_id = '${SPOT.PUB}'`)
  ok('14: a raw constraint error would carry the note in its detail (control)', !control.ok && control.detail?.includes('QUOKKA-7731'), control)
  for (const [name, o] of [['1001 characters', { admin_note: `${thousand}x` }], ['a number', { admin_note: 7731 }], ['a boolean', { admin_note: true }],
    ['a list', { admin_note: [NOTE] }], ['an object', { admin_note: { text: NOTE } }], ['a bad field beside a note', { admin_note: NOTE, signal: 'maybe' }],
    ['a bad date beside a note', { admin_note: NOTE, safety_checked_on: 'soon' }], ['a taken google id beside a note', { admin_note: NOTE, google_place_id: GOOGLE.BORN }]]) {
    const r = await saveFull(db, SPOT.PUB, o)
    eq(`14: refused: ${name}`, r.msg, /taken google/.test(name) ? 'GOOGLE_ID_TAKEN' : 'BAD_FIELDS')
    ok(`14: ${name}: the error carries no note`, !JSON.stringify(r).includes('QUOKKA'), r)
  }
  eq('14: refusals changed nothing', [await noteOf(db, SPOT.PUB), await state(db, SPOT.PUB)], [NOTE, approved])

  ok('14: a note on the never-public spot too', (await save(db, SPOT.BORN, { admin_note: NOTE })).ok)
  const list = await rpc(db, ADMIN, 'SELECT * FROM public.admin_list_hidden_spots()')
  eq('14: the admin list returns the note (control)', list.map(x => x.admin_note), [NOTE, NOTE])
  ok('14: the save reply does not', !JSON.stringify((await save(db, SPOT.PUB, {})).rows).includes('QUOKKA'))

  for (const label of ['customer', 'opener', 'tester', 'provider', 'guest', 'anon', 'service']) {
    const u = who[label] ?? label
    for (const [name, r] of [['list', await full(db, u, 'SELECT * FROM public.admin_list_hidden_spots()')], ['save', await saveFull(db, SPOT.PUB, { admin_note: 'other' }, u)]]) {
      ok(`14: ${name} refused for ${label}`, !r.ok && (['anon', 'service'].includes(label) ? /permission denied/ : /^ADMIN_ONLY$/).test(r.msg), r)
      ok(`14: ${name} refusal for ${label} carries no note`, !JSON.stringify(r).includes('QUOKKA'), r)
    }
  }
  eq('14: the refused saves changed nothing', await noteOf(db, SPOT.PUB), NOTE)
  for (const u of ['anon', who.customer, 'service']) await refused(db, '14: no direct read of the note', u, 'SELECT admin_note FROM public.hidden_spots', /permission denied/)

  const clean = (name, r) => ok(`14: ${name}: no note in the reply`, !JSON.stringify(r).includes('QUOKKA'), r)
  for (const label of ['anon', 'guest', 'customer', 'opener']) {
    const pins = await full(db, who[label], `SELECT * FROM public.get_hidden_pins('English')`)
    ok(`14: pins for ${label} are not empty`, pins.ok && pins.rows.length === 2, pins)
    clean(`pins for ${label}`, pins)
  }
  const opened = await full(db, who.opener, 'SELECT * FROM public.get_my_opened_spots()')
  ok('14: the opener has opened spots', opened.ok && opened.rows.length === 2, opened)
  clean('opened spots', opened)
  const pin = (await spot(db, SPOT.BORN)).pin_id
  const far = await full(db, who.customer, `SELECT * FROM public.check_in_hidden('${pin}', ${POS.BORN[0] + 0.1}, ${POS.BORN[1]}, 10)`)
  eq('14: a refused hidden check-in', far.msg, 'TOO_FAR')
  clean('refused hidden check-in', far)
  const found = await full(db, who.customer, `SELECT * FROM public.check_in_hidden('${pin}', ${POS.BORN[0]}, ${POS.BORN[1]}, 10)`)
  ok('14: a successful hidden check-in returns its row', found.ok && found.rows.length === 1 && found.rows[0].place_id === SPOT.BORN, found)
  clean('successful hidden check-in', found)

  ok('14: a hint-only edit', (await save(db, SPOT.PUB, { hint: { ...HINT, English: 'Another made-up clue' } })).ok)
  eq('14: clears approval, switches off, keeps the note', [await state(db, SPOT.PUB), await noteOf(db, SPOT.PUB)], [[false, null, null], NOTE])
  for (const r of [await approve(db, SPOT.PUB), await activate(db, SPOT.PUB)]) ok('14: approved and switched on again', r.ok, r)
  ok('14: note and hint together', (await save(db, SPOT.PUB, { hint: HINT, admin_note: `${NOTE} three` })).ok)
  eq('14: clears approval, switches off, saves the note', [await state(db, SPOT.PUB), await noteOf(db, SPOT.PUB)], [[false, null, null], `${NOTE} three`])

  const NEW = P(7001)
  await place(db, NEW, 'Place November', { lat: 39.0 })
  eq('14: too long on a new spot is refused', (await saveFull(db, NEW, { admin_note: `${thousand}x` })).msg, 'BAD_FIELDS')
  eq('14: and creates nothing', await spot(db, NEW), undefined)
  ok('14: a new spot with a note', (await save(db, NEW, { admin_note: ` ${NOTE} ` })).ok)
  eq('14: stored', await noteOf(db, NEW), NOTE)

  ok('14: control, unbroken: a note leaves the approval', !(await noteUnapproves([])))
  const red = await noteUnapproves([['ROW(n.google_place_id,', 'ROW(n.admin_note, n.google_place_id,'], ['ROW(o.google_place_id,', 'ROW(o.admin_note, o.google_place_id,']])
  console.log(`14: mutant "the note counts as a real change" ${red ? 'noticed' : 'NOT NOTICED'}`)
  ok('14: red-first the note counts as a real change', red)
}

// ── 15. a draft beside an active spot, published later ──────────────────────
async function laterPublished({ mutate, nAt = NEAR } = {}) {
  let draftRow
  const x = await stops({ mutate, nAt, whileDraft: async db => {
    draftRow = (await rpc(db, ADMIN, `SELECT * FROM public.admin_hidden_spot_nearby('${S}')`)).find(r => r.place_id === N) ?? null
  } })
  const out = []
  for (const order of ['spotFirst', 'normalFirst']) {
    const u = await x[order]()
    out.push([await x.visits(u), await tickets(x.db, u)])
  }
  return { draftRow, out, active: (await spot(x.db, S)).is_active }
}
{
  const near = await laterPublished()
  eq('15: the draft is listed while draft, and gives no ticket then', [near.draftRow?.status, near.draftRow?.gives_ticket, near.draftRow?.metres <= 300], ['pending', false, true])
  eq('15: the spot is active throughout', near.active, true)
  eq('15: published later, both orders: [check-ins, tickets]', near.out, [[2, 1], [2, 1]])
  const far = await laterPublished({ nAt: JUST_OVER })
  eq('15: control, beyond 300 m: not listed, two tickets both orders', [far.draftRow, far.out], [null, [[2, 2], [2, 2]]])
  const broken = await laterPublished({ mutate: [['AND k.place_id IS DISTINCT FROM c.place_id', 'AND false']] })
  const red = JSON.stringify(broken.out) !== JSON.stringify(near.out)
  console.log(`15: mutant "grant condition removed" ${red ? 'noticed' : 'NOT NOTICED'}: ${JSON.stringify(broken.out)}`)
  ok('15: red-first grant condition removed', red)
}

done()
