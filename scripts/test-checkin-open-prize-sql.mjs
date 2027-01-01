// 20261352 (an open prize stays visible, and its winner under 18 can still add a guardian, while the draw is off) against the PGlite harness
// (PostgreSQL 18; prod is 17.6).
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-checkin-open-prize-sql.mjs
// NOT evidence of: PostgREST, the app, or two concurrent sessions. Every person, place and prize is made up.
// Red first: NO_OPEN=1 leaves the migration out; OPEN_MUTANT='["from","to"]' runs a broken copy.
import { existsSync } from 'node:fs'
import { t, dateLocale, localDigits } from '../constants/i18n.js'
import { build, q, rows, one, val, ok, eq, done, refused, person, setMode, join, week, visit, link, applyFile, dir, read,
  ADMIN, GUEST, FWD, UNDO, GAPS, OPEN } from './lib/checkin-draw-fixture.mjs'

const W = '2027-01-04', W2 = '2027-01-11', MON = '2027-01-11 08:00+00', MON2 = '2027-01-18 08:00+00', TEEN = '2012-05-05', ADULT = '1990-01-01'
const INVALID = { ok: false, code: 'INVALID' }, OFF = { error: 'PART_OFF' }
const jv = async (db, who, sql) => { const r = await q(db, who, 'SELECT ' + sql + ' AS v'); return r.ok ? r.rows[0].v : { error: r.msg } }
const make = (db, t) => jv(db, t, 'public.create_guardian_code()')
const claim = (db, a, c) => jv(db, a, "public.claim_guardian_code('" + c + "', '2026-12-30')")
const confirm = (db, t, yes = true) => jv(db, t, 'public.confirm_guardian(' + yes + ')')
const mine = async (db, u) => (await q(db, u, 'SELECT * FROM public.get_my_guardian_links()')).rows
const kinds = async (db, u) => (await mine(db, u)).map(r => [r.kind, r.other_name])
const prize = async (db, u) => (await q(db, u, 'SELECT * FROM public.get_my_prize()')).rows
const brief = async (db, u) => (await prize(db, u)).map(r => [r.role, r.code, r.guardian_ready])
const winRow = (db, w) => one(db, "SELECT d.week_id FROM public.draw_wins d JOIN public.draw_weeks x ON x.id = d.week_id WHERE x.week_start = '" + w + "'")
const seen = (db, u, id) => jv(db, u, "public.mark_draw_prize_seen('" + id + "')")
const marks = (db, id) => one(db, "SELECT seen_at IS NOT NULL s, guardian_seen_at IS NOT NULL g FROM public.draw_wins WHERE week_id = '" + id + "'")
const notes = async (db, u) => (await rows(db, "SELECT type FROM public.notifications WHERE user_id = '" + u + "' ORDER BY created_at")).map(r => r.type)
const wipe = db => rows(db, 'DELETE FROM public.notifications')
const adminWinner = async (db, w = W) => (await val(db, 'SELECT public.admin_list_prize_weeks()', ADMIN)).find(x => x.week_start === w).winner
const tries = (db, u) => val(db, "SELECT count(*)::int FROM public.guardian_attempts WHERE user_id = '" + u + "'")
const forget = async db => { await rows(db, 'DELETE FROM public.guardian_attempts'); await rows(db, 'DELETE FROM public.guardian_invites') }
const wrong = code => code === '000000' ? '111111' : '000000'
const tester = (db, ...us) => rows(db, 'INSERT INTO public.checkin_testers (user_id, added_by) VALUES ' + us.map(u => "('" + u + "','" + ADMIN + "')").join(','))
const off = db => setMode(db, 'off')

const LATER = "expires_at = now() + interval '1 day'"
// each way a prize stops being open, and how to put it back
const CLOSED = [['used', 'used_at = now()', 'used_at = NULL'],
  ['expired', "expires_at = now() - interval '1 second'", LATER],
  ['cancelled, code still there', 'cancelled_at = now()', 'cancelled_at = NULL'],
  ['no code', 'code = NULL', null]]

// a winner under 18 with a guardian; drawn while on (or testers), the code open for a day, the switch left as it was
async function world({ mode = 'on', open } = {}) {
  const db = await build(open === undefined ? {} : { open })
  const test = mode === 'testers'
  await setMode(db, mode, test ? null : W)
  const mum = await person(db, 1, { name: 'Selin' }), kid = await person(db, 2, { dob: TEEN, name: 'Deniz' })
  const dad = await person(db, 3, { name: 'Kerem' }), stranger = await person(db, 4)
  if (test) await tester(db, mum, kid, dad)
  await join(db, kid)
  await link(db, kid, mum)
  await week(db, W, test)
  await visit(db, kid, W)
  eq('world: drawn', await val(db, "SELECT private.run_weekly_draw('" + W + "', " + test + ", '" + MON + "')"), 'drawn')
  await rows(db, 'UPDATE public.draw_wins SET ' + LATER)
  const code = await val(db, 'SELECT code FROM public.draw_wins')
  const id = (await winRow(db, W)).week_id
  return { db, mum, kid, dad, stranger, code, id }
}
const set = (db, patch) => rows(db, 'UPDATE public.draw_wins SET ' + patch)
const profile = (db, u, patch) => rows(db, 'UPDATE public.profiles SET ' + patch + " WHERE id = '" + u + "'")
const testWin = (db, is) => rows(db, 'UPDATE public.draw_weeks SET is_test = ' + is)
const unlink = db => rows(db, 'UPDATE public.guardian_links SET ended_at = now() WHERE ended_at IS NULL')

// ── 1. draw off: who sees the open prize ────────────────────────────────────
{
  const { db, mum, kid, stranger, code, id } = await world()
  await off(db)
  eq('1: the winner under 18, no code', await brief(db, kid), [['child', null, true]])
  eq('1: the guardian, with the code', await brief(db, mum), [['guardian', code, null]])
  eq('1: stranger and guest', [await prize(db, stranger), await prize(db, GUEST)], [[], []])
  await refused(db, '1: signed out', 'anon', 'SELECT * FROM public.get_my_prize()', /permission denied/)
  for (const who of [kid, mum, 'anon', 'service']) {
    await refused(db, '1: no API role runs the helper', who, "SELECT private.draw_child_prize_open('" + kid + "', now())", /permission denied/)
    await refused(db, '1: nor draw_my_prize', who, "SELECT * FROM private.draw_my_prize('" + mum + "', NULL, now())", /permission denied/)
  }
  eq('1: no caller, nothing', await rows(db, 'SELECT * FROM private.draw_my_prize(NULL, NULL, now())'), [])
  eq('1: the status says nothing about it', (await q(db, kid, 'SELECT * FROM public.get_draw_status()')).rows, [])

  eq('1: stranger cannot mark it', await seen(db, stranger, id), OFF)
  eq('1: nor a week that does not exist', await seen(db, kid, GUEST), OFF)
  eq('1: nothing marked', await marks(db, id), { s: false, g: false })
  ok('1: the winner under 18 marks it seen', !(await seen(db, kid, id))?.error)
  eq('1: only their mark', await marks(db, id), { s: true, g: false })
  ok('1: the guardian marks it seen', !(await seen(db, mum, id))?.error)
  eq('1: both marks', await marks(db, id), { s: true, g: true })
  eq('1: seen is answered', [(await prize(db, kid))[0]?.seen, (await prize(db, mum))[0]?.seen], [true, true])

  // the guardian stops being usable
  for (const [name, breakIt, heal] of [
    ['banned guardian', () => profile(db, mum, "ugc_banned_until = '2030-01-01'"), () => profile(db, mum, 'ugc_banned_until = NULL')],
    ['guardian birth date is a child', () => profile(db, mum, "date_of_birth = '2012-01-01'"), async () => { await profile(db, mum, "date_of_birth = '" + ADULT + "'"); await rows(db, 'DELETE FROM public.draw_age_flags') }],
    ['guardian age flag', () => rows(db, "INSERT INTO public.draw_age_flags (user_id, flagged_at) VALUES ('" + mum + "', now())"), () => rows(db, 'DELETE FROM public.draw_age_flags')]]) {
    await breakIt()
    eq('1: ' + name + ': no row for them', await prize(db, mum), [])
    eq('1: ' + name + ': the winner is told, no code', await brief(db, kid), [['child', null, false]])
    eq('1: ' + name + ': admin sees it', (await adminWinner(db)).guardian_missing, true)
    eq('1: ' + name + ': they cannot mark', await seen(db, mum, id), OFF)
    await heal()
    eq('1: ' + name + ' undone', await brief(db, mum), [['guardian', code, null]])
  }

  for (const [name, patch, undo] of CLOSED) {
    await set(db, patch)
    eq('1: ' + name + ': nobody sees it', [await prize(db, kid), await prize(db, mum)], [[], []])
    eq('1: ' + name + ': nobody marks it', [await seen(db, kid, id), await seen(db, mum, id)], [OFF, OFF])
    await set(db, undo ?? "code = '" + code + "'")
    eq('1: ' + name + ' undone (control)', await brief(db, mum), [['guardian', code, null]])
  }
  await testWin(db, true)
  eq('1: a test win: nobody', [await prize(db, kid), await prize(db, mum)], [[], []])
  eq('1: a test win: no marking', await seen(db, kid, id), OFF)
  await testWin(db, false)

  ok('1: the guardian ends the link', !(await q(db, mum, "SELECT public.end_guardian_link('" + (await mine(db, mum))[0].link_id + "')")).msg)
  eq('1: ended: no row', await prize(db, mum), [])
  eq('1: ended: told', await brief(db, kid), [['child', null, false]])
  eq('1: ended: admin', (await adminWinner(db)).guardian_missing, true)
}

// ── 2. draw off: an adult winner ────────────────────────────────────────────
{
  const db = await build()
  await setMode(db, 'on', W)
  const a = await person(db, 1), other = await person(db, 2); await join(db, a); await week(db, W); await visit(db, a, W)
  await val(db, "SELECT private.run_weekly_draw('" + W + "', false, '" + MON + "')")
  await set(db, LATER)
  const code = await val(db, 'SELECT code FROM public.draw_wins'), id = (await winRow(db, W)).week_id
  await off(db)
  eq('2: the winner has the code', await brief(db, a), [['winner', code, null]])
  eq('2: another adult', await prize(db, other), [])
  eq('2: the winner adds no guardian', await make(db, a), OFF)
  eq('2: another adult adds none', await make(db, other), OFF)
  ok('2: marks it seen', !(await seen(db, a, id))?.error)
  eq('2: marked', await marks(db, id), { s: true, g: false })
  for (const [name, patch, undo] of CLOSED) {
    await set(db, patch)
    eq('2: ' + name + ': gone', await prize(db, a), [])
    await set(db, undo ?? "code = '" + code + "'")
  }
  ok('2: admin marks it used while off', (await q(db, ADMIN, "SELECT public.admin_mark_prize_used('" + code + "')")).ok)
  eq('2: used: gone', [await prize(db, a), (await adminWinner(db)).code_state], [[], 'used'])
}

// ── 3. draw off: adding a guardian, start to end ────────────────────────────
{
  const { db, mum, kid, dad, stranger, code, id } = await world()
  await off(db)
  ok('3: the winner ends the old link', (await q(db, kid, 'SELECT public.end_guardian_link()')).ok)
  eq('3: the old guardian is told', await notes(db, mum).then(n => n.filter(t => t === 'guardian_ended').length), 1)
  eq('3: control, admin', (await adminWinner(db)).guardian_missing, true)
  await wipe(db)
  // every answer the winner under 18 gets, searched for the prize code at the end
  const answers = []
  const asKid = async sql => { const r = await q(db, kid, sql); answers.push([sql, JSON.stringify(r)]); return r }
  const reads = async () => { for (const f of ['get_my_prize', 'get_my_guardian_links', 'get_draw_status', 'get_draw_rules', 'get_my_checkin_parts']) await asKid('SELECT * FROM public.' + f + '()') }

  const made = (await asKid('SELECT public.create_guardian_code() AS v')).rows?.[0].v
  ok('3: a code for a guardian', made?.ok === true && /^\d{6}$/.test(made.code), made)
  const inv = made?.code ?? '999999'
  eq('3: the winner sees their invite', (await mine(db, kid)).map(r => [r.kind, r.code]), [['code', inv]])
  eq('3: columns, in order', Object.keys((await mine(db, kid))[0] ?? {}), ['kind', 'link_id', 'other_name', 'code', 'expires_at', 'since'])
  eq('3: nobody else sees it', [await mine(db, mum), await mine(db, dad), await mine(db, stranger), await mine(db, GUEST)], [[], [], [], []])
  eq('3: the adult claims', await claim(db, dad, inv), { ok: true, child_initial: 'D' })
  eq('3: the winner is told', await notes(db, kid), ['guardian_request'])
  eq('3: waiting', await kinds(db, kid), [['waiting', 'Kerem']])
  eq('3: claimed, one letter', await kinds(db, dad), [['claimed', 'D']])
  eq('3: a claim alone shows no prize', await prize(db, dad), [])
  eq('3: still not ready', await brief(db, kid), [['child', null, false]])
  await reads()
  eq('3: yes', (await asKid('SELECT public.confirm_guardian(true) AS v')).rows?.[0].v, { ok: true, linked: true })
  eq('3: the new guardian sees the code', await brief(db, dad), [['guardian', code, null]])
  const guardianAnswer = JSON.stringify(await prize(db, dad))
  eq('3: ready', await brief(db, kid), [['child', null, true]])
  eq('3: admin', (await adminWinner(db)).guardian_missing, false)
  eq('3: the old guardian sees nothing', await prize(db, mum), [])
  eq('3: the link', [await kinds(db, kid), await kinds(db, dad)], [[['guardian', 'Kerem']], [['teen', 'Deniz']]])
  ok('3: the new guardian marks it seen', !(await seen(db, dad, id))?.error)
  eq('3: the old one cannot', await seen(db, mum, id), OFF)
  await asKid("SELECT public.mark_draw_prize_seen('" + id + "')")
  eq('3: marked', await marks(db, id), { s: true, g: true })
  await reads()
  await asKid('SELECT public.create_guardian_code()')
  await asKid('SELECT public.confirm_guardian(true)')
  await asKid("SELECT public.claim_guardian_code('" + wrong(inv) + "', '2026-12-30')")
  await asKid('SELECT public.end_guardian_link()')
  await reads()
  for (const t of ['notifications', 'push_log']) answers.push([t, JSON.stringify(await rows(db, 'SELECT * FROM public.' + t))])
  ok('3: the prize code is in none of the ' + answers.length + ' answers', answers.length > 15 && answers.every(a => !a[1].includes(code)), answers.filter(a => a[1].includes(code)))
  ok('3: control, the same search finds it in the guardian answer', guardianAnswer.includes(code), guardianAnswer)
  eq('3: pushes while off', await notes(db, dad), ['guardian_ended'])
}

// ── 4. draw off: who is refused, and at which step ──────────────────────────
{
  const { db, mum, kid, dad, code } = await world()
  const kid2 = await person(db, 5, { dob: TEEN, name: 'Ada' })
  await unlink(db)
  await off(db)

  eq('4: under 18 with no prize: no code', await make(db, kid2), OFF)
  eq('4: and no confirm', await confirm(db, kid2), OFF)
  eq('4: nor a no', await confirm(db, kid2, false), OFF)
  for (const [name, patch, undo] of CLOSED) {
    await set(db, patch)
    eq('4: ' + name + ': no code', await make(db, kid), OFF)
    await set(db, undo ?? "code = '" + code + "'")
  }
  await testWin(db, true)
  eq('4: a test win: no code', await make(db, kid), OFF)
  await testWin(db, false)
  await profile(db, kid, "date_of_birth = '" + ADULT + "'")
  await rows(db, 'DELETE FROM public.draw_age_flags')   // stands for ageing: an edit would be noted
  eq('4: turned 18: no code', await make(db, kid), OFF)
  await profile(db, kid, "date_of_birth = '" + TEEN + "'")
  await rows(db, 'DELETE FROM public.draw_age_flags')
  await profile(db, kid, "ugc_banned_until = '2030-01-01'")
  eq('4: banned, with a prize', await make(db, kid), { error: 'BANNED' })
  await profile(db, kid, 'ugc_banned_until = NULL')

  // a claim of a non-qualifying invite answers exactly like an unknown code, and counts
  await setMode(db, 'on', W)
  const theirs = (await make(db, kid2)).code
  await off(db)
  const a = await claim(db, dad, wrong(theirs)), b = await claim(db, dad, theirs)
  eq('4: unknown code', a, INVALID)
  eq('4: the invite of a child with no prize, the same bytes', JSON.stringify(b), JSON.stringify(a))
  eq('4: both counted', await tries(db, dad), 2)
  eq('4: not claimed', await val(db, "SELECT count(*)::int FROM public.guardian_invites WHERE claimed_by IS NOT NULL"), 0)
  eq('4: the adult checks are as before', await claim(db, kid2, theirs), { error: 'ADULT_ONLY' })
  eq('4: consent as before', await jv(db, dad, "public.claim_guardian_code('" + theirs + "', 'x')"), { error: 'CONSENT_NEEDED' })
  eq('4: guest', await claim(db, GUEST, theirs), { error: 'AUTH_REQUIRED' })
  await refused(db, '4: signed out', 'anon', "SELECT public.claim_guardian_code('000000', '2026-12-30')", /permission denied/)

  // the prize closes between create and claim, then between claim and confirm
  for (const [name, patch, undo] of [...CLOSED, ['test win', null, null]]) {
    await forget(db)
    const back = async () => patch ? set(db, undo ?? "code = '" + code + "'") : testWin(db, false)
    const close = async () => patch ? set(db, patch) : testWin(db, true)
    const c = (await make(db, kid)).code
    await close()
    eq('4 ' + name + ' before claim: refused', await claim(db, dad, c), INVALID)
    eq('4 ' + name + ' before claim: counted', await tries(db, dad), 1)
    eq('4 ' + name + ' before claim: invite hidden', await mine(db, kid), [])
    await back()
    eq('4 ' + name + ' before claim: control', (await claim(db, dad, c)).ok, true)
    await close()
    eq('4 ' + name + ' before confirm: refused', await confirm(db, kid), OFF)
    eq('4 ' + name + ' before confirm: invites hidden', [await mine(db, kid), await mine(db, dad)], [[], []])
    eq('4 ' + name + ' before confirm: no link', await val(db, 'SELECT count(*)::int FROM public.guardian_links WHERE ended_at IS NULL'), 0)
    await back()
    eq('4 ' + name + ' before confirm: control', await kinds(db, dad), [['claimed', 'D']])
    eq('4 ' + name + ': a no is taken while open', await confirm(db, kid, false), { ok: true, linked: false })
  }

  // turned 18 between the steps
  await forget(db)
  const c = (await make(db, kid)).code
  await profile(db, kid, "date_of_birth = '" + ADULT + "'")
  await rows(db, 'DELETE FROM public.draw_age_flags')
  eq('4: turned 18 before claim', await claim(db, dad, c), INVALID)
  await profile(db, kid, "date_of_birth = '" + TEEN + "'")
  await rows(db, 'DELETE FROM public.draw_age_flags')
  eq('4: control', (await claim(db, dad, c)).ok, true)
  await profile(db, kid, "date_of_birth = '" + ADULT + "'")
  await rows(db, 'DELETE FROM public.draw_age_flags')
  eq('4: turned 18 before confirm', await confirm(db, kid), OFF)
  await profile(db, kid, "date_of_birth = '" + TEEN + "'")
  await rows(db, 'DELETE FROM public.draw_age_flags')

  // attempt limits, and three teens
  await forget(db)
  const good = (await make(db, kid)).code
  for (let i = 0; i < 5; i++) await claim(db, dad, wrong(good))
  eq('4: after five wrong, the right code too', await claim(db, dad, good), { ok: false, code: 'TOO_MANY' })
  eq('4: not added', await tries(db, dad), 5)
  await rows(db, 'DELETE FROM public.guardian_attempts')
  for (let n = 10; n < 13; n++) await link(db, await person(db, n, { dob: TEEN }), dad)
  eq('4: a fourth teen', await claim(db, dad, good), { error: 'CHILD_LIMIT' })
  eq('4: control, another adult can', (await claim(db, mum, good)).ok, true)
}

// ── 5. the switch moves between the steps ───────────────────────────────────
for (const [name, atCreate, atClaim, atConfirm] of [['made on, finished off', 'on', 'off', 'off'], ['made off, claimed on, confirmed off', 'off', 'on', 'off'],
  ['claimed off, confirmed on', 'off', 'off', 'on']]) {
  const { db, kid, dad, code } = await world()
  await unlink(db)
  await setMode(db, atCreate, W)
  const c = (await make(db, kid)).code
  await setMode(db, atClaim, W)
  eq('5 ' + name + ': claim', (await claim(db, dad, c)).ok, true)
  await setMode(db, atConfirm, W)
  eq('5 ' + name + ': confirm', await confirm(db, kid), { ok: true, linked: true })
  await off(db)
  eq('5 ' + name + ': the code', await brief(db, dad), [['guardian', code, null]])
}

// ── 6. testers mode ─────────────────────────────────────────────────────────
{
  // a real open prize, then the switch goes to testers: one winner side on the list, one not
  const { db, mum, kid, dad, stranger, code, id } = await world()
  await setMode(db, 'testers')
  eq('6: not listed: the winner still sees it', await brief(db, kid), [['child', null, true]])
  eq('6: not listed: the guardian too', await brief(db, mum), [['guardian', code, null]])
  ok('6: and marks it', !(await seen(db, mum, id))?.error)
  eq('6: stranger: NOT_FOUND or PART_OFF', await seen(db, stranger, id), OFF)
  await tester(db, stranger)
  eq('6: a listed stranger sees nothing', await prize(db, stranger), [])
  eq('6: and is told NOT_FOUND', await seen(db, stranger, id), { error: 'NOT_FOUND' })
  await tester(db, kid)
  eq('6: listed winner, guardian not listed', [await brief(db, kid), await brief(db, mum)], [[['child', null, true]], [['guardian', code, null]]])
  console.log('   note: admin guardian_missing for that pair says', (await adminWinner(db)).guardian_missing)
  await unlink(db)
  await rows(db, 'DELETE FROM public.checkin_testers')
  const c = (await make(db, kid)).code
  eq('6: not listed: adds a guardian for the open prize', (await claim(db, dad, c)).ok, true)
  eq('6: confirm', await confirm(db, kid), { ok: true, linked: true })
  eq('6: the new guardian', await brief(db, dad), [['guardian', code, null]])
}
{
  // test wins are as before
  const { db, mum, kid, code } = await world({ mode: 'testers' })
  eq('6: a listed guardian sees the test win', await brief(db, mum), [['guardian', code, null]])
  eq('6: and the winner', await brief(db, kid), [['child', null, true]])
  await off(db)
  eq('6: off: no test win', [await prize(db, mum), await prize(db, kid)], [[], []])
}

// ── 7. with the draw on nothing is different ────────────────────────────────
{
  const run = async (open, mode) => {
    const { db, mum, kid, dad, stranger, code } = await world({ open, mode })
    const out = []
    const snap = async name => {
      for (const [who, u] of [['mum', mum], ['kid', kid], ['dad', dad], ['stranger', stranger]]) {
        out.push([name, who, (await prize(db, u)).map(({ week_id, expires_at, child_name, code: c, ...r }) => ({ ...r, code: c === null ? null : c === code })), await kinds(db, u)])
      }
    }
    await snap('open')
    for (const [name, patch, undo] of CLOSED) { await set(db, patch); await snap(name); await set(db, undo ?? "code = '" + code + "'") }
    await unlink(db); await snap('no guardian')
    out.push(['make', (await make(db, kid)).ok])
    const c = await val(db, 'SELECT code FROM public.guardian_invites WHERE ended_at IS NULL')
    out.push(['wrong', await claim(db, dad, wrong(c))], ['claim', await claim(db, dad, c)])
    await snap('claimed')
    out.push(['confirm', await confirm(db, kid)])
    await snap('linked')
    return out
  }
  for (const mode of ['on', 'testers']) {
    const before = await run(false, mode), after = existsSync(dir(OPEN)) ? await run(true, mode) : []
    eq('7 ' + mode + ': the same answers with and without the file', after, before)
    ok('7 ' + mode + ': the comparison saw prizes', before.filter(x => x[2]?.length).length >= 8, before.length)
  }
}

// ── 8. birth-date notes while the draw is off ───────────────────────────────
const born = (db, u, d) => profile(db, u, 'date_of_birth = ' + (d ? "'" + d + "'" : 'NULL'))
// which columns of the note are filled (20261353's off_flagged_draw_on is covered in test-checkin-child-name-sql.mjs)
const note = async (db, u) => (await rows(db, "SELECT to_jsonb(f) - 'user_id' - 'off_flagged_draw_on' j FROM public.draw_age_flags f WHERE user_id = '" + u + "'"))
  .map(r => Object.keys(r.j).filter(k => r.j[k] !== null).sort().join('+'))
const draws = async (db, u) => val(db, "SELECT row(flagged_at, removed_minor_at, cleared_at, cleared_by)::text FROM public.draw_age_flags WHERE user_id = '" + u + "'")
const clean = db => rows(db, 'SELECT private.draw_cleanup(now())')
const flagList = async db => (await val(db, 'SELECT public.admin_list_draw_flags()', ADMIN))
const clear = (db, u, who = ADMIN) => q(db, who, "SELECT public.admin_clear_draw_flag('" + u + "')")
const AGE = { error: 'AGE_CHECK' }
const teen = (db, n) => person(db, n, { dob: TEEN, name: 'Teen' + n })
// the winner has no guardian and offers a code; the switch is left as it was
const offer = async (db, kid) => { await forget(db); return (await make(db, kid)).code }

{
  const { db, kid, stranger } = await world()
  await unlink(db); await off(db)
  const u = await teen(db, 20)
  await born(db, u, ADULT)
  eq('8 open prize: noted', await note(db, u), ['off_flagged_at'])
  const c = await offer(db, kid)
  const refusedOff = await claim(db, u, c)
  eq('8 open prize: refused', refusedOff, AGE)
  await setMode(db, 'on', W)
  const v = await teen(db, 21)
  await born(db, v, ADULT)
  eq('8 control, on: the draw-on mark only', await note(db, v), ['flagged_at'])
  eq('8 the same answer as with the draw on', JSON.stringify(refusedOff), JSON.stringify(await claim(db, v, c)))
  await off(db)
  eq('8 control: another adult can claim', (await claim(db, stranger, c)).ok, true)

  // between claim and confirm: the claimer's date goes under 18 and back
  await born(db, stranger, TEEN)
  eq('8 to under 18: nothing to note', await note(db, stranger), [])
  await born(db, stranger, ADULT)
  eq('8 and back: noted', await note(db, stranger), ['off_flagged_at'])
  eq('8 confirm refuses', await confirm(db, kid), { error: 'GUARDIAN_NOT_ELIGIBLE' })
}
{
  // no open prize: nothing at all
  const db = await build()
  await off(db)
  const u = await teen(db, 20), v = await teen(db, 21)
  await born(db, u, ADULT); await born(db, v, null); await born(db, v, ADULT)
  eq('8 never won: no row', [await note(db, u), await note(db, v)], [[], []])
  const w = await world()
  await off(w.db)
  let n = 30
  for (const [name, patch, undo] of [...CLOSED, ['a test win', null, null]]) {
    patch ? await set(w.db, patch) : await testWin(w.db, true)
    const a = await teen(w.db, n++), b = await teen(w.db, n++)
    await born(w.db, a, ADULT); await born(w.db, b, null); await born(w.db, b, ADULT)
    eq('8 ' + name + ': no row', [await note(w.db, a), await note(w.db, b)], [[], []])
    patch ? await set(w.db, undo ?? "code = '" + w.code + "'") : await testWin(w.db, false)
  }
  const c = await teen(w.db, n++)
  await born(w.db, c, ADULT)
  eq('8 control: open again, noted', await note(w.db, c), ['off_flagged_at'])
}
{
  // ordinary changes are allowed and leave nothing
  const { db, kid, dad } = await world()
  await unlink(db); await off(db)
  const first = await person(db, 20, { dob: null })
  await born(db, dad, '1985-03-03'); await born(db, first, ADULT)
  eq('8 adult to adult, first date: no row', [await note(db, dad), await note(db, first)], [[], []])
  eq('8 allowed', (await claim(db, first, await offer(db, kid))).ok, true)
}
{
  // through an empty date
  const { db, kid } = await world()
  await unlink(db); await off(db)
  const u = await teen(db, 20)
  await born(db, u, null)
  eq('8 removed while off', await note(db, u), ['off_removed_minor_at'])
  eq('8 removal alone is not listed', await flagList(db), [])
  eq('8 removal alone: nothing to clear', (await clear(db, u)).msg, 'NOT_FOUND')
  await born(db, u, ADULT)
  eq('8 two steps: noted', await note(db, u), ['off_flagged_at+off_removed_minor_at'])
  eq('8 two steps: refused', await claim(db, u, await offer(db, kid)), AGE)

  const v = await teen(db, 21)
  await born(db, v, null)
  await setMode(db, 'on', W)
  await born(db, v, ADULT)
  eq('8 removed off, 18+ on', await note(db, v), ['off_flagged_at+off_removed_minor_at'])
  const x = await teen(db, 22)
  await born(db, x, null)
  eq('8 removed on', await note(db, x), ['removed_minor_at'])
  await off(db)
  await born(db, x, ADULT)
  eq('8 removed on, 18+ off', await note(db, x), ['off_flagged_at+removed_minor_at'])
  const c = await offer(db, kid)
  eq('8 both refused', [await claim(db, v, c), await claim(db, x, c)], [AGE, AGE])
}
{
  // removed while off, 18+ with the draw on, on an account an admin had cleared: the clearing is not touched
  const { db, kid } = await world()
  await unlink(db)
  const z = await teen(db, 20)
  await born(db, z, ADULT)
  ok('8 cleared then removed off: cleared first', (await clear(db, z)).ok)
  const before = await draws(db, z)
  await off(db)
  await born(db, z, TEEN); await born(db, z, null)
  await setMode(db, 'on', W)
  await born(db, z, ADULT)
  eq('8 cleared, removed off, 18+ on: an off note', await note(db, z), ['cleared_at+cleared_by+flagged_at+off_flagged_at+off_removed_minor_at'])
  eq('8 cleared, removed off, 18+ on: older columns unchanged', await draws(db, z), before)
  eq('8 cleared, removed off, 18+ on: refused', await claim(db, z, await offer(db, kid)), AGE)
  await set(db, 'used_at = now()')
  await clean(db)
  eq('8 cleared, removed off, 18+ on: after cleanup only the off columns went', [await note(db, z), await draws(db, z)],
    [['cleared_at+cleared_by+flagged_at'], before])
}
{
  // a removal noted with the draw on as well: the 18+ date is a draw-on mark, as before
  const { db, kid } = await world()
  await unlink(db); await off(db)
  const u = await teen(db, 20)
  await born(db, u, null)
  await setMode(db, 'on', W)
  await born(db, u, TEEN); await born(db, u, null)
  eq('8 removed off and on: both noted', await note(db, u), ['off_removed_minor_at+removed_minor_at'])
  await born(db, u, ADULT)
  eq('8 removed off and on, 18+ on: the draw-on mark', await note(db, u), ['flagged_at+off_removed_minor_at+removed_minor_at'])
  eq('8 removed off and on: refused', await claim(db, u, await offer(db, kid)), AGE)
}
{
  // noted while the child still has a guardian
  const { db, kid, mum } = await world()
  await off(db)
  const u = await teen(db, 20)
  await born(db, u, ADULT)
  eq('8 guardian still linked: noted', await note(db, u), ['off_flagged_at'])
  ok('8 the child ends the link', (await q(db, kid, 'SELECT public.end_guardian_link()')).ok)
  eq('8 then claims: refused', await claim(db, u, await offer(db, kid)), AGE)
}
{
  // the winner has turned 18 since (stands for ageing: the note of the edit is removed)
  const { db, kid } = await world()
  await off(db)
  await born(db, kid, ADULT)
  await rows(db, 'DELETE FROM public.draw_age_flags')
  const u = await teen(db, 20)
  await born(db, u, ADULT)
  eq('8 an 18-year-old winner\'s prize still counts', await note(db, u), ['off_flagged_at'])
}
{
  // older notes survive an off change and the cleanup, byte for byte
  const { db, kid, code } = await world()
  await unlink(db)
  const x = await teen(db, 20), y = await teen(db, 21), z = await teen(db, 22)
  await born(db, x, ADULT); await born(db, y, null); await born(db, z, ADULT)
  ok('8 admin clears one', (await clear(db, z)).ok)
  const before = [await draws(db, x), await draws(db, y), await draws(db, z)]
  await off(db)
  await born(db, x, TEEN); await born(db, x, ADULT)
  await born(db, y, ADULT)
  await born(db, z, TEEN); await born(db, z, ADULT)
  eq('8 off notes added', [await note(db, x), await note(db, y), await note(db, z)],
    [['flagged_at+off_flagged_at'], ['off_flagged_at+removed_minor_at'], ['cleared_at+cleared_by+flagged_at+off_flagged_at']])
  eq('8 older columns unchanged by the off change', [await draws(db, x), await draws(db, y), await draws(db, z)], before)
  eq('8 cleared before, noted again: refused', await claim(db, z, await offer(db, kid)), AGE)
  await clean(db)
  eq('8 cleanup with the prize open keeps them', await note(db, z), ['cleared_at+cleared_by+flagged_at+off_flagged_at'])
  await set(db, 'used_at = now()')
  await clean(db)
  eq('8 cleanup after it closes: older columns unchanged', [await draws(db, x), await draws(db, y), await draws(db, z)], before)
  eq('8 and only the off notes went', [await note(db, x), await note(db, y), await note(db, z)],
    [['flagged_at'], ['removed_minor_at'], ['cleared_at+cleared_by+flagged_at']])
  eq('8 the draw-on mark still counts', await val(db, "SELECT private.draw_age_flagged('" + x + "')"), true)
  eq('8 the cleared one does not', await val(db, "SELECT private.draw_age_flagged('" + z + "')"), false)
  eq('8 code untouched (control)', await val(db, 'SELECT code FROM public.draw_wins'), code)
}
for (const [name, close] of [['used', 'used_at = now()'], ['expired', "expires_at = now() - interval '1 second'"]]) {
  // the off note lives exactly as long as some child's real prize is open
  const { db, kid, id } = await world()
  await unlink(db)
  const kid2 = await teen(db, 25)
  await week(db, W2)
  await rows(db, "INSERT INTO public.draw_wins (week_id, user_id, needs_guardian, code, expires_at) SELECT id, '" + kid2 + "', true, '22222222', now() + interval '1 day' FROM public.draw_weeks WHERE week_start = '" + W2 + "'")
  await off(db)
  const u = await teen(db, 20), v = await teen(db, 21)
  await born(db, u, ADULT); await born(db, v, null)
  await rows(db, 'UPDATE public.draw_wins SET ' + close + " WHERE week_id = '" + id + "'")
  await clean(db)
  eq('8 ' + name + ', another open: kept', [await note(db, u), await note(db, v)], [['off_flagged_at'], ['off_removed_minor_at']])
  await rows(db, 'UPDATE public.draw_wins SET ' + close)
  await clean(db)
  eq('8 ' + name + ', none open: gone', [await note(db, u), await note(db, v)], [[], []])
  await setMode(db, 'on', W)
  await rows(db, "UPDATE public.draw_wins SET expires_at = now() + interval '1 day', used_at = NULL WHERE week_id = '" + id + "'")
  eq('8 ' + name + ': the account is normal again', (await claim(db, u, await offer(db, kid))).ok, true)
}
for (const mode of ['off', 'testers', 'on']) {
  const { db } = await world()
  await off(db)
  const u = await teen(db, 20)
  await born(db, u, ADULT)
  eq('8 cleanup ' + mode + ': noted', await note(db, u), ['off_flagged_at'])
  await set(db, 'used_at = now()')
  await setMode(db, mode, mode === 'on' ? W : null)
  await clean(db)
  eq('8 cleanup ' + mode + ': gone', await note(db, u), [])
}
{
  const { db } = await world()
  await setMode(db, 'testers')
  const listed = await teen(db, 20), other = await teen(db, 21), later = await teen(db, 22), listed2 = await teen(db, 23)
  await tester(db, listed, listed2)
  await born(db, listed, ADULT); await born(db, other, ADULT)
  eq('8 testers: listed as draw-on, unlisted as off', [await note(db, listed), await note(db, other)], [['flagged_at'], ['off_flagged_at']])
  await set(db, 'used_at = now()')
  await born(db, later, ADULT); await born(db, listed2, ADULT)
  eq('8 testers, no open prize: only the listed', [await note(db, later), await note(db, listed2)], [[], ['flagged_at']])
}
{
  // the admin list and clearing
  const { db, kid, mum } = await world()
  await unlink(db)
  const both = await teen(db, 21), half = await teen(db, 22), old = await teen(db, 23)
  await born(db, both, ADULT); await born(db, half, null); await born(db, old, ADULT)
  ok('8 list: clear the old one', (await clear(db, old)).ok)
  await off(db)
  const u = await teen(db, 20)
  await born(db, u, ADULT)
  await born(db, both, TEEN); await born(db, both, ADULT)
  await born(db, half, ADULT)
  await born(db, old, TEEN); await born(db, old, ADULT)
  const list = await flagList(db)
  eq('8 list: every open note', list.map(r => r.user_id).sort(), [u, both, half, old].sort())
  eq('8 list: the same shape', Object.keys(list[0] ?? {}).sort(), ['draw_on', 'flagged_at', 'name', 'user_id'])
  const times = await rows(db, "SELECT user_id, to_jsonb(COALESCE(CASE WHEN cleared_at IS NULL THEN flagged_at END, off_flagged_at)) t FROM public.draw_age_flags") .catch(() => [])
  eq('8 list: the open draw-on time, else the off time', list.map(r => [r.user_id, r.flagged_at]).sort(), times.map(r => [r.user_id, r.t]).sort())
  for (const who of [u, mum]) eq('8 clear: not an admin', (await clear(db, u, who)).ok, false)
  await refused(db, '8 clear: signed out', 'anon', "SELECT public.admin_clear_draw_flag('" + u + "')", /permission denied/)
  eq('8 clear: still there', await note(db, u), ['off_flagged_at'])
  const oldBefore = await draws(db, old)
  for (const x of [u, both, half, old]) ok('8 clear', (await clear(db, x)).ok)
  eq('8 clear: off only leaves no row', await note(db, u), [])
  eq('8 clear: both kinds', await note(db, both), ['cleared_at+cleared_by+flagged_at'])
  eq('8 clear: an unflagged removal stays', await note(db, half), ['removed_minor_at'])
  eq('8 clear: an earlier clearing is unchanged', [await note(db, old), await draws(db, old)], [['cleared_at+cleared_by+flagged_at'], oldBefore])
  eq('8 clear: list empty', await flagList(db), [])
  for (const x of [u, both, half, old]) eq('8 clear: a second time', (await clear(db, x)).msg, 'NOT_FOUND')
  eq('8 clear: then the claim works', (await claim(db, u, await offer(db, kid))).ok, true)
}
{
  const { db } = await world()
  await off(db)
  eq('8 no date column', await val(db, "SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'draw_age_flags' AND data_type = 'date'"), 0)
  eq('8 the new columns', await rows(db, "SELECT column_name c, data_type t, is_nullable n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'draw_age_flags' AND column_name LIKE 'off%at' ORDER BY 1"),
    [{ c: 'off_flagged_at', t: 'timestamp with time zone', n: 'YES' }, { c: 'off_removed_minor_at', t: 'timestamp with time zone', n: 'YES' }])
  for (const role of ['anon', 'authenticated', 'service']) await refused(db, '8 no API role reads the notes', role, 'SELECT * FROM public.draw_age_flags', /permission denied/)
  await refused(db, '8 nor runs the helper', ADMIN, 'SELECT private.draw_any_child_prize_open(now())', /permission denied/)
  for (const [name, breakIt] of [
    ['a broken helper', "CREATE OR REPLACE FUNCTION private.draw_any_child_prize_open(p_now timestamptz) RETURNS boolean LANGUAGE plpgsql AS $b$ BEGIN RAISE EXCEPTION 'broken'; END $b$"],
    ['a broken table', 'ALTER TABLE public.draw_age_flags RENAME TO draw_age_flags_gone']]) {
    const u = await teen(db, name.includes('helper') ? 20 : 21)
    await db.exec('BEGIN')
    await db.exec(breakIt)
    const warned = []
    let saved = true
    await db.exec("UPDATE public.profiles SET date_of_birth = '" + ADULT + "' WHERE id = '" + u + "'", { onNotice: n => warned.push([n.severity, n.message]) }).catch(() => { saved = false })
    ok('8 ' + name + ': the save goes through', saved)
    eq('8 ' + name + ': saved', await val(db, "SELECT date_of_birth::text FROM public.profiles WHERE id = '" + u + "'"), ADULT)
    ok('8 ' + name + ': one warning, no detail', warned.length === 1 && warned[0][0] === 'WARNING' && /^private\.draw_note_birthdate: SQLSTATE \w{5}$/.test(warned[0][1]), warned)
    await db.exec('ROLLBACK')
  }
}

// ── 10. a code works until 23:59 Cyprus time on its last day ────────────────
const LANGS = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']
const WIN_KINDS = ['win_adult', 'win_child', 'win_guardian']
// the app's own date text: formatDay cut out of the draw views, so the notice is held to what the card shows
const appSrc = read(dir('../../components/checkins/draw/common.js'))
const formatSrc = appSrc.match(/export function formatDay\(iso, lang\) \{[\s\S]*?\n\}/)?.[0]
ok('10: formatDay was found in the app', !!formatSrc)
const formatDay = new Function('dateLocale', 'return ' + formatSrc.replace('export ', ''))(dateLocale)
// agreed: Arabic and Persian notices use native digits, whatever the platform formatter prints
const lastLine = (iso, lang) => t('drawLastDay', lang).replace('{date}', localDigits(formatDay(iso, lang), lang))

const endsAt = async db => (await val(db, "SELECT to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') FROM public.draw_wins"))
const lastDayOf = db => val(db, 'SELECT private.cyprus_day(expires_at)::text FROM public.draw_wins')
// a Cyprus wall clock time as an instant, as SQL
const cy = local => "(timestamp '" + local + "' AT TIME ZONE 'Asia/Famagusta')"
const stateAt = async (db, u, local) => val(db, "SELECT state FROM private.draw_my_prize('" + u + "', NULL, " + cy(local) + ')')
const useAt = async (db, code, local) => {
  const r = await q(db, 'pg', "SELECT private.draw_mark_used('" + ADMIN + "', '" + code + "', " + cy(local) + ')')
  if (r.ok) await rows(db, 'UPDATE public.draw_wins SET used_at = NULL, used_by = NULL')
  return r.ok ? 'used' : r.msg
}
// one real (or test) draw at a chosen instant; nothing about the end time is set by hand
async function drawn({ week: w = W, at = MON, test = false, child = false, lang = 'English', token = null } = {}) {
  const db = await build()
  await db.exec('CREATE TABLE public.sent (body jsonb); CREATE OR REPLACE FUNCTION net.http_post(url text, headers jsonb, body jsonb) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN INSERT INTO public.sent VALUES (body); RETURN 1; END $f$')
  await setMode(db, test ? 'testers' : 'on', test ? null : w)
  const mum = await person(db, 1, { name: 'Selin', lang, token: token && 'tok-mum' })
  const winner = child ? await person(db, 2, { dob: TEEN, name: 'Deniz', lang, token: token && 'tok-kid' }) : mum
  if (test) await tester(db, ...new Set([mum, winner]))
  await join(db, winner)
  if (child) await link(db, winner, mum)
  await week(db, w, test)
  await visit(db, winner, w)
  eq('10: drawn ' + w, await val(db, "SELECT private.run_weekly_draw('" + w + "', " + test + ", '" + at + "')"), 'drawn')
  return { db, mum, winner, code: await val(db, 'SELECT code FROM public.draw_wins'), id: (await winRow(db, w)).week_id }
}

{ // a
  const { db, winner, code } = await drawn()
  eq('10a: the last day is draw day + 14', await lastDayOf(db), '2027-01-25')
  for (const at of ['2027-01-25 23:58:00', '2027-01-25 23:59:30']) {
    eq('10a: usable at ' + at, await useAt(db, code, at), 'used')
    eq('10a: active at ' + at, await stateAt(db, winner, at), 'active')
  }
  eq('10a: refused at 00:00 the next day', await useAt(db, code, '2027-01-26 00:00:00'), 'EXPIRED')
  eq('10a: expired at 00:00 the next day', await stateAt(db, winner, '2027-01-26 00:00:00'), 'expired')
}
for (const [name, w, at, day, utc] of [ // b: the clocks change on 28 March and 31 October 2027
  ['over the March change', '2027-03-15', '2027-03-22 08:00+00', '2027-04-05', '2027-04-05 20:59:59'],
  ['over the October change', '2027-10-18', '2027-10-25 07:00+00', '2027-11-08', '2027-11-08 21:59:59']]) {
  const { db } = await drawn({ week: w, at })
  eq('10b ' + name + ': the instant in UTC', await endsAt(db), utc)
  eq('10b ' + name + ': the day', await lastDayOf(db), day)
}
{ // c: 00:30 Cyprus time on 12 January is still 11 January in UTC
  const { db } = await drawn({ at: '2027-01-11 22:30+00', test: true })
  eq('10c: the UTC date is a day behind (control)', await val(db, "SELECT (drawn_at AT TIME ZONE 'UTC')::date::text FROM public.draw_log"), '2027-01-11')
  eq('10c: the last day counts from the Cyprus day', await lastDayOf(db), '2027-01-26')
  eq('10c: ends', await endsAt(db), '2027-01-26 21:59:59')
}
{ // d: draw off, last day
  const { db, mum, winner: kid, code } = await drawn({ child: true })
  await unlink(db)
  const dad = await person(db, 3, { name: 'Kerem' })
  await off(db)
  const step = async (sql, at) => { const r = await q(db, 'pg', 'SELECT ' + sql.replace('@', cy(at)) + ' AS v'); return r.ok ? r.rows[0].v : { error: r.msg } }
  const mk = at => step("private.guardian_create_code('" + kid + "', @)", at)
  const cl = (c, at) => step("private.guardian_claim('" + dad + "', '" + c + "', '2026-12-30', @)", at)
  const co = at => step("private.guardian_confirm('" + kid + "', true, @)", at)
  eq('10d: making a code at 00:00 is refused', await mk('2027-01-26 00:00:00'), OFF)
  const made = await mk('2027-01-25 23:58:00')
  ok('10d: a code at 23:58', made?.ok === true, made)
  eq('10d: claiming at 00:00 is refused', await cl(made.code, '2027-01-26 00:00:00'), INVALID)
  eq('10d: claim at 23:58', (await cl(made.code, '2027-01-25 23:58:00'))?.ok, true)
  eq('10d: confirming at 00:00 is refused', await co('2027-01-26 00:00:00'), OFF)
  eq('10d: confirm at 23:58', await co('2027-01-25 23:58:00'), { ok: true, linked: true })
  eq('10d: admin marks it used at 23:58', await useAt(db, code, '2027-01-25 23:58:00'), 'used')
  eq('10d: and is refused at 00:00', await useAt(db, code, '2027-01-26 00:00:00'), 'EXPIRED')
}
for (const [child, lang] of [[false, 'English'], [false, 'Turkish'], [true, 'Arabic'], [true, 'German']]) { // e
  const { db } = await drawn({ child, lang, token: true })
  const day = await lastDayOf(db)
  const got = await rows(db, "SELECT user_id, body FROM public.notifications WHERE type = 'draw_win' ORDER BY user_id")
  eq('10e ' + lang + ': notices', got.length, child ? 2 : 1)
  eq('10e ' + lang + ': the day in each is the stored one', got.map(n => n.body.split('\n')[1]), got.map(() => lastLine(day, lang)))
  eq('10e ' + lang + ': two lines', got.map(n => n.body.split('\n').length), got.map(() => 2))
  const pushed = (await rows(db, "SELECT body ->> 'body' b FROM public.sent WHERE body -> 'data' ->> 'screen' = 'draw'")).map(r => r.b)
  eq('10e ' + lang + ': the push carries the same text', pushed.sort(), got.map(n => n.body).sort())
}

// f, g: draw_notify by itself
{
  const db = await build()
  const people = {}
  let n = 20
  for (const lang of [...LANGS, 'Klingon']) people[lang] = await person(db, n++, { lang: lang === 'Klingon' ? null : lang })
  const send = async (lang, kind, arg) => {
    await wipe(db)
    const r = await q(db, 'pg', "SELECT public.draw_notify('" + people[lang] + "', '" + kind + "'" + (arg === undefined ? '' : arg === null ? ', NULL' : ", '" + arg + "'") + ')')
    return r.ok ? (await rows(db, 'SELECT title, body, type FROM public.notifications'))[0] : { error: r.msg }
  }
  const base = {}
  for (const lang of [...LANGS, 'Klingon']) for (const k of [...WIN_KINDS, 'guardian_request', 'guardian_ended']) base[lang + '/' + k] = await send(lang, k)

  const bad = []
  let compared = 0
  for (const lang of LANGS) {
    for (let m = 1; m <= 12; m++) {
      for (const d of [1, 2, 9, 10, 25, new Date(Date.UTC(2027, m, 0)).getUTCDate()]) {
        const iso = '2027-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0')
        const got = (await send(lang, 'win_adult', iso)).body
        const want = base[lang + '/win_adult'].body + '\n' + lastLine(iso, lang)
        compared++
        if (got !== want) bad.push([lang, iso, got?.split('\n')[1], want.split('\n')[1]])
      }
    }
  }
  eq('10f: every line equals the app text (' + compared + ' compared)', [compared, bad.length, bad.slice(0, 12)], [648, 0, []])
  for (const lang of LANGS) {
    for (const k of WIN_KINDS) eq('10f: ' + lang + ' ' + k, await send(lang, k, '2027-01-25'), { ...base[lang + '/' + k], body: base[lang + '/' + k].body + '\n' + lastLine('2027-01-25', lang) })
    console.log('   win_adult ' + lang + ': ' + JSON.stringify((await send(lang, 'win_adult', '2027-01-25')).body))
  }
  console.log('   French day 1, app formatter: ' + formatDay('2027-01-01', 'French'))
  eq('10f: unknown language gets the English body and line', (await send('Klingon', 'win_adult', '2027-01-25')).body, base['English/win_adult'].body + '\n' + lastLine('2027-01-25', 'English'))

  for (const arg of [null, '', 'junk', '2027-02-30', '2027-13-01', '2027-1-5', '0000-01-01', ' 2027-01-25', '2027-01-25\n']) {
    for (const lang of ['English', 'Arabic']) for (const k of WIN_KINDS) eq('10g: ' + JSON.stringify(arg) + ' ' + lang + ' ' + k, await send(lang, k, arg), base[lang + '/' + k])
  }
  for (const lang of LANGS) for (const k of ['guardian_request', 'guardian_ended']) eq('10g: a day changes nothing for ' + lang + ' ' + k, await send(lang, k, '2027-01-25'), base[lang + '/' + k])
  eq('10g: admin text is the argument, as before', await send('English', 'admin', '2027-01-25'), { title: 'Weekly draw', body: '2027-01-25', type: 'admin_alert' })
  eq('10g: one draw_notify', await val(db, "SELECT count(*)::int FROM pg_proc WHERE proname = 'draw_notify'"), 1)
}

{ // h: rows already there when the file is applied
  const db = await build({ open: false })
  await setMode(db, 'on', W)
  const a = await person(db, 1)
  await join(db, a); await week(db, W); await visit(db, a, W)
  await val(db, "SELECT private.run_weekly_draw('" + W + "', false, '" + MON + "')")
  const old = async (w, expires, used, test) => {
    await week(db, w, test)
    await rows(db, "INSERT INTO public.draw_wins (week_id, user_id, needs_guardian, code, expires_at, used_at) SELECT id, '" + a + "', false, '" + w.replaceAll('-', '') + "', '" + expires + "', " + used
      + " FROM public.draw_weeks WHERE week_start = '" + w + "' AND is_test = " + test)
  }
  await old('2027-01-11', '2027-01-25 23:30+00', 'NULL', false)   // already 26 January in Cyprus
  await old('2027-01-18', '2027-02-01 08:00+00', "'2027-01-20 10:00+00'", false)
  await old('2027-01-25', '2027-04-08 07:00+00', 'NULL', true)
  const all = () => rows(db, "SELECT w.week_start::text w, to_char(d.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') e, (d.expires_at AT TIME ZONE 'Asia/Famagusta')::date::text AS day, d.used_at::text u, d.xmin::text x FROM public.draw_wins d JOIN public.draw_weeks w ON w.id = d.week_id ORDER BY 1")
  const before = await all()
  eq('10h: as the old function made it (control)', before[0].e, '2027-01-25 08:00:00')

  // without the reset the file refuses itself, and says neither how many nor which
  const whole = read(dir(OPEN))
  const without = whole.replace(/\nUPDATE public\.draw_wins[\s\S]*?;\n/, '\n')
  ok('10h: the reset statement was cut', without !== whole)
  let msg = 'applied'
  try { await db.exec(without.replace(/^NOTIFY pgrst.*$/m, '')) } catch (e) { msg = e.message; await db.exec('ROLLBACK; RESET ROLE;') }
  ok('10h: refused without the reset', /1352: a prize code does not end at 23:59:59/.test(msg), msg)
  ok('10h: and the message holds no row or count', !/[0-9]/.test(msg.replace('1352', '').replace('23:59:59', '')), msg)

  ok('10h: applies over existing rows', (await applyFile(db, dir(OPEN))).ok)
  const after = await all()
  eq('10h: 23:59:59 of the same Cyprus day', after.map(r => r.e), ['2027-01-25 21:59:59', '2027-01-26 21:59:59', '2027-02-01 21:59:59', '2027-04-08 20:59:59'])
  eq('10h: the shown day did not change, nor did used', after.map(r => [r.day, r.u]), before.map(r => [r.day, r.u]))
  ok('10h: a second time', (await applyFile(db, dir(OPEN))).ok)
  eq('10h: rewrites no row', await all(), after)
}

{ // i: an admin clears a mark made while off, and that adult may then claim
  const { db, kid } = await world()
  await unlink(db); await off(db)
  const u = await teen(db, 20)
  await born(db, u, ADULT)
  const c = await offer(db, kid)
  eq('10i: refused with the mark', await claim(db, u, c), AGE)
  ok('10i: the admin clears it', (await clear(db, u)).ok)
  eq('10i: then the claim is allowed', (await claim(db, u, c)).ok, true)
}

// ── 9. the file and verify_schema.sql ───────────────────────────────────────
ok('9: the migration file is there', existsSync(dir(OPEN)))
if (existsSync(dir(OPEN))) {
  const HELPER = 'private.draw_child_prize_open(uuid,timestamptz)'
  const SIGS = ['private.draw_my_prize(uuid,text,timestamptz)', 'private.guardian_gate(uuid,timestamptz)', 'private.guardian_confirm(uuid,boolean,timestamptz)',
    'private.guardian_claim(uuid,text,text,timestamptz)', 'private.guardian_mine(uuid,timestamptz)', 'public.mark_draw_prize_seen(uuid)']
  const ANY = 'private.draw_any_child_prize_open(timestamptz)'
  const NOTES = ['private.draw_age_flagged(uuid)', 'private.draw_note_birthdate()', 'private.draw_cleanup(timestamptz)',
    'public.admin_list_draw_flags()', 'public.admin_clear_draw_flag(uuid)']
  const RUN = 'private.run_weekly_draw(date,boolean,timestamptz)', NOTIFY = 'public.draw_notify(uuid,text,text)'
  const snap = async db => ({
    fns: await rows(db, "SELECT p.oid::regprocedure::text f, md5(p.prosrc) m, coalesce(p.proacl::text,'-') a, pg_get_function_result(p.oid) r FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private') ORDER BY 1"),
    mode: await rows(db, 'SELECT part, mode FROM public.checkin_part_settings ORDER BY 1'),
  })
  const db = await build({ open: false })
  const old = await snap(db)
  const refusesWith = async (name, setup, restore, re) => {
    await db.exec(setup)
    const pre = await snap(db)
    const r = await applyFile(db, dir(OPEN))
    ok('9: refuses ' + name, !r.ok && re.test(r.msg), r)
    eq('9: ' + name + ': nothing left behind', await snap(db), pre)
    await db.exec(restore)
  }
  for (const sig of [...SIGS, ...NOTES, RUN, NOTIFY]) {
    const def = await val(db, "SELECT pg_get_functiondef('" + sig + "'::regprocedure)")
    const foreign = def.replace(/(AS \$\w*\$)/, '$1\n-- someone else\n')
    if (foreign === def) throw new Error('foreign body anchor: ' + sig)
    await refusesWith('a foreign ' + sig.split('(')[0], foreign, def, /REFUSING: .* is not the text/)
  }
  await refusesWith('an existing helper with another body', "CREATE FUNCTION private.draw_child_prize_open(uuid, timestamptz) RETURNS boolean LANGUAGE sql AS 'SELECT true'",
    'DROP FUNCTION ' + HELPER, /already exists with another body/)
  await refusesWith('an existing second helper with another body', "CREATE FUNCTION private.draw_any_child_prize_open(timestamptz) RETURNS boolean LANGUAGE sql AS 'SELECT true'",
    'DROP FUNCTION ' + ANY, /already exists with another body/)
  await refusesWith('without 20261351 in the ledger', "DELETE FROM public.schema_migrations_applied WHERE filename = '" + GAPS + "'",
    "INSERT INTO public.schema_migrations_applied (filename) VALUES ('" + GAPS + "')", /20261351_checkin_draw_gaps\.sql is not recorded/)

  const VERIFY = read(dir('../verify_schema.sql'))
  const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error('verify_schema anchor missing: ' + from); return VERIFY.slice(a, b) }
  const TOK = cut('  -- 1352-BEGIN', '  -- 1352-END'), OLD_TOK = cut('  -- 1351-BEGIN', '  -- 1351-END')
  const FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
  const tokens = async (d, t = TOK) => { const r = await q(d, 'pg', "SELECT migration, object, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false " + t + '\n) z'); return r.ok ? r.rows : [{ object: 'ERROR ' + r.msg, status: false }] }
  const red = async (d, t) => (await tokens(d, t)).filter(r => r.status !== true).map(r => r.object)
  const kept = async d => (await q(d, 'pg', "WITH report(section, migration, object, status) AS (VALUES ('H','20261352_checkin_open_prize','x','OK')) " + FILTER)).rows.length
  const before = await tokens(db)
  ok('9 before apply: no error, all red', before.length === 12 && before.every(r => r.status === false), before)

  const first = await applyFile(db, dir(OPEN))
  ok('9: applies', first.ok, first)
  const up = await snap(db)
  eq('9: the switch did not move', up.mode, old.mode)
  eq('9: exactly two new functions', up.fns.length - old.fns.length, 2)
  eq('9: thirteen bodies changed, no grant or result', [up.fns.filter(f => old.fns.some(o => o.f === f.f && o.m !== f.m)).length,
    up.fns.filter(f => old.fns.some(o => o.f === f.f && (o.a !== f.a || o.r !== f.r))).length], [13, 0])
  ok('9: applies a second time', (await applyFile(db, dir(OPEN))).ok)
  eq('9: and changes nothing', await snap(db), up)
  const re = await applyFile(db, dir(GAPS))
  ok('9: 20261351 run again on top refuses', !re.ok && /REFUSING/.test(re.msg), re)
  eq('9: and changes nothing', await snap(db), up)

  eq('9 applied: all green', await red(db), [])
  eq('9 applied: the 20261351 rows stay green', await red(db, OLD_TOK), [])
  eq('9 applied: the 20261342 rows stay green', await red(db, cut('  -- 1342-BEGIN', '  -- 1342-END')), [])
  for (const col of ['off_flagged_at', 'off_removed_minor_at']) ok('9: the column is registered: ' + col, VERIFY.includes("('20261352_checkin_open_prize','draw_age_flags','" + col + "')"))
  for (const [sig, from, to] of [
    [ANY, 'NOT w.is_test AND', 'true AND'],
    ['private.draw_note_birthdate()', 'IF NOT private.draw_any_child_prize_open(now())', 'IF false'],
    ['private.draw_note_birthdate()', /v_off OR \(NOT v_was_minor[\s\S]*?removed_minor_at IS NOT NULL\)\)/, 'v_off'],
    ['private.draw_age_flagged(uuid)', 'OR f.off_flagged_at IS NOT NULL', ''],
    ['private.draw_cleanup(timestamptz)', 'IF NOT private.draw_any_child_prize_open(p_now)', 'IF true'],
    ['public.admin_list_draw_flags()', 'ELSE x.off_flagged_at END', 'END'],
    ['public.admin_clear_draw_flag(uuid)', /off_flagged_at = NULL/g, 'off_flagged_at = off_flagged_at'],
    [RUN, "- interval '1 second'", ''],
    [RUN, "private.cyprus_day(p_now) + (private.draw_limits()", "(p_now AT TIME ZONE 'UTC')::date + (private.draw_limits()"],
    [RUN, 'random_code(8), v_ends)', 'random_code(8), p_now)'],
    [RUN, "'win_child', private.cyprus_day(v_ends)::text", "'win_child'"],
    [RUN, "'win_guardian', private.cyprus_day(v_ends)::text", "'win_guardian'"],
    [RUN, "'win_adult', private.cyprus_day(v_ends)::text", "'win_adult'"],
    [NOTIFY, "IF p_kind IN ('win_adult', 'win_child', 'win_guardian') AND", "IF p_kind <> 'admin' AND"],
    [NOTIFY, 'WHEN data_exception THEN', 'WHEN division_by_zero THEN'],
    [NOTIFY, 'v_body := v_body || ', 'v_body := v_body || to_char(now(), \'TMMonth\') || ']]) {
    const def = await val(db, "SELECT pg_get_functiondef('" + sig + "'::regprocedure)")
    const broke = def.replace(from, to)
    ok('9 RED anchor: ' + sig, broke !== def)
    await db.exec(broke)
    ok('9 RED: ' + sig.split('(')[0] + ' without the rule', (await red(db)).length >= 1)
    await db.exec(def)
  }
  await db.exec('BEGIN')
  ok('9: the block on turning on lets this through', (await db.exec("UPDATE public.checkin_part_settings SET mode = 'on' WHERE part = 'draw'").then(() => true, () => false)))
  await db.exec('ROLLBACK')
  for (const [name, breakIt, heal] of [
    ['a client grant on the helper', 'GRANT EXECUTE ON FUNCTION ' + HELPER + ' TO authenticated', 'REVOKE EXECUTE ON FUNCTION ' + HELPER + ' FROM authenticated'],
    ['anon on mark_draw_prize_seen', 'GRANT EXECUTE ON FUNCTION public.mark_draw_prize_seen(uuid) TO anon', 'REVOKE EXECUTE ON FUNCTION public.mark_draw_prize_seen(uuid) FROM anon']]) {
    await rows(db, breakIt)
    eq('9 RED: ' + name, (await red(db)).length, 1)
    await rows(db, heal)
  }
  for (const sig of SIGS) {
    const def = await val(db, "SELECT pg_get_functiondef('" + sig + "'::regprocedure)")
    // mark_draw_prize_seen does not call the helper: its break is the switch read ahead of the role, as 20261342 had it
    const broke = sig.includes('mark_draw')
      ? def.replace(/(\n\s*SELECT m\.role)/, "\n  IF private.part_mode(v_uid, 'draw') = 'off' THEN RAISE EXCEPTION 'PART_OFF'; END IF;$1").replace("'NOT_FOUND'", "'GONE'")
      : def.replace(/private\.draw_child_prize_open\(|NOT w\.is_test AND/g, m => m.startsWith('NOT') ? 'true AND' : 'private.draw_self_adult(')
    ok('9 RED anchor: ' + sig, broke !== def)
    await db.exec(broke)
    ok('9 RED: ' + sig.split('(')[0] + ' without the rule', (await red(db)).length >= 1)
    await db.exec(def)
  }
  eq('9: healed', await red(db), [])

  const u = await applyFile(db, dir(UNDO))
  ok('9: the held undo 20261349 still applies', u.ok, u)
  eq('9: it leaves the helper and the ledger row', [await val(db, "SELECT to_regprocedure('" + HELPER + "') IS NOT NULL"),
    await val(db, "SELECT count(*)::int FROM public.schema_migrations_applied WHERE filename = '" + OPEN + "'")], [true, 1])
  eq('9 undone: the rows are not required', await kept(db), 0)
  const u50 = await applyFile(db, dir('20261350_undo_checkin_parts.sql'))
  ok('9: then the held undo 20261350', u50.ok, u50)

  const again = await build({ open: false })
  ok('9: on a fresh copy', (await applyFile(again, dir(OPEN))).ok)
  ok('9: undo, then 20261342 again', (await applyFile(again, dir(UNDO))).ok && (await applyFile(again, dir(FWD))).ok)
  eq('9 re-applied without this file: required again', await kept(again), 1)
  ok('9: and red', (await red(again)).length > 0)
}

done()
