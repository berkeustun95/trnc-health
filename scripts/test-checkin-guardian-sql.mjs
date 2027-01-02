// 20261342, the guardian link and the birth-date note, against the PGlite harness. Every person and code here is made up.
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-checkin-guardian-sql.mjs
// NOT evidence of: PostgREST, two concurrent sessions, or prod's other profiles triggers.
import { build, q, rows, one, val, ok, eq, done, refused, person, setMode, join, week, visit, tickets, link, ADMIN, GUEST } from './lib/checkin-draw-fixture.mjs'

const W = '2027-01-04', MON = '2027-01-11 08:00+00'
const TEEN = '2012-05-05'
const jv = async (db, who, sql) => { const r = await q(db, who, `SELECT ${sql} AS v`); return r.ok ? r.rows[0].v : { error: r.msg } }
const make = (db, teen) => jv(db, teen, 'public.create_guardian_code()')
const claim = (db, adult, c, consent = '2026-12-30') => jv(db, adult, `public.claim_guardian_code('${c}', '${consent}')`)
const confirm = (db, teen, yes = true) => jv(db, teen, `public.confirm_guardian(${yes})`)
const mine = async (db, u) => (await q(db, u, 'SELECT * FROM public.get_my_guardian_links()')).rows
const elig = (db, u, now = '2027-01-05 10:00+00') => val(db, `SELECT private.draw_eligibility('${u}', false, '${now}')`)
const notes = async (db, u) => (await rows(db, `SELECT type FROM public.notifications WHERE user_id = '${u}' ORDER BY created_at`)).map(r => r.type)
const INVALID = JSON.stringify({ ok: false, code: 'INVALID' })

async function world() {
  const db = await build()
  await setMode(db, 'on', W)
  return db
}
let next = 1
const P_ = (db, opts) => person(db, next++, opts)
const teen = (db, o = {}) => P_(db, { dob: TEEN, ...o })
const adult = (db, o = {}) => P_(db, o)

// ── 1. who may make a code, and the happy path ──────────────────────────────
{
  const db = await world()
  const kid = await teen(db, { name: 'Deniz', token: 'ExpoPushToken[made-up-k]' }), mum = await adult(db, { name: 'Selin', lang: 'Turkish' }), other = await adult(db)
  await refused(db, '1: adult needs no code', mum, 'SELECT public.create_guardian_code()', /NOT_NEEDED/)
  await refused(db, '1: guest', GUEST, 'SELECT public.create_guardian_code()', /AUTH_REQUIRED/)
  await refused(db, '1: anon', 'anon', 'SELECT public.create_guardian_code()', /permission denied/)
  await refused(db, '1: admin', ADMIN, 'SELECT public.create_guardian_code()', /NOT_OPEN/)
  for (const role of ['provider', 'organizer', 'estate_agent', 'home_service_provider'])
    await refused(db, `1: ${role} cannot be a teen`, await teen(db, { role }), 'SELECT public.create_guardian_code()', /NOT_OPEN/)
  const banned = await teen(db)
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = '2030-01-01' WHERE id = '${banned}'`)
  await refused(db, '1: banned', banned, 'SELECT public.create_guardian_code()', /BANNED/)

  const c = await make(db, kid)
  ok('1: the teen gets a six digit code for 24 hours', c.ok === true && /^\d{6}$/.test(c.code) && Math.abs(Date.parse(c.expires_at) - Date.now() - 864e5) < 6e4, c)
  eq('1: the teen sees their own code', (await mine(db, kid)).map(r => [r.kind, r.code]), [['code', c.code]])
  await join(db, kid)
  eq('1: before any link', await elig(db, kid), 'needs_guardian')

  eq('1: the adult sees ONE letter', await claim(db, mum, c.code), { ok: true, child_initial: 'D' })
  eq('1: teen sees who is waiting', (await mine(db, kid)).map(r => [r.kind, r.other_name, r.code]), [['waiting', 'Selin', null]])
  eq('1: adult sees a claimed row with one letter and no code', (await mine(db, mum)).map(r => [r.kind, r.other_name, r.code]), [['claimed', 'D', null]])
  eq('1: no link without the teen saying yes', await val(db, 'SELECT count(*)::int FROM public.guardian_links'), 0)
  eq('1: still needs a guardian', await elig(db, kid), 'needs_guardian')
  eq('1: the teen is told', await notes(db, kid), ['guardian_request'])
  eq('1: yes', await confirm(db, kid), { ok: true, linked: true })
  eq('1: linked', await elig(db, kid), 'ok_guardian')
  eq('1: each sees only a name', [(await mine(db, kid)).map(r => [r.kind, r.other_name]), (await mine(db, mum)).map(r => [r.kind, r.other_name])], [[['guardian', 'Selin']], [['teen', 'Deniz']]])
  eq('1: a stranger sees nothing', await mine(db, other), [])
  await refused(db, '1: already linked', kid, 'SELECT public.create_guardian_code()', /ALREADY_LINKED/)
  await refused(db, '1: nothing waiting', kid, 'SELECT public.confirm_guardian(true)', /NOTHING_WAITING/)

  // ── unlink: stranger, guardian, teen; also with the draw off ──
  const id = (await mine(db, mum))[0].link_id
  await refused(db, '1: a stranger cannot end it', other, `SELECT public.end_guardian_link('${id}')`, /NOT_LINKED/)
  await refused(db, '1: a guardian must name the link', mum, `SELECT public.end_guardian_link()`, /NOT_LINKED/)
  await setMode(db, 'off', W)
  eq('1: the link is still listed when off', (await mine(db, kid)).map(r => [r.kind, r.other_name]), [['guardian', 'Selin']])
  ok('1: the guardian can still withdraw when off', (await q(db, mum, `SELECT public.end_guardian_link('${id}')`)).ok)
  await setMode(db, 'on', W)
  eq('1: gone', await elig(db, kid), 'needs_guardian')
  ok('1: the teen is told it ended', (await notes(db, kid)).includes('guardian_ended'))
  await link(db, kid, mum)
  ok('1: the teen removes without an id', (await q(db, kid, `SELECT public.end_guardian_link()`)).ok)
  ok('1: the guardian is told', (await notes(db, mum)).includes('guardian_ended'))
}

// ── 2. wrong, expired, used, claimed and own give the same bytes ────────────
{
  const db = await world()
  const kid = await teen(db), kid2 = await teen(db), kid3 = await teen(db), first = await adult(db), a = await adult(db)
  const used = (await make(db, kid)).code
  await claim(db, first, used); await confirm(db, kid)
  const claimed = (await make(db, kid2)).code
  await claim(db, first, claimed)
  const expired = (await make(db, kid3)).code
  await rows(db, `UPDATE public.guardian_invites SET expires_at = now() - interval '1 minute' WHERE code = '${expired}' AND ended_at IS NULL`)
  const wrong = ['000000', '111111', '222222'].find(x => ![used, claimed, expired].includes(x))
  const answers = []
  for (const c of [wrong, used, claimed, expired]) answers.push(JSON.stringify(await claim(db, a, c)))
  eq('2: identical', answers, [INVALID, INVALID, INVALID, INVALID])
  eq('2: all four counted', await val(db, `SELECT count(*)::int FROM public.guardian_attempts WHERE user_id = '${a}'`), 4)

  // 5 wrong in an hour, then TOO_MANY even for a good code
  eq('2: fifth wrong', JSON.stringify(await claim(db, a, wrong)), INVALID)
  const good = (await make(db, await teen(db))).code
  eq('2: sixth in the hour is blocked, good code too', await claim(db, a, good), { ok: false, code: 'TOO_MANY' })
  eq('2: blocked tries are not added', await val(db, `SELECT count(*)::int FROM public.guardian_attempts WHERE user_id = '${a}'`), 5)
  await rows(db, `UPDATE public.guardian_attempts SET at = now() - interval '2 hours' WHERE user_id = '${a}'`)
  for (let i = 0; i < 5; i++) await claim(db, a, wrong)
  await rows(db, `UPDATE public.guardian_attempts SET at = now() - interval '2 hours' WHERE user_id = '${a}'`)
  eq('2: eleventh in the day is blocked', await claim(db, a, good), { ok: false, code: 'TOO_MANY' })
  await rows(db, `DELETE FROM public.guardian_attempts`)
  eq('2: control, the good code works', (await claim(db, a, good)).ok, true)

  // the shared limit: 100 wrong in an hour pauses everybody, the admin hears once
  await rows(db, `INSERT INTO public.guardian_attempts (user_id, at) SELECT gen_random_uuid(), now() FROM generate_series(1, 99)`)
  const b = await adult(db), c2 = await adult(db), good2 = (await make(db, await teen(db))).code
  eq('2: the 100th wrong', JSON.stringify(await claim(db, b, wrong)), INVALID)
  eq('2: everybody is paused', await claim(db, c2, good2), { ok: false, code: 'TOO_MANY' })
  await claim(db, c2, wrong)
  eq('2: told once', (await rows(db, `SELECT body FROM public.notifications WHERE user_id = '${ADMIN}'`)).filter(r => /paused/.test(r.body)).length, 1)
  await rows(db, `UPDATE public.guardian_pause SET paused_until = now() - interval '1 second'; `)
  await rows(db, `DELETE FROM public.guardian_attempts`)
  eq('2: after the pause', (await claim(db, c2, good2)).ok, true)
}

// ── 3. the adult's own checks, before any code is looked at ─────────────────
{
  const db = await world()
  const kid = await teen(db), good = (await make(db, kid)).code
  const nod = await adult(db, { dob: null }), young = await teen(db), ok_ = await adult(db), prov = await adult(db, { role: 'provider' })
  for (const [name, who, re] of [['no birth date', nod, /BIRTHDATE_NEEDED/], ['under 18', young, /ADULT_ONLY/], ['provider', prov, /NOT_OPEN/], ['admin', ADMIN, /NOT_OPEN/], ['guest', GUEST, /AUTH_REQUIRED/]]) {
    await refused(db, `3: ${name}, good code`, who, `SELECT public.claim_guardian_code('${good}','2026-12-30')`, re)
    await refused(db, `3: ${name}, wrong code: same`, who, `SELECT public.claim_guardian_code('999999x','2026-12-30')`, re)
  }
  await refused(db, '3: the teen cannot claim their own', kid, `SELECT public.claim_guardian_code('${good}','2026-12-30')`, /ADULT_ONLY/)
  await refused(db, '3: old consent text', ok_, `SELECT public.claim_guardian_code('${good}','2020-01-01')`, /CONSENT_NEEDED/)
  await rows(db, `INSERT INTO public.draw_age_flags (user_id, flagged_at) VALUES ('${ok_}', now())`)
  await refused(db, '3: age check', ok_, `SELECT public.claim_guardian_code('${good}','2026-12-30')`, /AGE_CHECK/)
  eq('3: refusals leave no attempt', await val(db, 'SELECT count(*)::int FROM public.guardian_attempts'), 0)

  const full = await adult(db)
  for (let i = 0; i < 3; i++) await link(db, await teen(db), full)
  await refused(db, '3: fourth teen', full, `SELECT public.claim_guardian_code('${good}','2026-12-30')`, /CHILD_LIMIT/)
  await rows(db, `UPDATE public.guardian_links SET ended_at = now() WHERE guardian_id = '${full}'`)
  await refused(db, '3: unlinking does not free a place for 30 days', full, `SELECT public.claim_guardian_code('${good}','2026-12-30')`, /CHILD_LIMIT/)
  await rows(db, `UPDATE public.guardian_links SET ended_at = now() - interval '31 days' WHERE guardian_id = '${full}'`)
  eq('3: after 30 days', (await claim(db, full, good)).ok, true)

  // the teen says no; expiry; the adult stops qualifying before the yes
  eq('3: no', await confirm(db, kid, false), { ok: true, linked: false })
  eq('3: and the code is dead', JSON.stringify(await claim(db, await adult(db), good)), INVALID)
  const c2 = (await make(db, kid)).code, g2 = await adult(db)
  await claim(db, g2, c2)
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = '2030-01-01' WHERE id = '${g2}'`)
  await refused(db, '3: the adult is banned before the yes', kid, 'SELECT public.confirm_guardian(true)', /GUARDIAN_NOT_ELIGIBLE/)
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = '${g2}'`)
  await rows(db, `UPDATE public.guardian_invites SET expires_at = now() - interval '1 minute' WHERE ended_at IS NULL`)
  await refused(db, '3: yes after 24 h', kid, 'SELECT public.confirm_guardian(true)', /EXPIRED/)

  // five codes a day; a new one ends the old one
  const k4 = await teen(db), seen = []
  for (let i = 0; i < 5; i++) seen.push((await make(db, k4)).code)
  await refused(db, '3: sixth code', k4, 'SELECT public.create_guardian_code()', /TOO_MANY/)
  eq('3: one live code', await val(db, `SELECT count(*)::int FROM public.guardian_invites WHERE child_id = '${k4}' AND ended_at IS NULL`), 1)
}

// ── 4. the family pause ─────────────────────────────────────────────────────
{
  const db = await world()
  const mum = await adult(db), kid = await teen(db), kid2 = await teen(db)
  for (const u of [mum, kid, kid2]) await join(db, u)
  await link(db, kid, mum); await link(db, kid2, mum)
  await week(db, W)
  await visit(db, kid, '2027-01-04')
  eq('4: the teen wins', await val(db, `SELECT private.run_weekly_draw('${W}', false, '${MON}')`), 'drawn')
  eq('4: the whole family is paused', [await elig(db, mum, MON), await elig(db, kid, MON), await elig(db, kid2, MON)], ['won_recently', 'won_recently', 'won_recently'])
  await rows(db, 'UPDATE public.guardian_links SET ended_at = now()')
  eq('4: unlinking does not lift it', [await elig(db, mum, MON), await elig(db, kid2, MON)], ['won_recently', 'won_recently'])
  const kid3 = await teen(db); await join(db, kid3)
  const c = (await make(db, kid3)).code
  await rows(db, `UPDATE public.guardian_links SET ended_at = now() - interval '31 days'`)
  await claim(db, mum, c)
  await rows(db, `UPDATE public.draw_cooldowns SET until = (now() AT TIME ZONE 'Asia/Famagusta')::date + 20`)
  eq('4: confirm', (await confirm(db, kid3)).linked, true)
  eq('4: a new link to a paused adult is paused', await elig(db, kid3, new Date().toISOString()), 'won_recently')
}

// ── 5. the prize of a teen: the code goes to the guardian only ──────────────
{
  const db = await world()
  const mum = await adult(db, { name: 'Selin', token: 'ExpoPushToken[made-up-m]' }), kid = await teen(db), stranger = await adult(db)
  await join(db, kid)
  const lk = await link(db, kid, mum)
  await week(db, W)
  await visit(db, kid, '2027-01-04')
  await val(db, `SELECT private.run_weekly_draw('${W}', false, '${MON}')`)
  await rows(db, `UPDATE public.draw_wins SET expires_at = now() + interval '1 day'`)
  const prizeCode = await val(db, 'SELECT code FROM public.draw_wins')
  const prize = async u => (await q(db, u, 'SELECT role, code, state FROM public.get_my_prize()')).rows
  eq('5: child', await prize(kid), [{ role: 'child', code: null, state: 'active' }])
  eq('5: guardian', await prize(mum), [{ role: 'guardian', code: prizeCode, state: 'active' }])
  eq('5: stranger', await prize(stranger), [])
  eq('5: notes', [await notes(db, kid), await notes(db, mum)], [['draw_win'], ['draw_win']])

  // every function the child can call, searched for the code
  const fns = await rows(db, `SELECT p.proname, pg_get_function_identity_arguments(p.oid) a FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
    AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND p.proname ~ '(draw|prize|guardian|checkin)' AND p.prorettype <> 'trigger'::regtype`)
  let searched = 0, leaks = []
  for (const f of fns) {
    const call = f.a === '' ? `public.${f.proname}()` : /^get_(my_prize|draw_status)$/.test(f.proname) ? `public.${f.proname}('English')` : null
    if (!call) continue
    const r = await q(db, kid, `SELECT * FROM ${call}`)
    searched++
    if (JSON.stringify(r).includes(prizeCode)) leaks.push(f.proname)
  }
  eq(`5: ${searched} child reads carry no code`, leaks, [])
  ok('5: the search covered the reads', searched >= 6, searched)
  eq('5: not in any notification or push row', (await rows(db, 'SELECT title, body FROM public.notifications')).filter(n => (n.title + n.body).includes(prizeCode)), [])

  // guardian gone at each stage
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = '2030-01-01' WHERE id = '${mum}'`)
  eq('5: a banned guardian sees nothing', await prize(mum), [])
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = NULL WHERE id = '${mum}'`)
  ok('5: unlink', (await q(db, mum, `SELECT public.end_guardian_link('${lk}')`)).ok)
  eq('5: after unlink the old guardian sees nothing', await prize(mum), [])
  eq('5: the child still has no code', await prize(kid), [{ role: 'child', code: null, state: 'active' }])
  const dad = await adult(db); await link(db, kid, dad)
  eq('5: a new guardian collects', await prize(dad), [{ role: 'guardian', code: prizeCode, state: 'active' }])
  ok('5: the new guardian deletes the account', (await q(db, dad, 'SELECT public.delete_own_account()')).ok)
  eq('5: and the child still has no code', await prize(kid), [{ role: 'child', code: null, state: 'active' }])
}

// ── 6. eighteenth birthday, before and after the pick ───────────────────────
{
  const db = await world()
  const mum = await adult(db), before = await P_(db, { dob: '2009-01-08' }), after = await P_(db, { dob: '2009-01-13' })
  await join(db, before); await join(db, after)
  await link(db, before, mum); await link(db, after, mum)
  eq('6: on the eve: a teen', await elig(db, after, '2027-01-12 10:00+00'), 'ok_guardian')
  eq('6: on the birthday: own right, no flag from ageing', await elig(db, after, '2027-01-13 10:00+00'), 'ok_self')
  await week(db, W)
  await visit(db, after, '2027-01-04')
  await val(db, `SELECT private.run_weekly_draw('${W}', false, '${MON}')`)   // 11 January: `after` is still 17, `before` is 18
  await rows(db, `SELECT private.draw_cleanup('2027-01-13 01:50+00')`)
  const live = () => rows(db, `SELECT child_id FROM public.guardian_links WHERE ended_at IS NULL ORDER BY 1`)
  eq('6: the link stays while a guardian-only prize is open; the other ends', (await live()).map(r => r.child_id), [after])
  await rows(db, `UPDATE public.draw_wins SET used_at = '2027-01-13 09:00+00'`)
  await rows(db, `SELECT private.draw_cleanup('2027-01-14 01:50+00')`)
  eq('6: then it ends', await live(), [])
  eq('6: no flag for growing up', await val(db, 'SELECT count(*)::int FROM public.draw_age_flags'), 0)
}

// ── 7. the birth-date note ──────────────────────────────────────────────────
{
  const db = await world()
  const set = (u, d) => q(db, 'pg', `UPDATE public.profiles SET date_of_birth = ${d ? `'${d}'` : 'NULL'} WHERE id = '${u}'`)
  const flagged = u => val(db, `SELECT private.draw_age_flagged('${u}')`)
  const a = await teen(db), b = await teen(db), c = await adult(db), d = await adult(db, { dob: null }), e = await teen(db)
  await set(a, '1990-01-01');                                        eq('7: under 18 to 18+', await flagged(a), true)
  await set(b, null);                                                eq('7: removed: not yet flagged', await flagged(b), false)
  await set(b, '1990-01-01');                                        eq('7: minor, empty, adult ends flagged', await flagged(b), true)
  await set(c, '1980-01-01');                                        eq('7: adult to adult', await flagged(c), false)
  await set(d, '1980-01-01');                                        eq('7: first ever date', await flagged(d), false)
  await set(e, '2011-01-01');                                        eq('7: minor to minor', await flagged(e), false)
  eq('7: no date is stored with the flag', (await rows(db, `SELECT column_name FROM information_schema.columns WHERE table_name='draw_age_flags' AND data_type='date'`)).length, 0)

  await join(db, a)
  eq('7: a flagged person needs a guardian or a check', await elig(db, a), 'age_check')
  await refused(db, '7: a customer cannot clear it', a, `SELECT public.admin_clear_draw_flag('${a}')`, /ADMIN_ONLY/)
  eq('7: the admin list', (await val(db, 'SELECT public.admin_list_draw_flags()', ADMIN)).length, 2)
  ok('7: the admin clears it', (await q(db, ADMIN, `SELECT public.admin_clear_draw_flag('${a}')`)).ok)
  eq('7: cleared', [await flagged(a), await elig(db, a)], [false, 'ok_self'])

  // a flagged guardian stops being a guardian
  const kid = await teen(db); await join(db, kid); await link(db, kid, b)
  eq('7: a flagged adult is no guardian', await elig(db, kid), 'needs_guardian')

  // a fault in the note never fails a profile save, and says only where and which SQLSTATE. The mode is on, so the note is really reached.
  const f = await teen(db)
  await rows(db, 'ALTER TABLE public.draw_age_flags RENAME TO draw_age_flags_gone')
  const warned = []
  let saved = true
  await db.exec(`UPDATE public.profiles SET date_of_birth = '1990-01-01' WHERE id = '${f}'`, { onNotice: n => warned.push([n.severity, n.message]) }).catch(() => { saved = false })
  ok('7: the save works with the note broken', saved)
  eq('7: and was saved', await val(db, `SELECT date_of_birth::text FROM public.profiles WHERE id='${f}'`), '1990-01-01')
  eq('7: one warning, function name and SQLSTATE only', warned, [['WARNING', 'private.draw_note_birthdate: SQLSTATE 42P01']])
}

// ── 7b. nothing is recorded while the draw is off for the account ───────────
{
  const db = await build()
  const set = (u, d) => rows(db, `UPDATE public.profiles SET date_of_birth = ${d ? `'${d}'` : 'NULL'} WHERE id = '${u}'`)
  const row = u => rows(db, `SELECT flagged_at IS NOT NULL AS flagged, removed_minor_at IS NOT NULL AS removed FROM public.draw_age_flags WHERE user_id = '${u}'`)
  // both roads to a flag: straight to 18+, and through an empty date
  const both = async () => {
    const a = await teen(db), b = await teen(db)
    await set(a, '1990-01-01')
    await set(b, null)
    const mid = await row(b)
    await set(b, '1990-01-01')
    return [a, b, mid]
  }
  const FLAG = [{ flagged: true, removed: false }], FLAG_VIA_EMPTY = [{ flagged: true, removed: true }]

  let [a, b, mid] = await both()
  eq('7b off: under 18 to 18+ leaves no row', await row(a), [])
  eq('7b off: under 18 to empty leaves no row, then or later', [mid, await row(b)], [[], []])
  const early = await teen(db)
  await set(early, null)

  await setMode(db, 'testers')
  const t1 = await teen(db), t2 = await teen(db), other = await teen(db)
  for (const u of [t1, t2]) await rows(db, `INSERT INTO public.checkin_testers (user_id, added_by) VALUES ('${u}', '${ADMIN}')`)
  await set(t1, '1990-01-01')
  await set(t2, null)
  eq('7b testers: a tester, removed date noted', await row(t2), [{ flagged: false, removed: true }])
  await set(t2, '1990-01-01')
  await set(other, '1990-01-01')
  eq('7b testers: a tester is flagged, both roads', [await row(t1), await row(t2)], [FLAG, FLAG_VIA_EMPTY])
  eq('7b testers: a non-tester is not', await row(other), [])

  await setMode(db, 'on', W)
  ;[a, b, mid] = await both()
  eq('7b on: anyone is flagged, both roads', [await row(a), mid, await row(b)], [FLAG, [{ flagged: false, removed: true }], FLAG_VIA_EMPTY])
  await set(early, '1990-01-01')
  eq('7b on: a date removed while off was not remembered', await row(early), [])
}

// ── 8. old attempts and invites are cleared ─────────────────────────────────
{
  const db = await world()
  const kid = await teen(db), a = await adult(db)
  await make(db, kid)
  await claim(db, a, 'nope')
  await rows(db, `SELECT private.draw_cleanup(now() + interval '23 hours')`)
  eq('8: kept inside 24 h', [await val(db, 'SELECT count(*)::int FROM public.guardian_attempts'), await val(db, 'SELECT count(*)::int FROM public.guardian_invites')], [1, 1])
  await rows(db, `SELECT private.draw_cleanup(now() + interval '49 hours')`)
  eq('8: gone after', [await val(db, 'SELECT count(*)::int FROM public.guardian_attempts'), await val(db, 'SELECT count(*)::int FROM public.guardian_invites')], [0, 0])
}

done()
