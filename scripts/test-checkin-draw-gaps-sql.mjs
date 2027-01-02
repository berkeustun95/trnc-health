// 20261351 (the two weekly-draw gaps and the lock on turning it on) against the PGlite harness (PostgreSQL 18; prod is 17.6).
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-checkin-draw-gaps-sql.mjs
// NOT evidence of: PostgREST, the app, or two concurrent sessions. Every person, place and prize is made up.
// Red first: GAPS_MUTANT='["from","to"]' runs it against a broken copy of the migration.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { build, q, rows, one, val, ok, eq, done, refused, person, setMode, join, week, visit, link, applyFile, dir, read,
  ADMIN, GUEST, FWD, UNDO, GAPS } from './lib/checkin-draw-fixture.mjs'
import { problems } from './check-draw-on-order.mjs'

const W = '2027-01-04', MON = '2027-01-11 08:00+00', TEEN = '2012-05-05'
const jv = async (db, who, sql) => { const r = await q(db, who, 'SELECT ' + sql + ' AS v'); return r.ok ? r.rows[0].v : { error: r.msg } }
const make = (db, t) => jv(db, t, 'public.create_guardian_code()')
const claim = (db, a, c) => jv(db, a, "public.claim_guardian_code('" + c + "', '2026-12-30')")
const confirm = (db, t) => jv(db, t, 'public.confirm_guardian(true)')
const relink = async (db, kid, adult) => { const c = await make(db, kid); await claim(db, adult, c.code); return confirm(db, kid) }
const links = async (db, u) => (await q(db, u, 'SELECT * FROM public.get_my_guardian_links()')).rows.map(r => [r.kind, r.other_name])
const prize = async (db, u) => (await q(db, u, 'SELECT * FROM public.get_my_prize()')).rows
const brief = async (db, u) => (await prize(db, u)).map(r => [r.role, r.code, r.guardian_ready])
const adminWinner = async db => (await val(db, 'SELECT public.admin_list_prize_weeks()', ADMIN)).find(x => x.week_start === W).winner
const missing = async db => (await adminWinner(db)).guardian_missing
const end = (db, u, id) => q(db, u, 'SELECT public.end_guardian_link(' + (id ? "'" + id + "'" : '') + ')')
const linkId = async (db, u) => (await q(db, u, 'SELECT link_id FROM public.get_my_guardian_links()')).rows[0]?.link_id
const tester = (db, ...us) => rows(db, 'INSERT INTO public.checkin_testers (user_id, added_by) VALUES ' + us.map(u => "('" + u + "','" + ADMIN + "')").join(','))
const untester = (db, u) => rows(db, "DELETE FROM public.checkin_testers WHERE user_id = '" + u + "'")
const exists = (db, sig) => val(db, "SELECT to_regprocedure('" + sig + "') IS NOT NULL")

// a teen with a guardian wins the week; the code is open for a day
async function world({ gaps = true, mode = 'on' } = {}) {
  const db = await build({ gaps })
  const test = mode === 'testers'
  await setMode(db, mode, test ? null : W)
  const mum = await person(db, 1, { name: 'Selin' }), kid = await person(db, 2, { dob: TEEN, name: 'Deniz' })
  const dad = await person(db, 3, { name: 'Kerem' }), stranger = await person(db, 4)
  if (test) await tester(db, mum, kid, dad)
  await join(db, kid)
  await link(db, kid, mum)
  await week(db, W, test)
  await visit(db, kid, '2027-01-04')
  eq('world: drawn', await val(db, "SELECT private.run_weekly_draw('" + W + "', " + test + ", '" + MON + "')"), 'drawn')
  await rows(db, "UPDATE public.draw_wins SET expires_at = now() + interval '1 day'")
  const code = await val(db, 'SELECT code FROM public.draw_wins')
  return { db, mum, kid, dad, stranger, code }
}

// ── 1. the guardian is gone while the prize is open ─────────────────────────
{
  const { db, mum, kid, dad, stranger, code } = await world()
  eq('1: control, the teen', await brief(db, kid), [['child', null, true]])
  eq('1: control, the guardian', await brief(db, mum), [['guardian', code, null]])
  eq('1: control, admin', await missing(db), false)
  eq('1: stranger, guest', [await prize(db, stranger), await prize(db, GUEST)], [[], []])
  await refused(db, '1: anon', 'anon', 'SELECT * FROM public.get_my_prize()', /permission denied/)
  for (const fn of ["private.draw_guardian_ready('" + kid + "', now())", "private.draw_my_prize('" + mum + "', NULL, now())"])
    for (const who of [kid, mum, 'anon', 'service']) await refused(db, '1: no client runs ' + fn.split('(')[0], who, 'SELECT ' + fn, /permission denied/)

  const gone = async name => {
    eq('1: ' + name + ': the teen is told, with no code', await brief(db, kid), [['child', null, false]])
    eq('1: ' + name + ': admin sees it', await missing(db), true)
    eq('1: ' + name + ': the old guardian gets no row', await prize(db, mum), [])
  }
  const back = async name => {
    eq('1: ' + name + ' undone: ready again', await brief(db, kid), [['child', null, true]])
    eq('1: ' + name + ' undone: admin', await missing(db), false)
  }
  const set = patch => rows(db, 'UPDATE public.profiles SET ' + patch + " WHERE id = '" + mum + "'")
  await set("ugc_banned_until = '2030-01-01'"); await gone('banned'); await set('ugc_banned_until = NULL'); await back('banned')
  await set("date_of_birth = '2012-01-01'"); await gone('birth date makes them a child'); await set("date_of_birth = '1990-01-01'")
  await rows(db, 'DELETE FROM public.draw_age_flags'); await back('birth date')
  await rows(db, "INSERT INTO public.draw_age_flags (user_id, flagged_at) VALUES ('" + mum + "', now())"); await gone('age flag')
  await rows(db, 'DELETE FROM public.draw_age_flags'); await back('age flag')

  // nothing about the code moved while the guardian was gone
  const win = () => one(db, 'SELECT code, expires_at::text e, seen_at, guardian_seen_at, used_at FROM public.draw_wins')
  const before = await win()

  ok('1: the guardian ends the link', (await end(db, mum, await linkId(db, mum))).ok)
  await gone('ended by the guardian')
  ok('1: a new guardian through the real functions', (await relink(db, kid, dad)).linked === true)
  eq('1: the new guardian sees the same code', await brief(db, dad), [['guardian', code, null]])
  eq('1: the old one still gets nothing', await prize(db, mum), [])
  eq('1: the teen', await brief(db, kid), [['child', null, true]])
  eq('1: admin', await missing(db), false)
  ok('1: the teen ends it', (await end(db, kid)).ok)
  eq('1: ended by the teen: told', await brief(db, kid), [['child', null, false]])
  eq('1: ended by the teen: admin', await missing(db), true)
  eq('1: and the new guardian gets no row', await prize(db, dad), [])
  eq('1: code and dates unchanged', await win(), before)

  const w = await adminWinner(db)
  eq('1: the admin winner keys', Object.keys(w).sort(), ['banned', 'code_state', 'expires_at', 'family_warning', 'guardian_missing', 'has_guardian', 'name', 'needs_guardian', 'used_at'])
  ok('1: no code, e-mail or guardian name for the admin', !JSON.stringify(w).includes(code) && !/@|Selin|Kerem/.test(JSON.stringify(w)), w)
  for (const [state, patch, undo] of [['used', 'used_at = now()', 'used_at = NULL'], ['cancelled', 'cancelled_at = now()', 'cancelled_at = NULL'],
    ['expired', "expires_at = now() - interval '1 second'", "expires_at = now() + interval '1 day'"]]) {
    await rows(db, 'UPDATE public.draw_wins SET ' + patch)
    eq('1: ' + state + ': not missing', [(await adminWinner(db)).code_state, await missing(db)], [state, false])
    await rows(db, 'UPDATE public.draw_wins SET ' + undo)
    eq('1: ' + state + ' undone (control)', await missing(db), true)
  }

  // every read the teen has, searched for the code
  const fns = await rows(db, "SELECT p.proname, pg_get_function_identity_arguments(p.oid) a FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND p.proname ~ '^(get|admin_list)_' AND p.proname ~ '(draw|prize|guardian|checkin)'")
  let n = 0
  for (const f of fns) {
    const r = await q(db, kid, 'SELECT * FROM public.' + f.proname + '()')
    n++
    ok('1: ' + f.proname + ' gives the teen no code', !JSON.stringify(r).includes(code), r)
  }
  ok('1: the search covered the reads', n >= 4, n)
  await relink(db, kid, dad)
  ok('1: a new guardian deletes the account', (await q(db, dad, 'SELECT public.delete_own_account()')).ok)
  eq('1: account deleted: told', await brief(db, kid), [['child', null, false]])
  eq('1: account deleted: admin', await missing(db), true)
}

// ── 1b. an adult winner has no such flag ────────────────────────────────────
{
  const db = await build()
  await setMode(db, 'on', W)
  const a = await person(db, 1); await join(db, a); await week(db, W); await visit(db, a, W)
  await val(db, "SELECT private.run_weekly_draw('" + W + "', false, '" + MON + "')")
  await rows(db, "UPDATE public.draw_wins SET expires_at = now() + interval '1 day'")
  eq('1b: winner', (await prize(db, a)).map(r => [r.role, !!r.code, r.guardian_ready]), [['winner', true, null]])
  eq('1b: admin', await missing(db), false)
  eq('1b: columns, in order', Object.keys((await prize(db, a))[0]), ['week_id', 'role', 'prize', 'partner_name', 'award_on', 'code', 'expires_at', 'state', 'seen', 'guardian_ready', 'child_name'])
}

// ── 2. testers mode: both gaps, on the old definitions and then closed ──────
for (const gaps of [false, true]) {
  const tag = gaps ? '2 fixed' : '2 OLD (gap shown)'
  const { db, mum, kid, code } = await world({ gaps, mode: 'testers' })
  const both = [[['guardian', 'Selin']], [['teen', 'Deniz']]]
  eq(tag + ': control, links', [await links(db, kid), await links(db, mum)], both)
  eq(tag + ': control, guardian has the code', (await prize(db, mum)).map(r => r.code), [code])

  // the guardian is taken off the testers list, the teen stays
  await untester(db, mum)
  eq(tag + ': guardian off the list: cannot see the prize', await prize(db, mum), [])
  eq(tag + ': guardian off the list: the teen still sees the win', (await prize(db, kid)).map(r => r.role), ['child'])
  eq(tag + ': guardian off the list: what the teen is told', (await prize(db, kid))[0].guardian_ready, gaps ? false : undefined)
  eq(tag + ': guardian off the list: what the admin is told', [(await adminWinner(db)).has_guardian, await missing(db)], [true, gaps ? true : undefined])
  eq(tag + ': guardian off the list: the removed one and the link', await links(db, mum), gaps ? [['teen', 'Deniz']] : [])
  await tester(db, mum)
  eq(tag + ': back on the list', (await prize(db, kid))[0].guardian_ready, gaps ? true : undefined)

  // the teen is taken off the list
  await untester(db, kid)
  eq(tag + ': teen off the list: no prize row', await prize(db, kid), [])
  eq(tag + ': teen off the list: links', [await links(db, kid), await links(db, mum)], gaps ? both : [[], both[1]])
  await tester(db, kid)

  // the draw set back to off
  await setMode(db, 'off')
  eq(tag + ': draw off again: links', [await links(db, kid), await links(db, mum)], gaps ? both : [[], []])
  eq(tag + ': draw off again: no prize rows', [await prize(db, kid), await prize(db, mum)], [[], []])
}

// ── 3. draw off: seen and ended from both sides, nothing new started ────────
for (const who of ['teen', 'guardian']) {
  const db = await build()
  await setMode(db, 'on', W)
  const mum = await person(db, 1, { name: 'Selin' }), kid = await person(db, 2, { dob: TEEN, name: 'Deniz' }), stranger = await person(db, 3)
  const kid2 = await person(db, 4, { dob: TEEN, name: 'Ada' }), kid3 = await person(db, 5, { dob: TEEN }), mum2 = await person(db, 6, { name: 'Elif' })
  await link(db, kid, mum)
  const waiting = await make(db, kid2); await claim(db, mum2, waiting.code)
  const open = await make(db, kid3)
  eq('3: control, invites while on', [(await links(db, kid2)).map(r => r[0]), (await links(db, mum2)).map(r => r[0]), (await links(db, kid3)).map(r => r[0])], [['waiting'], ['claimed'], ['code']])
  await setMode(db, 'off')
  eq('3: both see the link', [await links(db, kid), await links(db, mum)], [[['guardian', 'Selin']], [['teen', 'Deniz']]])
  eq('3: invites hidden', [await links(db, kid2), await links(db, mum2), await links(db, kid3)], [[], [], []])
  eq('3: stranger and guest see nothing', [await links(db, stranger), await links(db, GUEST)], [[], []])
  eq('3: no caller, nothing', await rows(db, 'SELECT * FROM private.guardian_mine(NULL, now())'), [])
  await refused(db, '3: anon', 'anon', 'SELECT * FROM public.get_my_guardian_links()', /permission denied/)
  await refused(db, '3: create refused', kid3, 'SELECT public.create_guardian_code()', /PART_OFF/)
  // since 20261352 a claim while off raises nothing: it answers like an unknown code, so it cannot tell that a code exists
  eq('3: claim refused', await claim(db, stranger, open.code), { ok: false, code: 'INVALID' })
  await refused(db, '3: confirm refused', kid2, 'SELECT public.confirm_guardian(true)', /PART_OFF/)
  const id = await linkId(db, mum)
  await refused(db, '3: a stranger cannot end it', stranger, "SELECT public.end_guardian_link('" + id + "')", /NOT_LINKED/)
  ok('3: the ' + who + ' ends it', (await end(db, who === 'teen' ? kid : mum, who === 'teen' ? null : id)).ok)
  eq('3: gone for both, ended by the ' + who, [await links(db, kid), await links(db, mum)], [[], []])
}

// ── 4. the lock on turning the draw on ──────────────────────────────────────
const OLD = read(dir(FWD))
const oldFn = name => {
  const a = OLD.indexOf('CREATE OR REPLACE FUNCTION ' + name + '('), c = OLD.indexOf('$fn$', OLD.indexOf('$fn$', a) + 4)
  if (a < 0 || c < 0) throw new Error(name)
  return OLD.slice(a, OLD.indexOf(';', c) + 1)
}
const UPD = "UPDATE public.checkin_part_settings SET mode = 'on' WHERE part = 'draw'"
const WAYS = [['UPDATE', UPD],
  ['upsert', "INSERT INTO public.checkin_part_settings (part, mode) VALUES ('draw','on') ON CONFLICT (part) DO UPDATE SET mode = excluded.mode"],
  ['INSERT', "DELETE FROM public.checkin_part_settings WHERE part = 'draw'; INSERT INTO public.checkin_part_settings (part, mode) VALUES ('draw','on')"]]
// run inside the open transaction and always put it back
const attempt = async (db, sql) => {
  await db.exec('SAVEPOINT a')
  let msg = null
  try { await db.exec(sql) } catch (e) { msg = String(e.message).split('\n')[0] }
  await db.exec('ROLLBACK TO SAVEPOINT a; RELEASE SAVEPOINT a')
  return msg
}
{
  const before = await build({ gaps: false })
  await before.exec('BEGIN')
  for (const [n, sql] of WAYS) eq('4 before the file, ' + n + ' is ACCEPTED (the red)', await attempt(before, sql), null)
  await before.exec('ROLLBACK')

  const db = await build()
  await db.exec('BEGIN')
  for (const [n, sql] of WAYS) eq('4: everything in place, ' + n + ' accepted', await attempt(db, sql), null)
  await db.exec('ROLLBACK')

  const withOld = name => 'DROP FUNCTION ' + name + '; SET LOCAL check_function_bodies = off; '
  for (const [piece, breakIt, names] of [
    ['old draw_my_prize', withOld('private.draw_my_prize(uuid,text,timestamptz)') + oldFn('private.draw_my_prize'), /inside private\.draw_my_prize/],
    ['old get_my_prize', withOld('public.get_my_prize(text)') + oldFn('public.get_my_prize'), /answer of public\.get_my_prize/],
    ['old admin list', oldFn('public.admin_list_prize_weeks'), /inside public\.admin_list_prize_weeks/],
    ['old guardian_mine', oldFn('private.guardian_mine'), /private\.guardian_mine/],
    ['the call only in a comment', "CREATE OR REPLACE FUNCTION public.admin_list_prize_weeks() RETURNS jsonb LANGUAGE plpgsql AS $f$ BEGIN\n -- private.draw_guardian_ready(x)\n RETURN NULL; END $f$", /inside public\.admin_list_prize_weeks/],
    ['no ledger row', "DELETE FROM public.schema_migrations_applied WHERE filename = '" + GAPS + "'", /ledger row/],
    ['helper dropped', 'DROP FUNCTION private.draw_guardian_ready(uuid,timestamptz)', /private\.draw_guardian_ready/]]) {
    await db.exec('BEGIN')
    eq('4 ' + piece + ': control, accepted before the break', await attempt(db, UPD), null)
    await db.exec(breakIt)
    for (const [n, sql] of WAYS) { const m = await attempt(db, sql); ok('4 ' + piece + ': ' + n + ' refused', /DRAW_ON_BLOCKED/.test(m) && names.test(m), m) }
    for (const mode of ['off', 'testers']) eq('4 ' + piece + ': ' + mode + ' still works', await attempt(db, UPD.replace("'on'", "'" + mode + "'")), null)
    eq('4 ' + piece + ': another part is not its business', await attempt(db, "UPDATE public.checkin_part_settings SET mode = 'on' WHERE part = 'questions'"), null)
    await db.exec('SET LOCAL session_replication_role = replica')
    ok('4 ' + piece + ': refused under replica too', /DRAW_ON_BLOCKED/.test(await attempt(db, UPD)))
    await db.exec('ROLLBACK')
  }
  // a later rewrite that keeps the pieces passes: no checksum lock
  await db.exec('BEGIN')
  await db.exec((await val(db, "SELECT pg_get_functiondef('private.guardian_mine(uuid,timestamptz)'::regprocedure)")).replace('WITH n AS', '-- later edit\n  WITH n AS'))
  eq('4: a later edit that keeps the rule is accepted', await attempt(db, UPD), null)
  await db.exec('ROLLBACK')
  eq('4: the draw is still off', await val(db, "SELECT mode FROM public.checkin_part_settings WHERE part = 'draw'"), 'off')
}

// ── 5. the file itself ──────────────────────────────────────────────────────
const snap = async db => ({
  fns: await rows(db, "SELECT p.oid::regprocedure::text f, md5(p.prosrc) m, coalesce(p.proacl::text,'-') a, pg_get_function_result(p.oid) r FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private') ORDER BY 1"),
  trg: await rows(db, 'SELECT tgrelid::regclass::text t, tgname, tgenabled FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1,2'),
  mode: await rows(db, 'SELECT part, mode FROM public.checkin_part_settings ORDER BY 1'),
})
{
  const db = await build({ gaps: false })
  const old = await snap(db)
  const refusesWith = async (name, setup, restore, re) => {
    await db.exec(setup)
    const pre = await snap(db)
    const r = await applyFile(db, dir(GAPS))
    ok('5: refuses ' + name, !r.ok && re.test(r.msg), r)
    eq('5: ' + name + ': nothing left behind', await snap(db), pre)
    await db.exec(restore)
  }
  for (const sig of ['public.draw_notify(uuid,text,text)', 'private.draw_my_prize(uuid,text,timestamptz)', 'public.admin_list_prize_weeks()', 'private.guardian_mine(uuid,timestamptz)']) {
    const def = await val(db, "SELECT pg_get_functiondef('" + sig + "'::regprocedure)")
    const foreign = def.replace(/(AS \$\w*\$)/, '$1\n-- someone else\n')
    if (foreign === def) throw new Error('foreign body anchor: ' + sig)
    await refusesWith('a foreign ' + sig.split('(')[0], foreign, def, /REFUSING: .* is not the text/)
  }
  await refusesWith('an existing helper with another body', "CREATE FUNCTION private.draw_guardian_ready(uuid, timestamptz) RETURNS boolean LANGUAGE sql AS 'SELECT true'",
    'DROP FUNCTION private.draw_guardian_ready(uuid, timestamptz)', /already exists with another body/)
  await refusesWith('without 20261342 in the ledger', "DELETE FROM public.schema_migrations_applied WHERE filename = '" + FWD + "'",
    "INSERT INTO public.schema_migrations_applied (filename) VALUES ('" + FWD + "')", /20261342_checkin_draw\.sql is not recorded/)
  eq('5: still as 20261342 left it', await snap(db), old)

  ok('5: applies', (await applyFile(db, dir(GAPS))).ok)
  const up = await snap(db)
  eq('5: the draw switch did not move', up.mode, old.mode)
  eq('5: exactly two new functions and one trigger', [up.fns.length - old.fns.length, up.trg.length - old.trg.length], [2, 1])
  const again = await applyFile(db, dir(GAPS))
  ok('5: applies a second time', again.ok, again)
  eq('5: the second apply changes nothing', await snap(db), up)

  const re = await applyFile(db, dir(FWD))
  ok('5: 20261342 run again on top fails', !re.ok && /return type/.test(re.msg), re)
  eq('5: and changes nothing', await snap(db), up)

  const u = await applyFile(db, dir(UNDO))
  ok('5: the held undo 20261349 still applies', u.ok, u)
  eq('5: it leaves the two new functions and the trigger', [await exists(db, 'private.draw_guardian_ready(uuid,timestamptz)'), await exists(db, 'private.draw_on_guard()'),
    await val(db, "SELECT count(*)::int FROM pg_trigger WHERE tgname = 'checkin_draw_on_guard'")], [true, true, 1])
  eq('5: and the ledger row of this file', await val(db, "SELECT count(*)::int FROM public.schema_migrations_applied WHERE filename = '" + GAPS + "'"), 1)
  await refused(db, '5: undone: on is refused', 'pg', UPD, /DRAW_ON_BLOCKED/)
  ok('5: undone: off and testers work', (await q(db, 'pg', UPD.replace("'on'", "'testers'"))).ok && (await q(db, 'pg', UPD.replace("'on'", "'off'"))).ok)
  ok('5: 20261342 applies again', (await applyFile(db, dir(FWD))).ok)
  await refused(db, '5: with the old definitions back, on is refused', 'pg', UPD, /DRAW_ON_BLOCKED/)
  const re2 = await applyFile(db, dir(GAPS))
  ok('5: this file runs again after that', re2.ok, re2)
  eq('5: and ends where the first apply did', await snap(db), up)

  ok('5: undo again', (await applyFile(db, dir(UNDO))).ok)
  const u50 = await applyFile(db, dir('20261350_undo_checkin_parts.sql'))
  ok('5: then the held undo 20261350', u50.ok, u50)
  eq('5: the trigger goes with the table, the function stays', [await val(db, "SELECT count(*)::int FROM pg_trigger WHERE tgname = 'checkin_draw_on_guard'"), await exists(db, 'private.draw_on_guard()')], [0, true])
}

// ── 6. push texts ───────────────────────────────────────────────────────────
// copied from the agreed table; title is absent where only the body changes
const NEW = {
  "German/win_child": {"body":"Du hast die wöchentliche Verlosung gewonnen. Den Gewinncode hat deine erziehungsberechtigte Person."},
  "French/win_child": {"body":"Tu as gagné le tirage hebdomadaire. C'est ton responsable légal qui a le code du lot."},
  "Persian/win_child": {"body":"تو برنده قرعه‌کشی هفتگی شدی. کد جایزه پیش ولی توست."},
  "German/win_guardian": {"body":"Das mit dir verknüpfte Konto hat gewonnen. Öffne ADA, um den Gewinncode zu sehen."},
  "French/win_guardian": {"body":"L'adolescent dont vous êtes le responsable légal a gagné le tirage. Ouvrez ADA pour voir le code."},
  "Persian/win_guardian": {"body":"نوجوانی که ولی او هستید برنده قرعه‌کشی شد. برای دیدن کد جایزه ADA را باز کنید."},
  "German/guardian_request": {"title":"Anfrage: Erziehungsberechtigung","body":"Jemand möchte als erziehungsberechtigt mit dir verknüpft werden. Öffne ADA und sag Ja oder Nein."},
  "French/guardian_request": {"title":"Demande de responsable légal","body":"Quelqu'un veut être ton responsable légal. Ouvre ADA pour dire oui ou non."},
  "Persian/guardian_request": {"title":"درخواست ولی","body":"یک نفر می‌خواهد ولی تو باشد. برای پاسخ، ADA را باز کن."},
  "German/guardian_ended": {"title":"Verknüpfung beendet","body":"Deine Verknüpfung (Erziehungsberechtigte) wurde beendet."},
  "French/guardian_ended": {"title":"Lien avec le responsable légal terminé","body":"Le lien avec le responsable légal a pris fin."},
  "Persian/guardian_ended": {"title":"پیوند ولی پایان یافت","body":"پیوند ولی شما پایان یافت."},
}
{
  const LANGS = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']
  const KINDS = ['win_adult', 'win_child', 'win_guardian', 'guardian_request', 'guardian_ended']
  const all = async gaps => {
    const db = await build({ gaps })
    const out = {}
    let n = 20
    for (const lang of LANGS) {
      const u = await person(db, n++, { lang })
      for (const k of KINDS) {
        await rows(db, "DELETE FROM public.notifications WHERE user_id = '" + u + "'")
        await rows(db, "SELECT public.draw_notify('" + u + "', '" + k + "')")
        const got = await rows(db, "SELECT type, title, body FROM public.notifications WHERE user_id = '" + u + "'")
        eq('6: one notice ' + lang + ' ' + k, got.length, 1)
        out[lang + '/' + k] = got[0]
      }
    }
    eq('6: still one public function that writes notifications here', await val(db, "SELECT count(*)::int FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname ~ '(draw|prize|guardian)' AND p.prosrc ~* 'insert\\s+into\\s+(public\\.)?notifications\\M'"), 1)
    return out
  }
  const old = await all(false), now = await all(true)
  let changed = 0
  for (const key of Object.keys(old)) {
    const want = NEW[key] ? { ...old[key], title: NEW[key].title ?? old[key].title, body: NEW[key].body } : old[key]
    eq('6: ' + key, now[key], want)
    if (JSON.stringify(now[key]) !== JSON.stringify(old[key])) changed++
  }
  eq('6: exactly the agreed rows changed', [changed, Object.keys(NEW).length], [12, 12])
  ok('6: the Persian text keeps its zero-width joiner', now['Persian/win_child'].body.includes('\u200c'))
}

// ── 7. verify_schema.sql ────────────────────────────────────────────────────
{
  const VERIFY = read(dir('../verify_schema.sql'))
  const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error('verify_schema anchor missing: ' + from); return VERIFY.slice(a, b) }
  const TOK = cut('  -- 1351-BEGIN', '  -- 1351-END')
  const FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
  const tokens = async d => { const r = await q(d, 'pg', "SELECT migration, object, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false " + TOK + '\n) z'); return r.ok ? r.rows : [{ object: 'ERROR ' + r.msg, status: false }] }
  const red = async d => (await tokens(d)).filter(r => r.status !== true).length
  const kept = async d => (await q(d, 'pg', "WITH report(section, migration, object, status) AS (VALUES ('H','20261351_checkin_draw_gaps','x','OK')) " + FILTER)).rows.length
  const d = await build({ gaps: false })
  const before = await tokens(d)
  ok('7 before apply: no error, all red', before.length === 5 && before.every(r => r.status === false), before)
  eq('7 before apply: the rows are required', await kept(d), 1)
  ok('7: applies', (await applyFile(d, dir(GAPS))).ok)
  eq('7 applied: all green', await red(d), 0)
  for (const [name, breakIt, heal] of [
    ['the trigger not ALWAYS', 'ALTER TABLE public.checkin_part_settings ENABLE TRIGGER checkin_draw_on_guard', 'ALTER TABLE public.checkin_part_settings ENABLE ALWAYS TRIGGER checkin_draw_on_guard'],
    ['a client grant on the helper', 'GRANT EXECUTE ON FUNCTION private.draw_guardian_ready(uuid,timestamptz) TO authenticated', 'REVOKE EXECUTE ON FUNCTION private.draw_guardian_ready(uuid,timestamptz) FROM authenticated'],
    ['anon on get_my_prize', 'GRANT EXECUTE ON FUNCTION public.get_my_prize(text) TO anon', 'REVOKE EXECUTE ON FUNCTION public.get_my_prize(text) FROM anon']]) {
    await rows(d, breakIt)
    eq('7 RED: ' + name, await red(d), 1)
    await rows(d, heal)
  }
  await d.exec(oldFn('private.guardian_mine'))
  eq('7 RED: the old guardian_mine', await red(d), 1)
  ok('7: undo 20261349', (await applyFile(d, dir(UNDO))).ok)
  eq('7 undone: the rows are not required', await kept(d), 0)
  ok('7: 20261342 again', (await applyFile(d, dir(FWD))).ok)
  eq('7 re-applied without this file: required again', await kept(d), 1)
  ok('7: and red', await red(d) > 0)
}

// ── 8. the repo check ───────────────────────────────────────────────────────
{
  eq('8: the real folder is clean', problems(), [])
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./check-draw-on-order.mjs', import.meta.url)), '--selftest'], { encoding: 'utf8' })
  ok('8: its self-test (red on a lower number, a missing fix file, no WHERE, INSERT form)', r.status === 0, r.stdout)
  console.log('   check-draw-on-order --selftest: ' + r.stdout.trim().split('\n').at(-1))
}

done()
