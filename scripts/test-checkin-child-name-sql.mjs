// 20261353 (a guardian's prize names the child; an age note says whether the draw was on), its held undo 20261354, and two rules of
// 20261352: the guardian's child limit at confirmation (draw on and off) and the code-entry limits (draw off), against the PGlite
// harness (PostgreSQL 18; prod is 17.6).
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-checkin-child-name-sql.mjs
// NOT evidence of: PostgREST, the app, or two concurrent sessions. Every person, place and prize is made up.
// Red first: NAMES_MUTANT / NAMES_UNDO_MUTANT / OPEN_MUTANT='["from","to"]' run against a broken copy of that file;
// VERIFY_MUTANT='["from","to"]' breaks the copy of verify_schema.sql read here.
import { build, q, rows, one, val, ok, eq, done, refused, person, setMode, join, week, visit, link, applyFile, apply1353, dir, read,
  ADMIN, GUEST, UNDO, NAMES, NAMES_UNDO, OPEN } from './lib/checkin-draw-fixture.mjs'

const W = '2027-01-04', W2 = '2027-01-11', W3 = '2027-01-18', MON = '2027-01-11 08:00+00', TEEN = '2012-05-05', ADULT = '1990-01-01'
const INVALID = { ok: false, code: 'INVALID' }, TOO_MANY = { ok: false, code: 'TOO_MANY' }
const jv = async (db, who, sql) => { const r = await q(db, who, 'SELECT ' + sql + ' AS v'); return r.ok ? r.rows[0].v : { error: r.msg } }
const make = (db, t) => jv(db, t, 'public.create_guardian_code()')
const claim = (db, a, c) => jv(db, a, "public.claim_guardian_code('" + c + "', '2026-12-30')")
const confirm = (db, t) => jv(db, t, 'public.confirm_guardian(true)')
const prize = async (db, u) => (await q(db, u, 'SELECT * FROM public.get_my_prize()')).rows
const links = async (db, u) => (await q(db, u, 'SELECT * FROM public.get_my_guardian_links()')).rows
const set = (db, u, patch) => rows(db, 'UPDATE public.profiles SET ' + patch + " WHERE id = '" + u + "'")
const born = (db, u, d) => set(db, u, 'date_of_birth = ' + (d ? "'" + d + "'" : 'NULL'))
const teen = (db, n) => person(db, n, { dob: TEEN, name: 'Teen' + n })
const unlink = db => rows(db, 'UPDATE public.guardian_links SET ended_at = now() WHERE ended_at IS NULL')
const limits = db => val(db, 'SELECT private.draw_limits()')
const wrong = code => code === '000000' ? '111111' : '000000'
const winInsert = (db, w, u, needs, code) => rows(db, "INSERT INTO public.draw_wins (week_id, user_id, needs_guardian, code, expires_at) SELECT id, '" + u + "', " + needs + ", '" + code +
  "', now() + interval '1 day' FROM public.draw_weeks WHERE week_start = '" + w + "'")

const tester = (db, ...us) => rows(db, 'INSERT INTO public.checkin_testers (user_id, added_by) VALUES ' + us.map(u => "('" + u + "','" + ADMIN + "')").join(','))

// a winner under 18 with a guardian, drawn while on (test: a test win, in testers mode), the code open for a day
async function world({ test = false, ...opts } = {}) {
  const db = await build(opts)
  await setMode(db, test ? 'testers' : 'on', test ? null : W)
  const mum = await person(db, 1, { name: 'Selin' }), kid = await person(db, 2, { dob: TEEN, name: 'Deniz' })
  const dad = await person(db, 3, { name: 'Kerem' }), stranger = await person(db, 4)
  if (test) await tester(db, mum, kid)
  await join(db, kid)
  await link(db, kid, mum)
  await week(db, W, test)
  await visit(db, kid, W)
  eq('world: drawn', await val(db, "SELECT private.run_weekly_draw('" + W + "', " + test + ", '" + MON + "')"), 'drawn')
  await rows(db, "UPDATE public.draw_wins SET expires_at = now() + interval '1 day'")
  return { db, mum, kid, dad, stranger }
}

// ── 1. the child's name ─────────────────────────────────────────────────────
for (const mode of ['on', 'off']) {
  const tag = '1 ' + mode + ': '
  const { db, mum, kid, stranger } = await world()
  // the second child has no display name, only a full name
  const kid2 = await teen(db, 20)
  await set(db, kid2, "display_name = NULL, full_name = '  Ada Family '")
  await link(db, kid2, mum)
  await week(db, W2); await winInsert(db, W2, kid2, true, '22222222')
  // the guardian has won a prize of their own too, and another adult has won
  await week(db, W3); await winInsert(db, W3, mum, false, '33333333')
  const grown = await person(db, 21, { name: 'Elif' })
  await week(db, '2027-01-25'); await winInsert(db, '2027-01-25', grown, false, '44444444')
  await setMode(db, mode, mode === 'on' ? W : null)

  const child = async weekId => val(db, "SELECT user_id FROM public.draw_wins WHERE week_id = '" + weekId + "'")
  const shown = async () => { const out = {}; for (const r of await prize(db, mum)) out[r.role === 'guardian' ? await child(r.week_id) : r.role] = r.child_name; return Object.fromEntries(Object.entries(out).sort()) }
  const teenLinks = async () => {
    const out = {}, names = await links(db, mum)
    for (const n of names) out[await val(db, "SELECT child_id FROM public.guardian_links WHERE id = '" + n.link_id + "'")] = n.other_name
    return out
  }
  const both = await shown()
  eq(tag + 'guardian of two: a name on each row, none on their own win', both, { [kid]: 'Deniz', [kid2]: 'Ada', winner: null })
  const mineNames = await teenLinks()
  eq(tag + 'the same text as guardian_mine, per child', [both[kid], both[kid2]], [mineNames[kid], mineNames[kid2]])
  eq(tag + 'child_name is the last column', Object.keys((await prize(db, mum))[0]).at(-1), 'child_name')
  for (const [who, u] of [['kid', kid], ['kid2', kid2]]) eq(tag + who + ': own row, no name', (await prize(db, u)).map(r => [r.role, r.child_name]), [['child', null]])
  eq(tag + 'adult winner: own row, no name', (await prize(db, grown)).map(r => [r.role, r.child_name]), [['winner', null]])
  eq(tag + 'stranger and guest: no row, so no name', [await prize(db, stranger), await prize(db, GUEST)], [[], []])
  await refused(db, tag + 'signed out', 'anon', 'SELECT * FROM public.get_my_prize()', /permission denied/)

  // names for a blank display name, and for no name at all, stay what guardian_mine says
  for (const [patch, want] of [["display_name = '   ', full_name = 'Mina Family'", 'Mina'], ['display_name = NULL, full_name = NULL', '']]) {
    await set(db, kid2, patch)
    eq(tag + 'fallback ' + JSON.stringify(want), [(await shown())[kid2], (await teenLinks())[kid2]], [want, want])
  }
  await set(db, kid2, "full_name = 'Ada Family'")

  await rows(db, "UPDATE public.guardian_links SET ended_at = now() WHERE child_id = '" + kid + "'")
  eq(tag + 'ended link: that child is gone, the other still named', await shown(), { [kid2]: 'Ada', winner: null })
  await rows(db, "UPDATE public.guardian_links SET ended_at = NULL WHERE child_id = '" + kid + "'")
  eq(tag + 'ended link put back (control)', (await shown())[kid], 'Deniz')

  for (const [why, breakIt, heal] of [
    ['banned', "ugc_banned_until = '2030-01-01'", 'ugc_banned_until = NULL'],
    ['a birth date under 18', "date_of_birth = '2012-01-01'", "date_of_birth = '1990-01-01'"],
    ['an age flag', null, null]]) {
    breakIt ? await set(db, mum, breakIt) : await rows(db, "INSERT INTO public.draw_age_flags (user_id, flagged_at) VALUES ('" + mum + "', now())")
    const got = await prize(db, mum)
    eq(tag + 'guardian with ' + why + ': no guardian row, no child name', [got.filter(r => r.role === 'guardian'), got.map(r => r.child_name).filter(x => x !== null)], [[], []])
    if (heal) await set(db, mum, heal)
    await rows(db, 'DELETE FROM public.draw_age_flags')
    eq(tag + why + ' lifted (control)', await shown(), { [kid]: 'Deniz', [kid2]: 'Ada', winner: null })
  }
}

// testers mode, a listed guardian: on a real open prize (the winner not listed) and on a test win
for (const test of [false, true]) {
  const tag = '1 testers, ' + (test ? 'test win: ' : 'real prize: ')
  const { db, mum, kid } = await world({ test })
  if (!test) { await tester(db, mum); await setMode(db, 'testers') }
  const named = async u => (await prize(db, u)).map(r => [r.role, r.child_name])
  eq(tag + 'the guardian is given the name', await named(mum), [['guardian', 'Deniz']])
  eq(tag + 'own row, no name', await named(kid), [['child', null]])
}

// ── 2. age notes: was the draw on ───────────────────────────────────────────
const col = async (db, u) => (await rows(db, "SELECT off_flagged_draw_on v FROM public.draw_age_flags WHERE user_id = '" + u + "'")).map(r => r.v)
const listed = async (db, u) => { const e = (await val(db, 'SELECT public.admin_list_draw_flags()', ADMIN)).find(x => x.user_id === u); return e ? ('draw_on' in e ? e.draw_on : 'no key') : 'not listed' }
const shownAndStored = async (db, u) => [await listed(db, u), ...(await col(db, u))]
const clear = (db, u) => q(db, ADMIN, "SELECT public.admin_clear_draw_flag('" + u + "')")
const again = async (db, u) => { await born(db, u, TEEN); await born(db, u, ADULT) }
{
  const { db, kid, mum } = await world()
  const onMark = await teen(db, 30), offMark = await teen(db, 31), mixed = await teen(db, 32), both = await teen(db, 33)
  const toOff = await teen(db, 34), toOn = await teen(db, 35), cleared = await teen(db, 36), swept = await teen(db, 37)
  await born(db, onMark, ADULT); await born(db, both, ADULT); await born(db, cleared, ADULT); await born(db, swept, ADULT)
  await setMode(db, 'off')
  await born(db, offMark, ADULT)
  await again(db, both); await again(db, cleared); await again(db, swept)
  await born(db, toOn, ADULT)
  await born(db, mixed, null); await born(db, toOff, null); await born(db, toOn, TEEN); await born(db, toOn, null)
  eq('2: before it turns mixed, the off note says off', await col(db, toOn), [false])
  await setMode(db, 'on', W)
  await born(db, mixed, ADULT); await born(db, toOff, ADULT); await born(db, toOn, ADULT)
  await setMode(db, 'off')

  eq('2: marked with the draw on: true, column empty', await shownAndStored(db, onMark), [true, null])
  eq('2: marked while off: false', await shownAndStored(db, offMark), [false, false])
  eq('2: removed while off, 18+ with the draw on: true', await shownAndStored(db, mixed), [true, true])
  eq('2: both marks in one row: the draw-on one is shown, true', await shownAndStored(db, both), [true, false])
  eq('2: an off note follows the latest write (on to off, control first)', await col(db, toOff), [true])
  await again(db, toOff)
  eq('2: an off note follows the latest write: now false', await shownAndStored(db, toOff), [false, false])
  eq('2: an off note follows the latest write (off to on)', await shownAndStored(db, toOn), [true, true])

  await refused(db, '2: the list, signed out', 'anon', 'SELECT public.admin_list_draw_flags()', /permission denied/)
  for (const who of [kid, mum, offMark, GUEST]) await refused(db, '2: the list, not an admin', who, 'SELECT public.admin_list_draw_flags()', /NOT_ADMIN|ADMIN|not allowed|permission/i)
  ok('2: control, the admin reads the list', (await q(db, ADMIN, 'SELECT public.admin_list_draw_flags()')).ok)
  for (const who of ['anon', 'service', kid, ADMIN, GUEST]) await refused(db, '2: no API role reads the table', who, 'SELECT off_flagged_draw_on FROM public.draw_age_flags', /permission denied/)
  ok('2: control, the owner reads it', (await rows(db, 'SELECT off_flagged_draw_on FROM public.draw_age_flags')).length >= 8)
  eq('2: no column holds a date', await rows(db, "SELECT column_name c, data_type t FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'draw_age_flags' ORDER BY 1"),
    [['cleared_at', 'timestamp with time zone'], ['cleared_by', 'uuid'], ['flagged_at', 'timestamp with time zone'], ['off_flagged_at', 'timestamp with time zone'],
      ['off_flagged_draw_on', 'boolean'], ['off_removed_minor_at', 'timestamp with time zone'], ['removed_minor_at', 'timestamp with time zone'], ['user_id', 'uuid']].map(([c, t]) => ({ c, t })))

  // an admin clears: a row with a draw-on mark, then the same row with only an off mark left
  eq('2: clear, control: the column is filled', await col(db, cleared), [false])
  ok('2: clear', (await clear(db, cleared)).ok)
  eq('2: cleared: column empty', await shownAndStored(db, cleared), ['not listed', null])
  await again(db, cleared)
  eq('2: noted again while off', await shownAndStored(db, cleared), [false, false])
  ok('2: clear the off note', (await clear(db, cleared)).ok)
  eq('2: off note cleared: column empty', await shownAndStored(db, cleared), ['not listed', null])

  await rows(db, 'SELECT private.draw_cleanup(now())')
  eq('2: cleanup with the prize open keeps it', await col(db, swept), [false])
  await rows(db, 'UPDATE public.draw_wins SET used_at = now()')
  await rows(db, 'SELECT private.draw_cleanup(now())')
  eq('2: cleaned up: column empty on the row that stays', await col(db, swept), [null])
  eq('2: cleaned up: no column value left anywhere', await val(db, 'SELECT count(*)::int FROM public.draw_age_flags WHERE off_flagged_draw_on IS NOT NULL'), 0)
}
{
  // notes that exist before the file
  const { db } = await world({ names: false })
  const onMark = await teen(db, 30), offMark = await teen(db, 31), later = await teen(db, 32)
  await born(db, onMark, ADULT)
  await setMode(db, 'off')
  await born(db, offMark, ADULT)
  eq('2 before the file: no draw_on key', await listed(db, offMark), 'no key')
  eq('2: the file applies over existing notes', await apply1353(db), { ok: true, msg: null })
  eq('2: an off note made before the file: unknown', await shownAndStored(db, offMark), [null, null])
  eq('2: a draw-on mark made before the file: true', await shownAndStored(db, onMark), [true, null])
  await born(db, later, ADULT)
  eq('2: control, an off note made after it: false', await shownAndStored(db, later), [false, false])
}

// ── 3. the files ────────────────────────────────────────────────────────────
const FNS = ['private.draw_my_prize(uuid,text,timestamptz)', 'public.get_my_prize(text)', 'private.draw_note_birthdate()', 'private.draw_cleanup(timestamptz)',
  'public.admin_list_draw_flags()', 'public.admin_clear_draw_flag(uuid)']
const snap = async db => ({
  fns: await rows(db, "SELECT p.oid::regprocedure::text f, md5(p.prosrc) m, coalesce((SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a), '-') a, p.proowner::regrole::text o, pg_get_function_result(p.oid) r FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private') ORDER BY 1"),
  cols: await rows(db, "SELECT column_name c FROM information_schema.columns WHERE table_schema='public' AND table_name='draw_age_flags' ORDER BY 1"),
  ledger: (await rows(db, 'SELECT filename f FROM public.schema_migrations_applied ORDER BY 1')).map(r => r.f).filter(f => f !== NAMES_UNDO),
  mode: await rows(db, 'SELECT part, mode FROM public.checkin_part_settings ORDER BY 1'),
})
let VERIFY = read(dir('../verify_schema.sql'))
if (process.env.VERIFY_MUTANT) {
  const [from, to] = JSON.parse(process.env.VERIFY_MUTANT)
  if (!VERIFY.includes(from)) throw new Error('verify mutant anchor not found: ' + from)
  VERIFY = VERIFY.replaceAll(from, () => to)
}
const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error('verify_schema anchor missing: ' + from); return VERIFY.slice(a, b) }
const tokens = async (d, m) => {
  const r = await q(d, 'pg', "SELECT migration, object, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false " + cut('  -- ' + m + '-BEGIN', '  -- ' + m + '-END') + '\n) z')
  return r.ok ? r.rows : [{ object: 'ERROR ' + r.msg, status: false }]
}
const reds = async (d, m) => (await tokens(d, m)).filter(r => r.status !== true).map(r => r.object)
const required = async (d, m) => (await q(d, 'pg', "WITH report(section, migration, object, status) AS (VALUES ('H','" + m + "','x','OK')) " + cut('-- undo-filter:begin', '-- undo-filter:end'))).rows.length
const M53 = NAMES.replace('.sql', ''), M52 = OPEN.replace('.sql', ''), M51 = '20261351_checkin_draw_gaps'
const earlier = async (d, tag) => eq(tag + ': the 20261351 and 20261352 rows stay green', [await reds(d, '1351'), await reds(d, '1352')], [[], []])
{
  const db = await build({ names: false })
  const old = await snap(db)
  await earlier(db, '3 before')
  const before = await tokens(db, '1353')
  ok('3: verify_schema before the file: five rows, all red, no error', before.length === 5 && before.every(r => r.status === false), before)
  eq('3: and required', await required(db, M53), 1)
  eq('3: the undo row is green while pending', await reds(db, '1354'), [])

  const refusesWith = async (name, setup, restore, re) => {
    await db.exec(setup)
    const pre = await snap(db)
    const r = await apply1353(db)
    ok('3: refuses ' + name, !r.ok && re.test(r.msg), r)
    eq('3: ' + name + ': nothing left behind', await snap(db), pre)
    await db.exec(restore)
  }
  for (const sig of FNS) {
    const def = await val(db, "SELECT pg_get_functiondef('" + sig + "'::regprocedure)")
    const foreign = def.replace(/(AS \$\w*\$)/, '$1\n-- someone else\n')
    if (foreign === def) throw new Error('foreign body anchor: ' + sig)
    await refusesWith('a foreign ' + sig.split('(')[0], foreign, def, /REFUSING: .* is not the text/)
  }
  await refusesWith('without 20261352 in the ledger', "DELETE FROM public.schema_migrations_applied WHERE filename = '" + OPEN + "'",
    "INSERT INTO public.schema_migrations_applied (filename) VALUES ('" + OPEN + "')", /20261352_checkin_open_prize\.sql is not recorded/)
  eq('3: still as 20261352 left it', await snap(db), old)
  const early = await applyFile(db, dir(NAMES_UNDO))
  ok('3: the undo refuses before the file', !early.ok && /REFUSING/.test(early.msg), early)
  eq('3: and changes nothing', await snap(db), old)

  eq('3: applies', await apply1353(db), { ok: true, msg: null })
  const up = await snap(db)
  eq('3: verify_schema after: green', await reds(db, '1353'), [])
  await earlier(db, '3 applied')
  eq('3: applies a second time', await apply1353(db), { ok: true, msg: null })
  eq('3: the second apply changes nothing', await snap(db), up)
  eq('3: the draw switch did not move', up.mode, old.mode)
  eq('3: get_my_prize stays signed-in only', await rows(db, "SELECT r, has_function_privilege(r, 'public.get_my_prize(text)', 'EXECUTE') x FROM unnest(ARRAY['anon','authenticated','service_role']) r ORDER BY 1"),
    [{ r: 'anon', x: false }, { r: 'authenticated', x: true }, { r: 'service_role', x: false }])

  const u = await apply1353(db, NAMES_UNDO)
  eq('3: the undo applies', u, { ok: true, msg: null })
  const back = await snap(db)
  for (const k of Object.keys(old)) eq('3: undone, ' + k + ' as before the file', back[k], old[k])
  eq('3: undone: the undo row is green', await reds(db, '1354'), [])
  eq('3: undone: the file rows are not required', await required(db, M53), 0)
  eq('3: undone: the 20261351 and 20261352 rows are', [await required(db, M51), await required(db, M52)], [1, 1])
  await earlier(db, '3 undone')
  await db.exec('BEGIN; ALTER TABLE public.draw_age_flags ADD COLUMN off_flagged_draw_on boolean;')
  eq('3: undone, RED: the column back', (await reds(db, '1354')).length, 1)
  await db.exec('ROLLBACK')
  const u2 = await apply1353(db, NAMES_UNDO)
  ok('3: the undo refuses a second time', !u2.ok && /REFUSING/.test(u2.msg), u2)

  eq('3: applies again after the undo', await apply1353(db), { ok: true, msg: null })
  eq('3: and ends where the first apply did', await snap(db), up)
  eq('3: green again', [await reds(db, '1353'), await reds(db, '1354'), await required(db, M53)], [[], [], 1])

  const old49 = await applyFile(db, dir(UNDO))
  ok('3: the held undo 20261349 still applies after this file', old49.ok, old49)
  eq('3: 20261349: the prize functions are gone', await val(db, "SELECT count(*)::int FROM pg_proc WHERE proname IN ('get_my_prize','draw_my_prize')"), 0)
  eq('3: 20261349: this file is not required, the undo row is green', [await required(db, M53), await reds(db, '1354')], [0, []])
}

// ── 4. the guardian's child limit when the CHILD confirms ───────────────────
for (const mode of ['on', 'off']) for (const over of [false, true]) {
  const tag = '4 ' + mode + (over ? ', at the limit by then: ' : ', one below (control): ')
  const { db, kid, dad } = await world()
  await unlink(db)
  const max = (await limits(db)).max_teens
  let n = 40
  for (let i = 0; i < max - 1; i++) await link(db, await teen(db, n++), dad)
  await setMode(db, mode, mode === 'on' ? W : null)
  eq(tag + 'under the limit when entering the code', (await claim(db, dad, (await make(db, kid)).code)).ok, true)
  if (over) await link(db, await teen(db, n++), dad)
  const got = await confirm(db, kid)
  const made = await val(db, "SELECT count(*)::int FROM public.guardian_links WHERE child_id = '" + kid + "' AND guardian_id = '" + dad + "' AND ended_at IS NULL")
  if (over) eq(tag + 'refused, no link', [got, made], [{ error: 'GUARDIAN_NOT_ELIGIBLE' }, 0])
  else eq(tag + 'linked', [got, made], [{ ok: true, linked: true }, 1])
}

// ── 5. wrong codes with the draw off ────────────────────────────────────────
const offWorld = async () => {
  const w = await world()
  await unlink(w.db)
  await setMode(w.db, 'off')
  const code = (await make(w.db, w.kid)).code
  return { ...w, code, l: await limits(w.db) }
}
const tries = (db, u) => val(db, "SELECT count(*)::int FROM public.guardian_attempts WHERE user_id = '" + u + "'")
const age = (db, by) => rows(db, "UPDATE public.guardian_attempts SET at = at - interval '" + by + "'")
const miss = async (db, a, code, n) => { const out = []; for (let i = 0; i < n; i++) out.push((await claim(db, a, wrong(code))).code); return out }
{
  const { db, dad, code, l } = await offWorld()
  eq('5 hour: every try up to the limit is answered', await miss(db, dad, code, l.wrong_per_hour), Array(l.wrong_per_hour).fill('INVALID'))
  eq('5 hour: then a correct code is refused too', await claim(db, dad, code), TOO_MANY)
  eq('5 hour: a blocked try is not counted', await tries(db, dad), l.wrong_per_hour)
  await age(db, '2 hours')
  eq('5 hour: control, an hour later the correct code works', (await claim(db, dad, code)).ok, true)
}
{
  const { db, dad, code, l } = await offWorld()
  for (let left = l.wrong_per_day; left > 0;) {
    const n = Math.min(left, l.wrong_per_hour - 1)
    eq('5 day: under both limits', await miss(db, dad, code, n), Array(n).fill('INVALID'))
    await age(db, '2 hours')
    left -= n
  }
  eq('5 day: none in the last hour', await val(db, "SELECT count(*)::int FROM public.guardian_attempts WHERE at > now() - interval '1 hour'"), 0)
  eq('5 day: the day limit refuses a correct code', await claim(db, dad, code), TOO_MANY)
  eq('5 day: a blocked try is not counted', await tries(db, dad), l.wrong_per_day)
  await age(db, '24 hours')
  eq('5 day: control, a day later the correct code works', (await claim(db, dad, code)).ok, true)
}
{
  const { db, dad, stranger, code, l } = await offWorld()
  await rows(db, 'INSERT INTO public.guardian_attempts (user_id, at) SELECT gen_random_uuid(), now() FROM generate_series(1, ' + (l.wrong_all_per_hour - 1) + ')')
  const paused = () => val(db, 'SELECT count(*)::int FROM public.guardian_pause WHERE paused_until > now()')
  eq('5 pause: control, not paused yet', await paused(), 0)
  eq('5 pause: the try that reaches the limit', await claim(db, dad, wrong(code)), INVALID)
  eq('5 pause: paused', await paused(), 1)
  eq('5 pause: a correct code from someone with no wrong try is refused', await claim(db, stranger, code), TOO_MANY)
  eq('5 pause: nothing counted for them', await tries(db, stranger), 0)
  eq('5 pause: the admin is told once', (await rows(db, "SELECT body FROM public.notifications WHERE user_id = '" + ADMIN + "'")).filter(r => /paused/.test(r.body)).length, 1)
  await rows(db, "UPDATE public.guardian_pause SET paused_until = now() - interval '1 second'")
  eq('5 pause: after it the correct code works', (await claim(db, stranger, code)).ok, true)
}

done()
