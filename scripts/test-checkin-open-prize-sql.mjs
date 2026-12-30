// 20261352 (an open prize stays visible, and its winner under 18 can still add a guardian, while the draw is off) against the PGlite harness
// (PostgreSQL 18; prod is 17.6).
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-checkin-open-prize-sql.mjs
// NOT evidence of: PostgREST, the app, or two concurrent sessions. Every person, place and prize is made up.
// Red first: NO_OPEN=1 leaves the migration out; OPEN_MUTANT='["from","to"]' runs a broken copy.
import { existsSync } from 'node:fs'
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
  eq('4: turned 18 before claim', await claim(db, dad, c), INVALID)
  await profile(db, kid, "date_of_birth = '" + TEEN + "'")
  await rows(db, 'DELETE FROM public.draw_age_flags')
  eq('4: control', (await claim(db, dad, c)).ok, true)
  await profile(db, kid, "date_of_birth = '" + ADULT + "'")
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
        out.push([name, who, (await prize(db, u)).map(({ week_id, expires_at, code: c, ...r }) => ({ ...r, code: c === null ? null : c === code })), await kinds(db, u)])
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

// ── 8. the file and verify_schema.sql ───────────────────────────────────────
ok('8: the migration file is there', existsSync(dir(OPEN)))
if (existsSync(dir(OPEN))) {
  const HELPER = 'private.draw_child_prize_open(uuid,timestamptz)'
  const SIGS = ['private.draw_my_prize(uuid,text,timestamptz)', 'private.guardian_gate(uuid,timestamptz)', 'private.guardian_confirm(uuid,boolean,timestamptz)',
    'private.guardian_claim(uuid,text,text,timestamptz)', 'private.guardian_mine(uuid,timestamptz)', 'public.mark_draw_prize_seen(uuid)']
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
    ok('8: refuses ' + name, !r.ok && re.test(r.msg), r)
    eq('8: ' + name + ': nothing left behind', await snap(db), pre)
    await db.exec(restore)
  }
  for (const sig of SIGS) {
    const def = await val(db, "SELECT pg_get_functiondef('" + sig + "'::regprocedure)")
    const foreign = def.replace(/(AS \$\w*\$)/, '$1\n-- someone else\n')
    if (foreign === def) throw new Error('foreign body anchor: ' + sig)
    await refusesWith('a foreign ' + sig.split('(')[0], foreign, def, /REFUSING: .* is not the text/)
  }
  await refusesWith('an existing helper with another body', "CREATE FUNCTION private.draw_child_prize_open(uuid, timestamptz) RETURNS boolean LANGUAGE sql AS 'SELECT true'",
    'DROP FUNCTION ' + HELPER, /already exists with another body/)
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
  ok('8 before apply: no error, all red', before.length === 5 && before.every(r => r.status === false), before)

  const first = await applyFile(db, dir(OPEN))
  ok('8: applies', first.ok, first)
  const up = await snap(db)
  eq('8: the switch did not move', up.mode, old.mode)
  eq('8: exactly one new function', up.fns.length - old.fns.length, 1)
  eq('8: six bodies changed, no grant or result', [up.fns.filter(f => old.fns.some(o => o.f === f.f && o.m !== f.m)).length,
    up.fns.filter(f => old.fns.some(o => o.f === f.f && (o.a !== f.a || o.r !== f.r))).length], [6, 0])
  ok('8: applies a second time', (await applyFile(db, dir(OPEN))).ok)
  eq('8: and changes nothing', await snap(db), up)
  const re = await applyFile(db, dir(GAPS))
  ok('8: 20261351 run again on top refuses', !re.ok && /REFUSING/.test(re.msg), re)
  eq('8: and changes nothing', await snap(db), up)

  eq('8 applied: all green', await red(db), [])
  eq('8 applied: the 20261351 rows stay green', await red(db, OLD_TOK), [])
  await db.exec('BEGIN')
  ok('8: the block on turning on lets this through', (await db.exec("UPDATE public.checkin_part_settings SET mode = 'on' WHERE part = 'draw'").then(() => true, () => false)))
  await db.exec('ROLLBACK')
  for (const [name, breakIt, heal] of [
    ['a client grant on the helper', 'GRANT EXECUTE ON FUNCTION ' + HELPER + ' TO authenticated', 'REVOKE EXECUTE ON FUNCTION ' + HELPER + ' FROM authenticated'],
    ['anon on mark_draw_prize_seen', 'GRANT EXECUTE ON FUNCTION public.mark_draw_prize_seen(uuid) TO anon', 'REVOKE EXECUTE ON FUNCTION public.mark_draw_prize_seen(uuid) FROM anon']]) {
    await rows(db, breakIt)
    eq('8 RED: ' + name, (await red(db)).length, 1)
    await rows(db, heal)
  }
  for (const sig of SIGS) {
    const def = await val(db, "SELECT pg_get_functiondef('" + sig + "'::regprocedure)")
    // mark_draw_prize_seen does not call the helper: its break is the switch read ahead of the role, as 20261342 had it
    const broke = sig.includes('mark_draw')
      ? def.replace(/(\n\s*SELECT m\.role)/, "\n  IF private.part_mode(v_uid, 'draw') = 'off' THEN RAISE EXCEPTION 'PART_OFF'; END IF;$1").replace("'NOT_FOUND'", "'GONE'")
      : def.replace(/private\.draw_child_prize_open\(|NOT w\.is_test AND/g, m => m.startsWith('NOT') ? 'true AND' : 'private.draw_self_adult(')
    ok('8 RED anchor: ' + sig, broke !== def)
    await db.exec(broke)
    ok('8 RED: ' + sig.split('(')[0] + ' without the rule', (await red(db)).length >= 1)
    await db.exec(def)
  }
  eq('8: healed', await red(db), [])

  const u = await applyFile(db, dir(UNDO))
  ok('8: the held undo 20261349 still applies', u.ok, u)
  eq('8: it leaves the helper and the ledger row', [await val(db, "SELECT to_regprocedure('" + HELPER + "') IS NOT NULL"),
    await val(db, "SELECT count(*)::int FROM public.schema_migrations_applied WHERE filename = '" + OPEN + "'")], [true, 1])
  eq('8 undone: the rows are not required', await kept(db), 0)
  const u50 = await applyFile(db, dir('20261350_undo_checkin_parts.sql'))
  ok('8: then the held undo 20261350', u50.ok, u50)

  const again = await build({ open: false })
  ok('8: on a fresh copy', (await applyFile(again, dir(OPEN))).ok)
  ok('8: undo, then 20261342 again', (await applyFile(again, dir(UNDO))).ok && (await applyFile(again, dir(FWD))).ok)
  eq('8 re-applied without this file: required again', await kept(again), 1)
  ok('8: and red', (await red(again)).length > 0)
}

done()
