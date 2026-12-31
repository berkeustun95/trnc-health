// 20261342 (tickets and the weekly draw) and its held undo 20261349, against the PGlite harness (PostgreSQL 18; prod is 17.6).
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-checkin-draw-sql.mjs
// NOT evidence of: PostgREST, pg_cron actually firing, or two concurrent sessions (PGlite is one connection: the advisory locks are read
// from pg_locks, never contended).
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as pjoin } from 'node:path'
import { createHash } from 'node:crypto'
import { build, q, rows, one, val, ok, eq, done, refused, person, lit, setMode, join, week, visit, tickets, link, applyFile, dir, read,
  PRIZE, ADMIN, GUEST, U, P, FWD, UNDO } from './lib/checkin-draw-fixture.mjs'

const TABLES = ['draw_tickets', 'draw_ticket_misses', 'draw_entrants', 'draw_cooldowns', 'draw_age_flags', 'draw_weeks', 'draw_log', 'draw_wins',
  'guardian_invites', 'guardian_links', 'guardian_attempts', 'guardian_pause']
const W = '2027-01-04', MON = '2027-01-11 08:00+00'   // Monday 10:00 in Cyprus (winter)
const WRITE_SIG = 'public.checkin_write(uuid,text,uuid,text,double precision,double precision,double precision,double precision,double precision)'
const thisWeek = db => val(db, `SELECT private.cyprus_week_start(private.cyprus_day(now()))::text`)
const checkIn = (db, u, place = 101) => q(db, u, `SELECT * FROM public.check_in('${P(place)}', 35.0, 33.0, 10)`)
const accept = (db, u) => rows(db, `SELECT public.accept_checkin_notice('2026-10-02')`, u)
const draw = (db, w, now, test = false) => val(db, `SELECT private.run_weekly_draw('${w}', ${test}, '${now}')`)
const winner = (db, w, test = false) => val(db, `SELECT d.user_id FROM public.draw_wins d JOIN public.draw_weeks x ON x.id = d.week_id WHERE x.week_start = '${w}' AND x.is_test = ${test}`)
const notes = (db, u) => rows(db, `SELECT type, title, body FROM public.notifications WHERE user_id = '${u}' ORDER BY created_at`)

// ── 1. shipped off ──────────────────────────────────────────────────────────
{
  const db = await build()
  const u = await person(db, 1)
  await accept(db, u)
  const w = await thisWeek(db)
  await week(db, w)
  await join(db, u)
  ok('1: check-in works with the draw off', (await checkIn(db, u)).ok)
  eq('1: no ticket while off', await tickets(db, u), 0)
  eq('1: status empty', (await q(db, u, 'SELECT * FROM public.get_draw_status()')).rows, [])
  eq('1: status empty for anon', (await q(db, 'anon', 'SELECT * FROM public.get_draw_status()')).rows, [])
  eq('1: rules NULL', await val(db, 'SELECT public.get_draw_rules()', 'anon'), null)
  eq('1: prize empty', (await q(db, u, 'SELECT * FROM public.get_my_prize()')).rows, [])
  await refused(db, '1: join PART_OFF', u, `SELECT public.join_draw('2026-12-30')`, /PART_OFF/)
  await refused(db, '1: guardian code PART_OFF', u, 'SELECT public.create_guardian_code()', /PART_OFF/)
  eq('1: draw waits', await draw(db, W, MON), 'waiting')
  eq('1: job does nothing', await val(db, `SELECT private.draw_job('2027-03-01 10:00+00')`), 0)
  eq('1: no misses', await val(db, 'SELECT count(*)::int FROM public.draw_ticket_misses'), 0)
  await refused(db, '1: no function sets the draw on', ADMIN, `SELECT public.admin_set_checkin_part('draw','on')`, /NEEDS_MIGRATION/)

  // ── 2. closed tables and closed functions, beside working ones ──
  for (const t of TABLES) for (const who of ['anon', u, ADMIN, 'service']) {
    await refused(db, `2: select ${t} as ${who}`, who, `SELECT * FROM public.${t}`, /permission denied/)
    await refused(db, `2: delete ${t} as ${who}`, who, `DELETE FROM public.${t}`, /permission denied/)
  }
  await refused(db, '2: forged ticket insert', u, `INSERT INTO public.draw_tickets (user_id, week_start, source, slot, is_test, checkin_id) VALUES ('${u}','${W}','checkin',1,false,'${U(5)}')`, /permission denied/)
  for (const who of ['anon', u, 'service']) {
    await refused(db, `2: grant_ticket as ${who}`, who, `SELECT private.grant_ticket('${U(5)}','checkin')`, /permission denied/)
    await refused(db, `2: run_weekly_draw as ${who}`, who, `SELECT private.run_weekly_draw('${W}', false, now())`, /permission denied/)
    await refused(db, `2: draw_job as ${who}`, who, `SELECT private.draw_job(now())`, /permission denied/)
    await refused(db, `2: draw_notify as ${who}`, who, `SELECT public.draw_notify('${u}','win_adult')`, /permission denied/)
    await refused(db, `2: checkin_write as ${who}`, who, `SELECT * FROM public.checkin_write('${u}','x','${P(1)}',NULL,35,33,35,33,10)`, /permission denied/)
  }
  ok('2: positive control, anon reads get_draw_rules', (await q(db, 'anon', 'SELECT public.get_draw_rules()')).ok)
  for (const who of ['anon', 'service']) await refused(db, `2: join as ${who}`, who, `SELECT public.join_draw('2026-12-30')`, /permission denied/)
  for (const fn of ['admin_list_prize_weeks()', `admin_run_test_draw('${W}')`, 'admin_list_draw_flags()', 'admin_list_draw_misses()', `admin_mark_prize_used('AAAAAAAA')`,
    `admin_clear_draw_flag('${u}')`, `admin_cancel_prize_code('${W}', false)`, `admin_publish_prize_week('${W}', false)`, `admin_cancel_prize_week('${W}', false, 'x')`,
    `admin_save_prize_week('${W}', false, ${PRIZE}, NULL, '2027-01-13')`]) {
    await refused(db, `2: ${fn} by a customer`, u, `SELECT public.${fn}`, /ADMIN_ONLY/)
    await refused(db, `2: ${fn} by anon`, 'anon', `SELECT public.${fn}`, /permission denied/)
  }
  ok('2: positive control, the admin list works', (await q(db, ADMIN, 'SELECT public.admin_list_prize_weeks()')).ok)
}

// ── 3. testers mode: test tickets through the real check_in ─────────────────
{
  const db = await build()
  const t = await person(db, 1), other = await person(db, 2)
  for (const u of [t, other]) { await accept(db, u); await join(db, u) }
  await setMode(db, 'testers')
  await rows(db, `INSERT INTO public.checkin_testers (user_id, added_by) VALUES ('${t}', '${ADMIN}')`)
  const w = await thisWeek(db)
  await week(db, w, true)
  await week(db, w, false)
  ok('3: tester checks in', (await checkIn(db, t)).ok)
  ok('3: non-tester checks in', (await checkIn(db, other)).ok)
  eq('3: tester has one TEST ticket (live_from not needed)', await rows(db, `SELECT is_test, source, week_start::text w FROM public.draw_tickets WHERE user_id='${t}'`), [{ is_test: true, source: 'checkin', w }])
  eq('3: non-tester has none', await tickets(db, other), 0)
  eq('3: re-check-in gives no second ticket', (await checkIn(db, t)).rows[0].already, true)
  eq('3: still one', await tickets(db, t), 1)
  eq('3: tester status', (await q(db, t, `SELECT tickets, eligibility FROM public.get_draw_status()`)).rows, [{ tickets: 1, eligibility: 'ok_self' }])
  eq('3: non-tester status empty', (await q(db, other, 'SELECT * FROM public.get_draw_status()')).rows, [])
  eq('3: Turkish prize', (await q(db, t, `SELECT prize FROM public.get_draw_status('Turkish')`)).rows[0].prize, 'Uydurma bir yemek')
  eq('3: missing language falls back to English', (await q(db, t, `SELECT prize FROM public.get_draw_status('Greek')`)).rows[0].prize, 'A made-up dinner')
  eq('3: admin test pick ignores only the week-over rule', await val(db, `SELECT public.admin_run_test_draw('${w}')`, ADMIN), 'drawn')
  eq('3: the tester won the test draw', await winner(db, w, true), t)
  eq('3: again', await val(db, `SELECT public.admin_run_test_draw('${w}')`, ADMIN), 'already')
  eq('3: the real draw of that week has no ticket from the test', await val(db, `SELECT count(*)::int FROM public.draw_tickets WHERE NOT is_test`), 0)
  eq('3: a test cooldown only', await rows(db, 'SELECT DISTINCT is_test FROM public.draw_cooldowns'), [{ is_test: true }])
  eq('3: tester sees the code', (await q(db, t, 'SELECT role, state, code ~ $$^[A-Z2-9]{8}$$ AS shaped FROM public.get_my_prize()')).rows, [{ role: 'winner', state: 'active', shaped: true }])
  await setMode(db, 'on', w)
  eq('3: a test win is not shown once the draw is real', (await q(db, t, 'SELECT * FROM public.get_my_prize()')).rows, [])
  eq('3: and does not pause the real draw', (await q(db, t, `SELECT eligibility, paused_until FROM public.get_draw_status()`)).rows, [{ eligibility: 'ok_self', paused_until: null }])
  for (const who of ['anon', GUEST])
    eq(`3: a guest (${who === 'anon' ? 'no session' : 'anonymous'}) reads the prize only`, (await q(db, who, 'SELECT prize, tickets, eligibility, paused_until FROM public.get_draw_status()')).rows,
      [{ prize: 'A made-up dinner', tickets: null, eligibility: null, paused_until: null }])
  eq('3: and has no prize to collect', (await q(db, GUEST, 'SELECT * FROM public.get_my_prize()')).rows, [])
  await refused(db, '3: test pick needs testers mode', ADMIN, `SELECT public.admin_run_test_draw('${w}')`, /NOT_TESTING/)
}

// ── 4. every lock and every excluded account, each beside a control ─────────
{
  const db = await build()
  const u = await person(db, 1)
  await join(db, u)
  await setMode(db, 'on', W)
  await week(db, W)
  eq('4: control', (await visit(db, u, '2027-01-04')).n, 1)
  let day = 5
  const locked = async (name, breakIt, fix) => {
    const d = `2027-01-0${day++}`
    await rows(db, breakIt)
    const v = await visit(db, u, d)
    eq(`4: ${name} alone stops the ticket`, v.n, 0)
    await rows(db, fix)
    eq(`4: control after ${name}`, await val(db, `SELECT private.grant_ticket('${v.id}','checkin','${d} 10:00+00')`), 1)
  }
  const S = `UPDATE public.checkin_part_settings SET`
  await locked('switch off', `${S} mode='off' WHERE part='draw'`, `${S} mode='on' WHERE part='draw'`)
  await locked('no start date', `${S} live_from=NULL WHERE part='draw'`, `${S} live_from='${W}' WHERE part='draw'`)
  await locked('start date later', `${S} live_from='2027-01-11' WHERE part='draw'`, `${S} live_from='${W}' WHERE part='draw'`)
  await locked('unpublished prize', `UPDATE public.draw_weeks SET published_at=NULL`, `UPDATE public.draw_weeks SET published_at=now()`)
  await locked('cancelled prize', `UPDATE public.draw_weeks SET outcome='cancelled'`, `UPDATE public.draw_weeks SET outcome=NULL`)
  await rows(db, 'DELETE FROM public.checkins')
  day = 4
  await locked('not joined', `DELETE FROM public.draw_entrants`, `INSERT INTO public.draw_entrants (user_id, rules_version) VALUES ('${u}','2026-12-30')`)
  await locked('old rules', `UPDATE public.draw_entrants SET rules_version='2020-01-01'`, `UPDATE public.draw_entrants SET rules_version='2026-12-30'`)

  let n = 10
  for (const [name, opts, patch] of [
    ['admin', { role: 'admin' }], ['provider', { role: 'provider' }], ['organizer', { role: 'organizer' }], ['estate_agent', { role: 'estate_agent' }],
    ['home_service_provider', { role: 'home_service_provider' }], ['guest', { anonymous: true }],
    ['banned', {}, `ugc_banned_until = '2028-01-01'`], ['age_ineligible', {}, `age_ineligible = true`],
    ['under 18 without guardian', { dob: '2012-01-01' }], ['no birth date without guardian', { dob: null }]]) {
    const x = await person(db, n++, opts)
    await join(db, x)
    if (patch) await rows(db, `UPDATE public.profiles SET ${patch} WHERE id='${x}'`)
    eq(`4: ${name} gets no ticket`, (await visit(db, x, '2027-01-04')).n, 0)
  }
  const inc = await person(db, n++); await join(db, inc)
  eq('4: beside them a joined adult customer', (await visit(db, inc, '2027-01-04')).n, 1)

  // Google place earns nothing
  const g = await val(db, `INSERT INTO public.checkins (user_id, google_place_id, checked_in_on, display_name_snapshot) VALUES ('${inc}','made-up-google-id-0000000000','2027-01-05','x') RETURNING id`)
  eq('4: a Google check-in gets no ticket', await val(db, `SELECT private.grant_ticket('${g}','checkin','2027-01-05 10:00+00')`), 0)

  // ── 5. caps, bonus, removal ──
  const c = await person(db, 40); await join(db, c)
  const made = []
  for (let i = 0; i < 11; i++) made.push(await visit(db, c, '2027-01-06', 101 + i))
  eq('5: ten a day, the 11th none', made.map(m => m.n), [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0])
  eq('5: no bonus on a capped check-in', await val(db, `SELECT private.grant_ticket('${made[10].id}','question','2027-01-06 10:00+00')`), 0)
  eq('5: bonus is two', await val(db, `SELECT private.grant_ticket('${made[0].id}','question','2027-01-06 10:00+00')`), 2)
  eq('5: bonus once', await val(db, `SELECT private.grant_ticket('${made[0].id}','question','2027-01-06 10:00+00')`), 0)
  eq('5: bonus does not count towards the cap', await tickets(db, c), 12)
  eq('5: next day counts afresh', (await visit(db, c, '2027-01-07')).n, 1)
  await rows(db, `DELETE FROM public.checkins WHERE id='${made[0].id}'`)
  eq('5: removing a check-in removes all three tickets', await tickets(db, c), 10)
  eq('5: and frees a slot', await val(db, `SELECT private.grant_ticket('${made[10].id}','checkin','2027-01-06 10:00+00')`), 1)
  const again = await visit(db, c, '2027-01-06', 101)
  eq('5: check in again at the removed place: capped again', again.n, 0)
  await refused(db, '5: one per place per day', 'pg', `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot) VALUES ('${c}','${P(102)}','2027-01-06','x')`, /duplicate key/)
  await refused(db, '5: unknown source', 'pg', `SELECT private.grant_ticket('${made[1].id}','gift')`, /BAD_SOURCE/)

  // the locks that serialise: shared week lock, exclusive person lock
  await db.exec('BEGIN')
  await visit(db, inc, '2027-01-08')
  eq('5: locks held by a grant', await rows(db, `SELECT mode, count(*)::int n FROM pg_locks WHERE locktype='advisory' GROUP BY mode ORDER BY mode`),
    [{ mode: 'ExclusiveLock', n: 1 }, { mode: 'ShareLock', n: 1 }])
  await db.exec('ROLLBACK')
}

// ── 6. a fault in the draw never breaks a check-in ──────────────────────────
{
  const db = await build()
  const u = await person(db, 1); await accept(db, u); await join(db, u)
  const w = await thisWeek(db)
  await setMode(db, 'on', w); await week(db, w)
  await rows(db, `ALTER TABLE public.draw_tickets ADD CONSTRAINT boom CHECK (false) NOT VALID`)
  const r = await checkIn(db, u)
  ok('6: check-in succeeds with a broken ticket table', r.ok && r.rows[0].already === false, r)
  eq('6: the miss is recorded', await rows(db, 'SELECT error_code FROM public.draw_ticket_misses'), [{ error_code: '23514' }])
  eq('6: the admin reads it', (await val(db, 'SELECT public.admin_list_draw_misses()', ADMIN)).length, 1)
  await rows(db, 'ALTER TABLE public.draw_ticket_misses ADD CONSTRAINT boom2 CHECK (false) NOT VALID')
  ok('6: check-in succeeds even when the miss cannot be written', (await checkIn(db, u, 102)).ok)
  await rows(db, 'ALTER TABLE public.draw_tickets DROP CONSTRAINT boom')
  ok('6: control, ticket again', (await checkIn(db, u, 103)).ok && await tickets(db, u) === 1)
}

// ── 7. days and weeks, through checkin_write with a clock ───────────────────
{
  const db = await build()
  const u = await person(db, 1); await join(db, u)
  await setMode(db, 'on', '2026-12-28')
  const def = await val(db, `SELECT pg_get_functiondef('${WRITE_SIG}'::regprocedure)`)
  ok('7: clock anchor', def.includes('now()'))
  const cases = [['Sunday 23:59:59 winter', '2027-01-10 21:59:59+00', '2027-01-10', W], ['Monday 00:00 winter', '2027-01-10 22:00:00+00', '2027-01-11', '2027-01-11'],
    ['Sunday 23:59:59 summer', '2027-07-11 20:59:59+00', '2027-07-11', '2027-07-05'], ['Monday 00:00 summer', '2027-07-11 21:00:00+00', '2027-07-12', '2027-07-12'],
    ['New Year', '2027-01-01 12:00+00', '2027-01-01', '2026-12-28'], ['28 Mar 2027 03:30 gap edge', '2027-03-28 01:30+00', '2027-03-28', '2027-03-22'],
    ['31 Oct 2027 first 03:30', '2027-10-31 00:30+00', '2027-10-31', '2027-10-25'], ['31 Oct 2027 second 03:30', '2027-10-31 01:30+00', '2027-10-31', '2027-10-25']]
  for (const w of new Set(cases.map(c => c[3]))) await week(db, w)
  let p = 101
  for (const [name, ts, day, wk] of cases) {
    await db.exec('BEGIN')
    await db.exec(def.replaceAll('now()', `'${ts}'::timestamptz`))
    const id = await val(db, `SELECT checkin_id FROM public.checkin_write('${u}','x','${P(p++)}',NULL,35.0,33.0,35.0,33.0,10)`)
    eq(`7: ${name}`, await one(db, `SELECT c.checked_in_on::text d, t.week_start::text w FROM public.checkins c JOIN public.draw_tickets t ON t.checkin_id=c.id WHERE c.id='${id}'`), { d: day, w: wk })
    await db.exec('ROLLBACK')
  }
}

// ── 8. the pure pick arithmetic ─────────────────────────────────────────────
{
  const db = await build()
  const R = 281474976710656n
  for (const n of [1n, 2n, 7n, 10n, 1000n]) {
    const lim = R / n * n
    const at = async v => { const x = await val(db, `SELECT private.draw_index(${v}, ${n})::text`); return x }
    eq(`8: n=${n} last accepted`, await at(lim - 1n), String(n - 1n))
    eq(`8: n=${n} zero`, await at(0n), '0')
    if (lim < R) { eq(`8: n=${n} first rejected`, await at(lim), null); eq(`8: n=${n} top rejected`, await at(R - 1n), null) }
  }
  for (const [a, b] of [['5', '0'], ['-1', '7'], [String(R), '7'], ['NULL', '7'], ['5', 'NULL']]) eq(`8: draw_index(${a},${b})`, await val(db, `SELECT private.draw_index(${a}, ${b})`), null)
  for (const [n, limit] of [[7, 27.86], [13, 39.13]]) {   // chi-square, p = 0.0001, n-1 degrees of freedom
    const c = await rows(db, `SELECT i::int i, count(*)::int n FROM (SELECT private.draw_index(private.random48(), ${n}) i FROM generate_series(1,100000)) x GROUP BY i ORDER BY i`)
    const chi = c.reduce((s, r) => s + (r.n - 100000 / n) ** 2 / (100000 / n), 0)
    ok(`8: 100000 picks over ${n}: all positions, chi-square ${chi.toFixed(1)} < ${limit}`, c.length === n && c.every(r => r.i !== null) && chi < limit, c)
    console.log(`   chi-square n=${n}: ${chi.toFixed(2)} (limit ${limit})`)
  }
  ok('8: no random() in the file', !/\brandom\(\)/.test(read(dir(FWD))))
}

// ── 9. the pick ─────────────────────────────────────────────────────────────
{
  const db = await build()
  await setMode(db, 'on', W)
  const a = await person(db, 1, { token: 'ExpoPushToken[made-up-1]', lang: 'Turkish' }), b = await person(db, 2), c = await person(db, 3)
  for (const u of [a, b, c]) await join(db, u)
  eq('9: no prize', await draw(db, W, MON), 'no_prize')
  await week(db, W, false, false)
  eq('9: unpublished', await draw(db, W, MON), 'no_prize')
  await rows(db, 'UPDATE public.draw_weeks SET published_at = now()')
  eq('9: Monday 09:59:59 is too early', await draw(db, W, '2027-01-11 07:59:59+00'), 'not_over')
  eq('9: zero tickets', await draw(db, W, MON), 'no_tickets')
  eq('9: zero tickets log', await one(db, `SELECT tickets_in_draw, winning_ticket_no, random_value FROM public.draw_log`), { tickets_in_draw: 0, winning_ticket_no: null, random_value: null })
  eq('9: again', await draw(db, W, MON), 'already')
  eq('9: no ticket after the week is closed', (await visit(db, a, '2027-01-04')).n, 0)

  // many tickets, with the excluded beside the included
  const W2 = '2027-01-11'
  await week(db, W2)
  for (const [u, d] of [[a, '2027-01-11'], [a, '2027-01-12'], [b, '2027-01-11'], [c, '2027-01-11']]) await visit(db, u, d)
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = '2028-01-01' WHERE id = '${b}'`)
  await rows(db, `INSERT INTO public.draw_age_flags (user_id, flagged_at) VALUES ('${c}', now())`)
  await rows(db, `UPDATE public.profiles SET date_of_birth = NULL WHERE id = '${c}'`)
  const mine = (await rows(db, `SELECT ticket_no::int n FROM public.draw_tickets WHERE user_id = '${a}' ORDER BY 1`)).map(r => r.n)
  await db.exec('BEGIN')
  await draw(db, W2, '2027-01-18 08:00+00')
  eq('9: the pick holds the week exclusively', await val(db, `SELECT count(*)::int FROM pg_locks WHERE locktype='advisory' AND mode='ShareLock'`), 0)
  ok('9: exclusive lock held', await val(db, `SELECT count(*)::int FROM pg_locks WHERE locktype='advisory' AND mode='ExclusiveLock'`) >= 1)
  await db.exec('ROLLBACK')
  eq('9: Monday, a week later', await draw(db, W2, '2027-01-18 08:00+00'), 'drawn')
  eq('9: the banned and the age-flagged are left out', await winner(db, W2), a)
  const log = await one(db, `SELECT tickets_in_draw, winning_ticket_no::int w, random_value::text r, tickets_digest FROM public.draw_log WHERE week_start='${W2}'`)
  eq('9: only the two eligible tickets counted', log.tickets_in_draw, 2)
  eq('9: winning number is at position random % n', log.w, mine[Number(BigInt(log.r) % 2n)])
  eq('9: digest of the ordered numbers', log.tickets_digest, createHash('sha256').update(mine.join(',')).digest('hex'))
  eq('9: winner paused four weeks from the draw day', await rows(db, `SELECT user_id, is_test, until::text FROM public.draw_cooldowns`), [{ user_id: a, is_test: false, until: '2027-02-15' }])
  eq('9: winner note is Turkish, no code, no prize', (await notes(db, a)).map(n => [n.type, n.title]), [['draw_win', 'Kazandın!']])
  const code = await val(db, 'SELECT code FROM public.draw_wins')
  ok('9: the code is in no notification', !(await rows(db, 'SELECT title, body FROM public.notifications')).some(n => (n.title + n.body).includes(code) || /made-up|Uydurma|Person/.test(n.title + n.body)))
  eq('9: a push went out', await val(db, `SELECT count(*)::int FROM public.push_log WHERE user_id='${a}' AND kind LIKE '%win%'`), 1)
  ok('9: admins are told', (await notes(db, ADMIN)).some(n => n.type === 'admin_alert' && /winner was picked/.test(n.body)))
  eq('9: run twice, one winner', [await draw(db, W2, '2027-01-18 09:00+00'), await val(db, 'SELECT count(*)::int FROM public.draw_wins')], ['already', 1])
  await week(db, '2027-01-18')
  eq('9: a paused winner earns no ticket', (await visit(db, a, '2027-01-18')).n, 0)
  eq('9: control', (await visit(db, await (async () => { const u = await person(db, 4); await join(db, u); return u })(), '2027-01-18')).n, 1)
  eq('9: after the pause', await val(db, `SELECT private.draw_eligibility('${a}', false, '2027-02-15 10:00+00')`), 'ok_self')

  // the log cannot be changed, also by the owner
  for (const s of ['UPDATE public.draw_log SET winning_ticket_no = 1', 'DELETE FROM public.draw_log', 'TRUNCATE public.draw_log'])
    await refused(db, `9: append only: ${s}`, 'pg', s, /append|only|DRAW_LOG/i)
}

// ── 10. the job: late, two weeks, one failing ───────────────────────────────
{
  const db = await build()
  await setMode(db, 'on', W)
  const a = await person(db, 1), b = await person(db, 2)
  for (const u of [a, b]) await join(db, u)
  for (const w of [W, '2027-01-11', '2027-01-18']) await week(db, w)
  await visit(db, a, '2027-01-04'); await visit(db, b, '2027-01-11'); await visit(db, b, '2027-01-18')
  await rows(db, `CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.week_start = '${W}' THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END $f$`)
  await rows(db, 'CREATE TRIGGER boom BEFORE INSERT ON public.draw_log FOR EACH ROW EXECUTE FUNCTION public.boom()')
  eq('10: the failing oldest week does not block the next', await val(db, `SELECT private.draw_job('2027-01-19 12:00+00')`), 1)
  eq('10: states', await rows(db, `SELECT week_start::text w, outcome, fault_code FROM public.draw_weeks ORDER BY 1`),
    [{ w: W, outcome: null, fault_code: 'P0001' }, { w: '2027-01-11', outcome: 'drawn', fault_code: null }, { w: '2027-01-18', outcome: null, fault_code: null }])
  await val(db, `SELECT private.draw_job('2027-01-19 13:00+00')`)
  eq('10: the admin is told of the fault once', (await notes(db, ADMIN)).filter(n => /failed/.test(n.body)).length, 1)
  await rows(db, 'DROP TRIGGER boom ON public.draw_log')
  await rows(db, `UPDATE public.data_jobs SET switchable = true, paused = true WHERE key = 'weekly-draw'`)
  eq('10: paused job does nothing', await val(db, `SELECT private.draw_job('2027-01-26 12:00+00')`), 0)
  await rows(db, `UPDATE public.data_jobs SET paused = false WHERE key = 'weekly-draw'`)
  eq('10: days late it still runs both', await val(db, `SELECT private.draw_job('2027-01-26 12:00+00')`), 2)
  eq('10: all closed', await val(db, `SELECT count(*)::int FROM public.draw_weeks WHERE outcome IS NULL`), 0)
  eq('10: cron and data_jobs', await rows(db, `SELECT jobname, schedule FROM cron.job WHERE jobname LIKE '%draw%' ORDER BY 1`),
    [{ jobname: 'draw-cleanup', schedule: '50 1 * * *' }, { jobname: 'weekly-draw', schedule: '34 * * * *' }])
}

// ── 11. admin: prize weeks, result, codes ───────────────────────────────────
{
  const db = await build()
  await setMode(db, 'on', W)
  const save = (w, prize = PRIZE, test = false, award = `date '${w}' + 9`, now = '2027-01-01 10:00+00') =>
    q(db, 'pg', `SELECT private.draw_save_week('${ADMIN}', '${w}', ${test}, ${prize}, 'Made-up cafe', ${award}, '${now}')`)
  const bad = async (name, r, re) => ok(name, !r.ok && re.test(r.msg), r)
  await bad('11: not a Monday', await save('2027-01-05'), /BAD_WEEK/)
  await bad('11: award inside the week', await save(W, PRIZE, false, `date '${W}' + 6`), /BAD_DATE/)
  await bad('11: English only', await save(W, `'{"English":"x"}'::jsonb`), /BAD_PRIZE/)
  await bad('11: an ISO language key', await save(W, `'{"English":"x","Turkish":"y","tr":"z"}'::jsonb`), /BAD_PRIZE/)
  await bad('11: saving a started real week', await save(W, PRIZE, false, `date '${W}' + 9`, '2027-01-03 22:00+00'), /WEEK_STARTED/)
  ok('11: saves on Sunday 23:59', (await save(W, PRIZE, false, `date '${W}' + 9`, '2027-01-03 21:59+00')).ok)
  await bad('11: publish from Monday 00:00 refused', await q(db, 'pg', `SELECT private.draw_publish_week('${ADMIN}','${W}',false,'2027-01-03 22:00+00')`), /WEEK_STARTED/)
  ok('11: publish on Sunday', (await q(db, 'pg', `SELECT private.draw_publish_week('${ADMIN}','${W}',false,'2027-01-03 20:00+00')`)).ok)
  await refused(db, '11: cancel needs a reason', ADMIN, `SELECT public.admin_cancel_prize_week('${W}', false, ' ')`, /REASON_NEEDED/)
  ok('11: the public save works for a future week', (await q(db, ADMIN, `SELECT public.admin_save_prize_week('2030-01-07', false, ${PRIZE}, NULL, '2030-01-16')`)).ok)
  ok('11: public publish', (await q(db, ADMIN, `SELECT public.admin_publish_prize_week('2030-01-07', false)`)).ok)
  ok('11: public cancel', (await q(db, ADMIN, `SELECT public.admin_cancel_prize_week('2030-01-07', false, 'made up')`)).ok)
  await refused(db, '11: a cancelled week is final', ADMIN, `SELECT public.admin_publish_prize_week('2030-01-07', false)`, /LOCKED/)

  const a = await person(db, 1), b = await person(db, 2)
  await join(db, a); await join(db, b)
  await visit(db, a, '2027-01-04', 101, '2027-01-04 10:00+00')
  await rows(db, `UPDATE public.draw_entrants SET rules_version = 'x' WHERE user_id = '${b}'`)
  await rows(db, `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot) VALUES ('${b}','${P(101)}','2027-01-04','x')`)
  eq('11: drawn', await draw(db, W, MON), 'drawn')
  const list = (await val(db, 'SELECT public.admin_list_prize_weeks()', ADMIN)).find(x => x.week_start === W)
  eq('11: the list row', [list.outcome, list.tickets, list.tickets_in_draw, list.winner.name, list.winner.needs_guardian, list.winner.banned, list.winner.family_warning, list.winner_left],
    ['drawn', 1, 1, 'Person1 Family', false, false, false, false])
  const code = await val(db, 'SELECT code FROM public.draw_wins')
  ok('11: the list carries no code and no e-mail', !JSON.stringify(list).includes(code) && !/@|email/.test(JSON.stringify(list)))
  await refused(db, '11: cancel a code of a person who is not banned', ADMIN, `SELECT public.admin_cancel_prize_code('${W}', false)`, /NOT_BANNED/)
  await refused(db, '11: wrong code', ADMIN, `SELECT public.admin_mark_prize_used('AAAAAAAA')`, /NOT_FOUND/)
  // the code works until 23:59 Cyprus time on the 14th day after the draw
  const useAt = at => q(db, 'pg', `SELECT private.draw_mark_used('${ADMIN}','${code}', ${at})`)
  for (const [name, at] of [['14 days at 10:00', `'${MON}'::timestamptz + interval '14 days'`], ['23:59 on the last day', `'2027-01-25 21:59+00'`]]) {
    ok(`11: still valid, ${name}`, (await useAt(at)).ok)
    await rows(db, 'UPDATE public.draw_wins SET used_at = NULL, used_by = NULL')
  }
  await bad('11: expired at 00:00 after the last day', await useAt(`'2027-01-25 22:00+00'`), /EXPIRED/)
  await rows(db, `UPDATE public.draw_wins SET expires_at = now() + interval '1 day'`)
  ok('11: mark used, lower case accepted', (await q(db, ADMIN, `SELECT public.admin_mark_prize_used('${code.toLowerCase()}')`)).ok)
  await refused(db, '11: twice', ADMIN, `SELECT public.admin_mark_prize_used('${code}')`, /ALREADY_USED/)
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = now() + interval '1 year' WHERE id = '${a}'`)
  await refused(db, '11: a used code cannot be cancelled', ADMIN, `SELECT public.admin_cancel_prize_code('${W}', false)`, /ALREADY_USED/)
  await rows(db, `UPDATE public.draw_wins SET used_at = NULL`)
  ok('11: cancel a banned winner code', (await q(db, ADMIN, `SELECT public.admin_cancel_prize_code('${W}', false)`)).ok)
  eq('11: state', (await val(db, 'SELECT public.admin_list_prize_weeks()', ADMIN)).find(x => x.week_start === W).winner.code_state, 'cancelled')
  eq('11: gone from the winner', (await q(db, a, 'SELECT * FROM public.get_my_prize()')).rows, [])
  eq('11: another customer never saw it', (await q(db, b, 'SELECT * FROM public.get_my_prize()')).rows, [])
}

// ── 12. seen, and the clean-up ──────────────────────────────────────────────
{
  const db = await build()
  await setMode(db, 'on', W)
  const a = await person(db, 1), b = await person(db, 2)
  await join(db, a)
  await week(db, W)
  await visit(db, a, '2027-01-04')
  await draw(db, W, MON)
  await rows(db, `UPDATE public.draw_wins SET expires_at = now() + interval '1 day'`)
  const id = await val(db, 'SELECT id FROM public.draw_weeks')
  await refused(db, '12: another person cannot mark it', b, `SELECT public.mark_draw_prize_seen('${id}')`, /NOT_FOUND/)
  eq('12: unseen', (await q(db, a, 'SELECT seen FROM public.get_my_prize()')).rows, [{ seen: false }])
  ok('12: mark', (await q(db, a, `SELECT public.mark_draw_prize_seen('${id}')`)).ok)
  eq('12: seen', (await q(db, a, 'SELECT seen FROM public.get_my_prize()')).rows, [{ seen: true }])
  await rows(db, `SELECT private.draw_cleanup('2027-03-01 01:50+00')`)
  eq('12: day 56: tickets kept (90 days), cooldown gone', [await tickets(db, a), await val(db, 'SELECT count(*)::int FROM public.draw_cooldowns')], [1, 0])
  await rows(db, `UPDATE public.draw_wins SET expires_at = '2027-01-25'`)
  await rows(db, `SELECT private.draw_cleanup('2027-06-01 01:50+00')`)
  eq('12: after 90 days tickets go, the code is emptied, the log stays',
    [await tickets(db, a), await val(db, 'SELECT code FROM public.draw_wins'), await val(db, 'SELECT count(*)::int FROM public.draw_log')], [0, null, 1])
}

// ── 13. account deletion in every state ─────────────────────────────────────
{
  const db = await build()
  await setMode(db, 'on', W)
  const holder = await person(db, 1), win = await person(db, 2), kid = await person(db, 3, { dob: '2012-05-05' }), adult = await person(db, 4), inviter = await person(db, 5, { dob: '2012-05-05' })
  const boss2 = await person(db, 6, { role: 'admin' })
  for (const u of [holder, win, kid]) await join(db, u)
  await link(db, kid, adult)
  await rows(db, `INSERT INTO public.guardian_invites (code, child_id, created_at, expires_at, claimed_by, claimed_at) VALUES ('123456','${inviter}', now(), now() + interval '1 day', '${adult}', now())`)
  await rows(db, `INSERT INTO public.guardian_attempts (user_id, at) VALUES ('${adult}', now())`)
  await rows(db, `INSERT INTO public.draw_age_flags (user_id, flagged_at, cleared_at, cleared_by) VALUES ('${holder}', now(), now(), '${ADMIN}')`)
  await rows(db, `INSERT INTO public.checkin_testers (user_id, added_by) VALUES ('${holder}', '${ADMIN}')`)
  await week(db, W)
  await visit(db, win, '2027-01-04')
  eq('13: drawn', await draw(db, W, MON), 'drawn')
  await week(db, '2027-01-11')
  await visit(db, holder, '2027-01-11'); await visit(db, kid, '2027-01-11')
  await rows(db, `UPDATE public.draw_wins SET expires_at = now() + interval '1 day'`)
  await rows(db, `UPDATE public.draw_weeks SET updated_by = '${ADMIN}'`)
  await val(db, `SELECT private.draw_mark_used('${ADMIN}', (SELECT code FROM public.draw_wins), now())`)
  const del = async (name, u) => {
    const r = await q(db, u, 'SELECT public.delete_own_account()')
    ok(`13: ${name} can delete the account`, r.ok, r)
    eq(`13: ${name} is gone`, await val(db, `SELECT count(*)::int FROM public.profiles WHERE id='${u}'`), 0)
  }
  await del('a ticket holder', holder)
  eq('13: tickets gone with it', await tickets(db, holder), 0)
  await del('the winner, after use', win)
  eq('13: win gone, log stays without a user id', [await val(db, 'SELECT count(*)::int FROM public.draw_wins'), await val(db, 'SELECT count(*)::int FROM public.draw_log'),
    (await rows(db, `SELECT column_name FROM information_schema.columns WHERE table_name='draw_log' AND column_name ~ 'user'`)).length], [0, 1, 0])
  eq('13: the admin list says the winner left', (await val(db, 'SELECT public.admin_list_prize_weeks()', ADMIN)).find(x => x.week_start === W).winner_left, true)
  await del('a guardian with a claimed invite', adult)
  eq('13: the teen is told', (await notes(db, kid)).map(n => n.type), ['guardian_ended'])
  eq('13: the invite she claimed does not wait for nobody', await val(db, `SELECT count(*)::int FROM public.guardian_invites WHERE claimed_by = '${adult}'`), 0)
  eq('13: the attempt stays counted', await val(db, `SELECT count(*)::int FROM public.guardian_attempts`), 1)
  await del('a child', kid)
  await del('a teen with an open invite', inviter)
  await del('an admin who marked a code used', ADMIN)
  ok('13: positive control, another admin reads the list', (await q(db, boss2, 'SELECT public.admin_list_prize_weeks()')).ok)
}

// ── 14. undo, and apply again ───────────────────────────────────────────────
{
  const db = await build({ apply: false })
  const snap = async () => ({
    fns: await rows(db, `SELECT p.oid::regprocedure::text f, md5(p.prosrc) m, coalesce(p.proacl::text,'-') a FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private') ORDER BY 1`),
    rel: await rows(db, `SELECT c.relname, coalesce(c.relacl::text,'-') a, c.relrowsecurity r FROM pg_class c WHERE c.relnamespace='public'::regnamespace ORDER BY 1`),
    trg: await rows(db, `SELECT tgrelid::regclass::text t, tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1,2`),
    cron: await rows(db, `SELECT jobname, schedule FROM cron.job ORDER BY 1`), jobs: await rows(db, `SELECT key FROM public.data_jobs ORDER BY 1`),
  })
  const before = await snap()
  ok('14: applies', (await applyFile(db, dir(FWD))).ok)
  const after = await snap()
  ok('14: applies a second time', (await applyFile(db, dir(FWD))).ok)
  eq('14: the second apply changes nothing', await snap(), after)
  const refuse = async (name, setup, restore, re) => {
    await rows(db, setup)
    const r = await applyFile(db, dir(UNDO))
    ok(`14: undo refuses ${name}`, !r.ok && re.test(r.msg), r)
    await rows(db, restore)
  }
  await refuse('while the draw is on', `UPDATE public.checkin_part_settings SET mode='on' WHERE part='draw'`, `UPDATE public.checkin_part_settings SET mode='off' WHERE part='draw'`, /the draw is on/)
  await refuse('with a real result on record', `INSERT INTO public.draw_log (week_start, is_test, tickets_in_draw, drawn_at, tickets_digest) VALUES ('${W}', false, 0, now(), 'x')`,
    `ALTER TABLE public.draw_log DISABLE TRIGGER draw_log_no_change`, /real tickets or a real draw result/)
  await rows(db, 'DELETE FROM public.draw_log'); await rows(db, 'ALTER TABLE public.draw_log ENABLE TRIGGER draw_log_no_change')
  await refuse('while a later file is applied', `INSERT INTO public.schema_migrations_applied (filename) VALUES ('20261343_checkin_questions.sql')`,
    `DELETE FROM public.schema_migrations_applied WHERE filename = '20261343_checkin_questions.sql'`, /undo the later files first/)
  const u = await applyFile(db, dir(UNDO))
  ok('14: undo applies', u.ok, u)
  const back = await snap()
  for (const k of ['fns', 'rel', 'trg', 'cron', 'jobs']) eq(`14: ${k} equal to before`, back[k], before[k])
  const u2 = await applyFile(db, dir(UNDO))
  ok('14: a second undo refuses', !u2.ok && /not recorded/.test(u2.msg), u2)
  ok('14: apply again', (await applyFile(db, dir(FWD))).ok)
  eq('14: same as the first apply', await snap(), after)

  // the refusal of a changed checkin_write, and red first for two guards
  const d2 = await build({ apply: false })
  await d2.exec((await val(d2, `SELECT pg_get_functiondef('${WRITE_SIG}'::regprocedure)`)).replace('-- Already here today', '-- Already here todayX'))
  const r = await applyFile(d2, dir(FWD))
  ok('14: a changed checkin_write is refused', !r.ok && /checkin_write is not the text/.test(r.msg), r)
  const mutant = (from, to) => {
    const s = read(dir(FWD)); if (!s.includes(from)) throw new Error(`anchor not found: ${from}`)
    const p = pjoin(mkdtempSync(pjoin(tmpdir(), 'dr-')), FWD); writeFileSync(p, s.replace(from, () => to)); return p
  }
  for (const [name, from, to, re] of [
    ['a client grant on a draw function', `('private.grant_ticket(uuid,text,timestamptz)', ''),`, `('private.grant_ticket(uuid,text,timestamptz)', 'authenticated'),`, /expected/],
    ['a table without RLS', '-- verification:begin', 'ALTER TABLE public.draw_wins DISABLE ROW LEVEL SECURITY;\n-- verification:begin', /RLS is not on/]]) {
    const d3 = await build({ apply: false })
    const m = await applyFile(d3, mutant(from, to))
    // the first mutant changes the grants block only; the verification list still says nobody
    ok(`14 RED: ${name} is caught`, !m.ok && re.test(m.msg), m)
  }
}

// ── 14b. an empty or missing prize translation reads as English ─────────────
{
  const db = await build()
  const w = await thisWeek(db)
  await setMode(db, 'on', w)
  const u = await person(db, 1)
  await join(db, u)
  // Turkish filled (the control), Greek empty, French blank, German missing
  const prize = lit(JSON.stringify({ English: 'A made-up dinner', Turkish: 'Uydurma bir yemek', Greek: '', French: '   ' })) + '::jsonb'
  await rows(db, `INSERT INTO public.draw_weeks (week_start, is_test, prize_i18n, award_on, published_at) VALUES ('${w}', false, ${prize}, date '${w}' + 9, '2026-12-01')`)
  await visit(db, u, w)
  eq('14b: drawn', await draw(db, w, '2099-01-01 10:00+00'), 'drawn')
  const CASES = [['Turkish', 'filled (control)', 'Uydurma bir yemek'], ['Greek', 'empty', 'A made-up dinner'], ['French', 'blank', 'A made-up dinner'],
    ['German', 'missing', 'A made-up dinner'], ['Klingon', 'unknown language', 'A made-up dinner']]
  for (const [lang, name, want] of CASES) {
    eq(`14b status, ${name}`, (await q(db, u, `SELECT prize FROM public.get_draw_status('${lang}')`)).rows, [{ prize: want }])
    eq(`14b my prize, ${name}`, (await q(db, u, `SELECT prize FROM public.get_my_prize('${lang}')`)).rows, [{ prize: want }])
  }
  // the same through the profile's language, with no argument
  await rows(db, `UPDATE public.profiles SET preferred_language = 'French' WHERE id = '${u}'`)
  eq('14b: profile language, blank, status', (await q(db, u, 'SELECT prize FROM public.get_draw_status()')).rows, [{ prize: 'A made-up dinner' }])
  eq('14b: profile language, blank, my prize', (await q(db, u, 'SELECT prize FROM public.get_my_prize()')).rows, [{ prize: 'A made-up dinner' }])
}

// ── 15. verify_schema.sql ───────────────────────────────────────────────────
{
  const VERIFY = read(dir('../verify_schema.sql'))
  const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
  const TOK = cut('  -- 1342-BEGIN', '  -- 1349-END')
  const FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
  const tokens = async d => { const r = await q(d, 'pg', `SELECT migration, object, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${TOK}\n) z`); return r.ok ? r.rows : [{ migration: 'ERROR', status: r.msg }] }
  const redOnes = t => t.filter(r => r.migration === '20261342_checkin_draw' && r.status !== true).length
  const kept = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES ('H','20261342_checkin_draw','x','OK'), ('H','20261349_undo_checkin_draw','x','OK')) ${FILTER} ORDER BY r.migration`)).rows.length
  const writers = async d => val(d, `SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosrc ~* 'insert\\s+into\\s+(public\\.)?notifications\\M'`)

  const d = await build({ apply: false })
  const before = await tokens(d)
  ok('15 before apply: no error, the six 1342 tokens red, the undo token pending-green', before.length === 7 && redOnes(before) === 6 && before[6].status === true, before)
  eq('15 before apply: rows required', await kept(d), 2)
  const w0 = await writers(d)
  ok('15: applies', (await applyFile(d, dir(FWD))).ok)
  const up = await tokens(d)
  ok('15 applied: every token green', up.every(r => r.status === true), up)
  eq('15: exactly one new public notification writer, as the 1066 token counts it', (await writers(d)) - w0, 1)
  ok('15: and it uses the 4-column INSERT the 1066 token demands', await val(d, `SELECT prosrc LIKE '%INSERT INTO public.notifications (user_id, title, body, type%) VALUES%' FROM pg_proc WHERE proname='draw_notify'`))
  for (const [name, breakIt, heal] of [
    ['a client grant on a draw table', 'GRANT SELECT ON public.draw_wins TO authenticated', 'REVOKE SELECT ON public.draw_wins FROM authenticated'],
    ['a client grant on grant_ticket', 'GRANT EXECUTE ON FUNCTION private.grant_ticket(uuid,text,timestamptz) TO authenticated', 'REVOKE EXECUTE ON FUNCTION private.grant_ticket(uuid,text,timestamptz) FROM authenticated'],
    ['the append-only trigger off', 'ALTER TABLE public.draw_log DISABLE TRIGGER draw_log_no_change', 'ALTER TABLE public.draw_log ENABLE TRIGGER draw_log_no_change'],
    ['a job missing', `DELETE FROM public.data_jobs WHERE key='draw-cleanup'`, `INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort) VALUES ('draw-cleanup','cron_sql','retention',ARRAY['draw-cleanup'],NULL,false,interval '36 hours',71)`]]) {
    await rows(d, breakIt)
    eq(`15 RED: ${name} turns one token red`, redOnes(await tokens(d)), 1)
    await rows(d, heal)
  }
  ok('15: undo applies', (await applyFile(d, dir(UNDO))).ok)
  const down = await tokens(d)
  ok('15 undone: the undo-state token is green', down.at(-1).migration === '20261349_undo_checkin_draw' && down.at(-1).status === true, down)
  eq('15 undone: the 1342 rows are filtered, the undo row stays', await kept(d), 1)
}

// ── 16. rules, family warning, the notices ──────────────────────────────────
{
  const db = await build()
  await setMode(db, 'testers')
  const a = await person(db, 1), b = await person(db, 2, { dob: '2011-06-01' })
  await rows(db, `INSERT INTO public.checkin_testers (user_id, added_by) VALUES ('${a}', '${ADMIN}')`)
  eq('16: a tester reads the shown constants only', Object.entries(await val(db, 'SELECT public.get_draw_rules()', a)).sort(),
    Object.entries({ bonus_tickets: 2, tickets_per_day: 10, code_days: 14, cooldown_weeks: 4, max_teens: 3, invite_hours: 24, rules_version: '2026-12-30', consent_version: '2026-12-30' }).sort())

  await week(db, W, true)
  await join(db, a)
  await link(db, b, a)
  await visit(db, a, '2027-01-04', 101, '2027-01-04 10:00+00')
  await rows(db, `INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot, created_at)
    VALUES ('${b}','${P(101)}','2027-01-04','x','2027-01-04 10:11+00')`)
  eq('16: drawn', await val(db, `SELECT private.run_weekly_draw('${W}', true, '2027-01-11 08:00+00')`), 'drawn')
  const warn = async () => (await val(db, 'SELECT public.admin_list_prize_weeks()', ADMIN))[0].winner.family_warning
  eq('16: family at the same place 11 minutes apart is not flagged', await warn(), false)
  await rows(db, `UPDATE public.checkins SET created_at = '2027-01-04 10:09+00' WHERE user_id = '${b}'`)
  eq('16: 9 minutes apart is flagged', await warn(), true)

  const LANGS = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']
  const KINDS = ['win_adult', 'win_child', 'win_guardian', 'guardian_request', 'guardian_ended']
  const seen = {}, titles = {}
  let n = 20
  for (const lang of [...LANGS, 'Klingon']) {
    const u = await person(db, n++, { lang: LANGS.includes(lang) ? lang : null })
    for (const k of KINDS) {
      await rows(db, `DELETE FROM public.notifications WHERE user_id = '${u}'`)
      await rows(db, `SELECT public.draw_notify('${u}', '${k}')`)
      const note = await rows(db, `SELECT type, title, body FROM public.notifications WHERE user_id = '${u}'`)
      eq(`16: one notice, ${lang} ${k}`, note.map(x => x.type), [k.startsWith('win') ? 'draw_win' : k])
      seen[`${lang}/${k}`] = note[0]?.body
      titles[`${lang}/${k}`] = note[0]?.title
    }
  }
  // the draw is picked on the Monday after its week: no body may say "this week"
  const WIN = {
    English: 'You won the weekly draw. Open ADA to see your prize code.', Turkish: 'Haftalık çekilişi kazandın. Ödül kodunu görmek için ADA\'yı aç.',
    Arabic: 'فزت في السحب الأسبوعي. افتح ADA لرؤية رمز جائزتك.', Russian: 'Вы выиграли еженедельный розыгрыш. Откройте ADA, чтобы увидеть код приза.',
    Greek: 'Κερδίσατε την εβδομαδιαία κλήρωση. Ανοίξτε το ADA για να δείτε τον κωδικό του δώρου.', French: 'Vous avez gagné le tirage hebdomadaire. Ouvrez ADA pour voir votre code du lot.',
    Spanish: 'Has ganado el sorteo semanal. Abre ADA para ver tu código de premio.', German: 'Du hast die wöchentliche Verlosung gewonnen. Öffne ADA, um deinen Gewinncode zu sehen.',
    Persian: 'شما برنده قرعه‌کشی هفتگی شدید. برای دیدن کد جایزه ADA را باز کنید.' }
  const CHILD = {
    English: 'You won the weekly draw. Your guardian has the prize code.', Turkish: 'Haftalık çekilişi kazandın. Ödül kodu velinde.',
    Arabic: 'فزت في السحب الأسبوعي. رمز الجائزة لدى ولي أمرك.', Russian: 'Ты выиграл(а) еженедельный розыгрыш. Код приза у твоего опекуна.',
    Greek: 'Κέρδισες την εβδομαδιαία κλήρωση. Τον κωδικό του δώρου τον έχει ο κηδεμόνας σου.', French: 'Tu as gagné le tirage hebdomadaire. C\'est ton responsable légal qui a le code du lot.',
    Spanish: 'Has ganado el sorteo semanal. Tu tutor tiene el código del premio.', German: 'Du hast die wöchentliche Verlosung gewonnen. Den Gewinncode hat deine erziehungsberechtigte Person.',
    Persian: 'تو برنده قرعه‌کشی هفتگی شدی. کد جایزه پیش ولی توست.' }
  for (const l of LANGS) {
    eq(`16: ${l} win_adult text`, seen[`${l}/win_adult`], WIN[l])
    eq(`16: ${l} win_child text`, seen[`${l}/win_child`], CHILD[l])
  }
  for (const [key, want] of Object.entries({
    'English/win_guardian': 'The teen you are guardian of won the weekly draw. Open ADA to see the prize code.',
    'Turkish/win_guardian': 'Velisi olduğun genç haftalık çekilişi kazandı. Ödül kodunu görmek için ADA\'yı aç.',
    'Arabic/win_guardian': 'المراهق الذي أنت ولي أمره فاز في السحب الأسبوعي. افتح ADA لرؤية رمز الجائزة.',
    'Russian/win_guardian': 'Подросток под вашей опекой выиграл еженедельный розыгрыш. Откройте ADA, чтобы увидеть код приза.',
    'Russian/guardian_ended': 'Привязка «подросток — опекун» отменена.',
    'Arabic/guardian_ended': 'انتهى الارتباط بين ولي الأمر والمراهق.',
    'French/guardian_ended': 'Le lien avec le responsable légal a pris fin.' })) eq(`16: ${key} text`, seen[key], want)
  eq('16: Russian guardian_ended title', titles['Russian/guardian_ended'], 'Привязка опекуна отменена')
  eq('16: German guardian_request title', titles['German/guardian_request'], 'Anfrage: Erziehungsberechtigung')
  for (const k of KINDS) {
    eq(`16: ${k} has nine different bodies`, new Set(LANGS.map(l => seen[`${l}/${k}`])).size, 9)
    eq(`16: ${k} falls back to English`, seen[`Klingon/${k}`], seen[`English/${k}`])
  }
}

// ── one ticket, and the only holder leaving ─────────────────────────────────
{
  const db = await build()
  await setMode(db, 'on', W); await week(db, W)
  const a = await person(db, 1); await join(db, a)
  await visit(db, a, W)
  eq('one ticket in the week: there is exactly one', await val(db, 'SELECT count(*)::int FROM public.draw_tickets'), 1)
  eq('one ticket in the week: drawn', await draw(db, W, MON), 'drawn')
  eq('one ticket in the week: it wins', await winner(db, W), a)
}
{
  const db = await build()
  await setMode(db, 'on', W); await week(db, W)
  const a = await person(db, 1); await join(db, a)
  await visit(db, a, W)
  eq('holder leaves: had the one ticket', await tickets(db, a), 1)
  const r = await q(db, a, 'SELECT public.delete_own_account()')
  ok('holder leaves: account deleted', r.ok, r)
  eq('holder leaves: no_tickets', await draw(db, W, MON), 'no_tickets')
  eq('holder leaves: no win', await val(db, 'SELECT count(*)::int FROM public.draw_wins'), 0)
}

done()
