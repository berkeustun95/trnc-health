// 20261343 (the question and the place story) and its held undo 20261348, against the PGlite harness (PostgreSQL 18; prod is 17.6).
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-checkin-questions-sql.mjs
// Every question, story and place is made up.
// NOT evidence of: PostgREST, pg_cron actually firing, or two concurrent sessions (PGlite is one connection: the two-starts-at-once path is
// reached by removing the earlier look-up, never by a real race).
import { readdirSync } from 'node:fs'
import { build, q, rows, one, val, ok, eq, done, refused, person, lit, setMode, join, week, visit, applyFile, dir, read,
  ADMIN, GUEST, U, P } from './lib/checkin-draw-fixture.mjs'

const QF = '20261343_checkin_questions.sql', QU = '20261348_undo_checkin_questions.sql'
const TABLES = ['checkin_questions', 'place_stories', 'question_attempts']
const LANGS = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']
const DAY = '2027-01-05', NOON = `${DAY} 10:00:00+00`
const at = (sec, base = NOON) => new Date(Date.parse(base.replace(' ', 'T').replace('+00', 'Z')) + sec * 1000).toISOString()

const all = text => Object.fromEntries(LANGS.map(l => [l, `${text} (${l})`]))
const question = (place, n = 1, over = {}) => ({ place_id: P(place), kind: 'history', question_i18n: all(`Question ${n}`),
  options_i18n: [all(`Option A${n}`), all(`Option B${n}`), all(`Option C${n}`)], correct_index: 0, source_note: 'SOURCEMARK', verified_at: '2026-12-01T00:00:00Z', ...over })
const story = (place, over = {}) => ({ place_id: P(place), story_i18n: all('STORYMARK'), source_note: 'SOURCEMARK', verified_at: '2026-12-01T00:00:00Z', ...over })
const J = v => `${lit(JSON.stringify(v))}::jsonb`

const save = (db, x, who = ADMIN) => q(db, who, `SELECT public.admin_save_question(${J(x)}) AS v`)
const addQ = async (db, place, n = 1, over = {}) => {
  const id = await val(db, `SELECT public.admin_save_question(${J(question(place, n, over))})`, ADMIN)
  await rows(db, `SELECT public.admin_set_question_active('${id}', true)`, ADMIN)
  return id
}
const addStory = async (db, place) => {
  await rows(db, `SELECT public.admin_save_place_story(${J(story(place))})`, ADMIN)
  await rows(db, `SELECT public.admin_set_place_story_active('${P(place)}', true)`, ADMIN)
}

async function fresh({ mutate = [], apply = true } = {}) {
  const db = await build()
  if (!apply) return db
  if (!mutate.length) { const r = await applyFile(db, dir(QF)); if (!r.ok) throw new Error(`${QF}: ${r.msg}`); return db }
  let sql = read(dir(QF))
  for (const [from, to] of mutate) {
    if (!sql.includes(from)) throw new Error(`mutant anchor not found: ${from}`)
    sql = sql.replace(from, () => to)
  }
  await db.exec(sql.replace(/^NOTIFY pgrst.*$/m, ''))
  return db
}
// switch questions on for everyone listed
async function testers(db, ...users) {
  await rows(db, `UPDATE public.checkin_part_settings SET mode = 'testers' WHERE part = 'questions'`)
  for (const u of users) await rows(db, `INSERT INTO public.checkin_testers (user_id, added_by) VALUES ('${u}', '${ADMIN}') ON CONFLICT DO NOTHING`)
}
const checkinAt = async (db, user, day = DAY, place = 101, now = `${day} 10:00:00+00`) => (await visit(db, user, day, place, now)).id
const RID = n => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const start = (db, u, checkin, { req = 1, lang = null, more = false, now = NOON } = {}) =>
  q(db, 'pg', `SELECT private.question_start('${u}', '${checkin}', '${RID(req)}', ${lit(lang)}, ${more}, '${now}') AS v`)
const answer = (db, u, attempt, choice, { now = at(5), lang = null } = {}) =>
  q(db, 'pg', `SELECT private.question_answer('${u}', '${attempt}', ${choice === null ? 'NULL' : choice}, ${lit(lang)}, '${now}') AS v`)
const v = r => { if (!r.ok) throw new Error(r.msg); return r.rows[0].v }
const attempt = (db, id) => one(db, `SELECT * FROM public.question_attempts WHERE id = '${id}'`)
const right = async (db, id) => (await attempt(db, id)).correct_shown
const wrong = async (db, id) => ((await right(db, id)) + 1) % 3
const count = (db, t, where = 'true') => val(db, `SELECT count(*)::int FROM public.${t} WHERE ${where}`)
const fails = (r, re) => !r.ok && re.test(r.msg)

// ── 1. shipped off; the switch ──────────────────────────────────────────────
{
  const db = await fresh()
  const u = await person(db, 1), u2 = await person(db, 2)
  await addQ(db, 101)
  const c = await checkinAt(db, u), c2 = await checkinAt(db, u2)
  ok('1: PART_OFF while off', fails(await start(db, u, c), /PART_OFF/))
  eq('1: nothing written while off', await count(db, 'question_attempts'), 0)
  eq('1: get_my_checkin_parts says no', (await one(db, 'SELECT * FROM public.get_my_checkin_parts()', u)).questions, false)
  await testers(db, u)
  ok('1: a tester is served', (await start(db, u, c)).ok)
  ok('1: anyone else still PART_OFF', fails(await start(db, u2, c2), /PART_OFF/))
  await refused(db, '1: no function sets questions on', ADMIN, `SELECT public.admin_set_checkin_part('questions','on')`, /NEEDS_MIGRATION/)
  await rows(db, `UPDATE public.checkin_part_settings SET mode = 'on' WHERE part = 'questions'`)
  ok('1: on serves everyone', (await start(db, u2, c2)).ok)

  // ── 2. closed tables and closed functions, beside working ones ──
  for (const t of TABLES) for (const who of ['anon', u, GUEST, ADMIN, 'service']) {
    await refused(db, `2: select ${t} as ${who}`, who, `SELECT * FROM public.${t}`, /permission denied/)
    await refused(db, `2: update ${t} as ${who}`, who, `UPDATE public.${t} SET ${t === 'question_attempts' ? "result = 'right'" : 'is_active = true'}`, /permission denied/)
    await refused(db, `2: delete ${t} as ${who}`, who, `DELETE FROM public.${t}`, /permission denied/)
  }
  await refused(db, '2: forged story insert', u, `INSERT INTO public.place_stories (place_id, story_i18n) VALUES ('${P(102)}', '{}')`, /permission denied/)
  for (const who of ['anon', u, ADMIN, 'service']) {
    await refused(db, `2: private start as ${who}`, who, `SELECT private.question_start('${u}','${c}','${RID(9)}',NULL,false,now())`, /permission denied/)
    await refused(db, `2: private answer as ${who}`, who, `SELECT private.question_answer('${u}','${c}',0,NULL,now())`, /permission denied/)
    await refused(db, `2: cleanup as ${who}`, who, `SELECT private.question_cleanup(now())`, /permission denied/)
  }
  const calls = [`question_start('${c}', '${RID(9)}')`, `question_answer('${c}', 0)`, `question_close('${c}')`]
  for (const fn of calls) {
    await refused(db, `2: ${fn.split('(')[0]} by anon`, 'anon', `SELECT public.${fn}`, /permission denied/)
    await refused(db, `2: ${fn.split('(')[0]} by service_role`, 'service', `SELECT public.${fn}`, /permission denied/)
    await refused(db, `2: ${fn.split('(')[0]} by a guest`, GUEST, `SELECT public.${fn}`, /AUTH_REQUIRED/)
  }
  const adminCalls = [`admin_save_question(${J(question(102))})`, `admin_save_place_story(${J(story(102))})`, `admin_set_question_active('${U(5)}', true)`,
    `admin_set_place_story_active('${P(102)}', true)`, 'admin_list_checkin_questions()']
  for (const fn of adminCalls) {
    const name = fn.split('(')[0]
    await refused(db, `2: ${name} by a customer`, u, `SELECT public.${fn}`, /ADMIN_ONLY/)
    await refused(db, `2: ${name} by a guest`, GUEST, `SELECT public.${fn}`, /ADMIN_ONLY/)
    await refused(db, `2: ${name} by anon`, 'anon', `SELECT public.${fn}`, /permission denied/)
    await refused(db, `2: ${name} by service_role`, 'service', `SELECT public.${fn}`, /permission denied/)
  }
  ok('2: positive control, the admin list', (await q(db, ADMIN, 'SELECT public.admin_list_checkin_questions()')).ok)
}

// ── 3. admin: save, switch, list ────────────────────────────────────────────
{
  const db = await fresh()
  const bad = async (name, x, re) => {
    const r = await save(db, x)
    ok(`3: ${name}`, fails(r, re), r)
    ok(`3: ${name}: no text in the message`, !r.msg || !/Question 1|Option [ABC]1|STORYMARK|SOURCEMARK/.test(r.msg), r)
  }
  const opts = question(101).options_i18n
  ok('3: control, a full question saves', (await save(db, question(101))).ok)
  await bad('not an object', [1], /BAD_SHAPE/)
  await bad('kind', question(101, 1, { kind: 'riddle' }), /BAD_SHAPE/)
  await bad('correct_index 3', question(101, 1, { correct_index: 3 }), /BAD_SHAPE/)
  await bad('correct_index missing', question(101, 1, { correct_index: undefined }), /BAD_SHAPE/)
  await bad('two options', question(101, 1, { options_i18n: opts.slice(0, 2) }), /BAD_SHAPE/)
  await bad('four options', question(101, 1, { options_i18n: [...opts, all('Option D1')] }), /BAD_SHAPE/)
  await bad('options not a list', question(101, 1, { options_i18n: { a: 1 } }), /BAD_SHAPE/)
  await bad('same option twice in one language', question(101, 1, { options_i18n: [opts[0], { ...opts[1], Greek: `  ${opts[0].Greek.toUpperCase()} ` }, opts[2]] }), /BAD_SHAPE/)
  await bad('an ISO language key', question(101, 1, { question_i18n: { ...all('Question 1'), tr: 'x' } }), /BAD_SHAPE/)
  await bad('a number for a text', question(101, 1, { question_i18n: { ...all('Question 1'), French: 4 } }), /BAD_SHAPE/)
  await bad('question 301 long', question(101, 1, { question_i18n: { ...all('Question 1'), French: 'x'.repeat(301) } }), /BAD_SHAPE/)
  await bad('option 121 long', question(101, 1, { options_i18n: [{ ...opts[0], French: 'x'.repeat(121) }, opts[1], opts[2]] }), /BAD_SHAPE/)
  await bad('source note 1001 long', question(101, 1, { source_note: 'x'.repeat(1001) }), /BAD_SHAPE/)
  await bad('bad date', question(101, 1, { verified_at: 'yesterday-ish' }), /BAD_SHAPE/)
  await bad('bad place id', question(101, 1, { place_id: 'abc' }), /BAD_SHAPE/)
  ok('3: control, 300 and 120 long save', (await save(db, question(101, 2, { question_i18n: { ...all('Question 2'), French: 'x'.repeat(300) },
    options_i18n: [{ ...opts[0], French: 'x'.repeat(120) }, opts[1], opts[2]] }))).ok)
  await bad('unknown place', question(999), /PLACE_NOT_FOUND/)
  const { Persian, ...eight } = all('Question 1')
  await bad('a language missing', question(101, 1, { question_i18n: eight }), /MISSING_LANGUAGE/)
  await bad('a blank language', question(101, 1, { question_i18n: { ...eight, Persian: ' \n ' } }), /MISSING_LANGUAGE/)
  await bad('an option language missing', question(101, 1, { options_i18n: [eight, opts[1], opts[2]] }), /MISSING_LANGUAGE/)
  await bad('not verified', question(101, 1, { verified_at: null }), /NOT_VERIFIED/)
  await bad('unknown id', question(101, 1, { id: U(5) }), /NOT_FOUND/)

  const id = v(await save(db, question(103)))
  eq('3: saved switched off', (await one(db, `SELECT is_active FROM public.checkin_questions WHERE id = '${id}'`)).is_active, false)
  eq('3: asking for is_active is ignored', (await one(db, `SELECT is_active FROM public.checkin_questions WHERE id = '${v(await save(db, question(103, 2, { is_active: true })))}'`)).is_active, false)
  await rows(db, `SELECT public.admin_set_question_active('${id}', true)`, ADMIN)
  eq('3: switched on', await count(db, 'checkin_questions', `id = '${id}' AND is_active`), 1)
  v(await save(db, question(103, 1, { id, correct_index: 2 })))
  eq('3: an edit switches it off again', await one(db, `SELECT is_active, correct_index FROM public.checkin_questions WHERE id = '${id}'`), { is_active: false, correct_index: 2 })
  await refused(db, '3: switch an unknown question', ADMIN, `SELECT public.admin_set_question_active('${U(5)}', true)`, /NOT_FOUND/)
  await refused(db, '3: switch with NULL', ADMIN, `SELECT public.admin_set_question_active('${id}', NULL)`, /BAD_SHAPE/)

  const s = x => q(db, ADMIN, `SELECT public.admin_save_place_story(${J(x)}) AS v`)
  const sbad = async (name, x, re) => { const r = await s(x); ok(`3: story ${name}`, fails(r, re) && !/STORYMARK/.test(r.msg), r) }
  ok('3: control, a full story saves', (await s(story(101))).ok)
  await sbad('not text', story(101, { story_i18n: 'x' }), /BAD_SHAPE/)
  await sbad('1201 long', story(101, { story_i18n: { ...all('STORYMARK'), French: 'x'.repeat(1201) } }), /BAD_SHAPE/)
  await sbad('a language missing', story(101, { story_i18n: eight }), /MISSING_LANGUAGE/)
  await sbad('not verified', story(101, { verified_at: null }), /NOT_VERIFIED/)
  await sbad('unknown place', story(999), /PLACE_NOT_FOUND/)
  await rows(db, `SELECT public.admin_set_place_story_active('${P(101)}', true)`, ADMIN)
  ok('3: a story edit saves', (await s(story(101))).ok)
  eq('3: and switches it off', await count(db, 'place_stories', 'is_active'), 0)
  eq('3: still one story per place', await count(db, 'place_stories'), 1)
  await refused(db, '3: switch a missing story', ADMIN, `SELECT public.admin_set_place_story_active('${P(105)}', true)`, /NOT_FOUND/)

  const list = await val(db, 'SELECT public.admin_list_checkin_questions()', ADMIN)
  eq('3: list counts', [list.questions.length, list.stories.length], [await count(db, 'checkin_questions'), 1])
  ok('3: the admin sees the answer', list.questions.every(x => x.correct_index !== undefined && x.place_name))
  eq('3: list for one place', (await val(db, `SELECT public.admin_list_checkin_questions('${P(103)}')`, ADMIN)).questions.length, 2)

  // the table itself refuses, not only the functions (writing as the owner)
  const direct = (name, set) => refused(db, `3: constraint ${name}`, 'pg', `UPDATE public.checkin_questions SET ${set} WHERE id = '${id}'`, /check constraint/)
  await direct('active unverified', 'is_active = true, verified_at = NULL')
  await direct('active with a language missing', `is_active = true, question_i18n = ${J(eight)}`)
  await direct('two options', `options_i18n = ${J(opts.slice(0, 2))}`)
  await direct('duplicate options', `options_i18n = ${J([opts[0], opts[0], opts[2]])}`)
  await direct('correct 3', 'correct_index = 3')
  await direct('not an object', `question_i18n = '"x"'::jsonb`)
  await refused(db, '3: constraint active story unverified', 'pg', `UPDATE public.place_stories SET is_active = true, verified_at = NULL`, /check constraint/)
}

// ── 4. start: who gets a question, and what the reply carries ───────────────
const rawReply = async db => {
  const u = await person(db, 1)
  await testers(db, u)
  const id = await addQ(db, 101, 1)
  await addStory(db, 101)
  const r = await start(db, u, await checkinAt(db, u))
  return { u, id, reply: v(r), raw: JSON.stringify(v(r)) }
}
const replyIsClean = ({ id, reply, raw }) =>
  JSON.stringify(Object.keys(reply).sort()) === JSON.stringify(['attempt_id', 'options', 'question', 'seconds'])
  && !/STORYMARK|SOURCEMARK|correct|index|history|kind|story|option_order/i.test(raw) && !raw.includes(id)
{
  const db = await fresh()
  const got = await rawReply(db)
  ok('4: the raw start reply carries no answer, story, id or kind', replyIsClean(got), got.raw)
  eq('4: question in English', got.reply.question, 'Question 1 (English)')
  eq('4: three options', [...got.reply.options].sort(), ['Option A1 (English)', 'Option B1 (English)', 'Option C1 (English)'])
  eq('4: 20 seconds', got.reply.seconds, 20)
  const row = await attempt(db, got.reply.attempt_id)
  eq('4: the snapshot says where the right one is shown', got.reply.options[row.correct_shown], 'Option A1 (English)')
  eq('4: and in which order they were shown', got.reply.options, row.option_order.map(i => `Option ${'ABC'[i]}1 (English)`))

  const u = await person(db, 2), other = await person(db, 3)
  await testers(db, u, other)
  const c = await checkinAt(db, u)
  ok('4: another person\'s check-in', fails(await start(db, other, c), /CHECKIN_NOT_FOUND/))
  ok('4: a missing check-in', fails(await start(db, u, U(77)), /CHECKIN_NOT_FOUND/))
  ok('4: no request id', fails(await q(db, 'pg', `SELECT private.question_start('${u}','${c}',NULL,NULL,false,'${NOON}')`), /BAD_SHAPE/))
  ok('4: 15 min 1 s is too late', fails(await start(db, u, c, { now: at(901) }), /TOO_LATE/))
  eq('4: too late writes nothing', await count(db, 'question_attempts', `user_id = '${u}'`), 0)
  ok('4: exactly 15 min is served', (await start(db, u, c, { now: at(900) })).ok)
  const c6 = await checkinAt(db, u, '2027-01-06')
  await rows(db, `UPDATE public.checkins SET verified_at = NULL WHERE id = '${c6}'`)
  ok('4: no verified_at is too late', fails(await start(db, u, c6, { now: at(1, '2027-01-06 10:00:00+00') }), /TOO_LATE/))

  // no question: none, only a switched-off one, a Google place
  const none = await checkinAt(db, u, '2027-01-07', 102)
  const now7 = '2027-01-07 10:00:00+00'
  ok('4: a place without questions', fails(await start(db, u, none, { now: now7 }), /NO_QUESTION/))
  v(await save(db, question(102, 5)))
  ok('4: a switched-off question does not count', fails(await start(db, u, none, { now: now7 }), /NO_QUESTION/))
  const g = await val(db, `INSERT INTO public.checkins (user_id, google_place_id, checked_in_on, display_name_snapshot, verified_at)
    VALUES ('${u}', 'ChIJmadeup0000000000000000', '2027-01-08', 'x', '2027-01-08 10:00+00') RETURNING id`)
  ok('4: a Google check-in', fails(await start(db, u, g, { now: '2027-01-08 10:00:00+00' }), /NO_QUESTION/))
  eq('4: none of those wrote an attempt', await count(db, 'question_attempts', `user_id = '${u}' AND day > '2027-01-05'`), 0)

  await rows(db, `UPDATE public.profiles SET ugc_banned_until = '2027-02-01' WHERE id = '${other}'`)
  const co = await checkinAt(db, other)
  ok('4: banned is refused', fails(await start(db, other, co), /BANNED/))
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = '2026-01-01' WHERE id = '${other}'`)
  ok('4: a past ban is not', (await start(db, other, co)).ok)

  // through the public function, with the real clock and the real check_in
  const w = await person(db, 4)
  await testers(db, w)
  await rows(db, `SELECT public.accept_checkin_notice('2026-10-02')`, w)
  const real = (await rows(db, `SELECT checkin_id FROM public.check_in('${P(101)}', 35.0, 33.0, 10)`, w))[0].checkin_id
  const pub = await val(db, `SELECT public.question_start('${real}', '${RID(1)}', 'Turkish')`, w)
  eq('4: the public start, in Turkish', [pub.question, pub.seconds], ['Question 1 (Turkish)', 20])
  const ans = await val(db, `SELECT public.question_answer('${pub.attempt_id}', 0)`, w)
  ok('4: the public answer', ['right', 'wrong'].includes(ans.result) && ans.story === 'STORYMARK (English)', ans)
  ok('4: the public close', (await q(db, w, `SELECT public.question_close('${pub.attempt_id}')`)).ok)

  // language: asked for, else the profile's, else English
  const l = await person(db, 5, { lang: 'German' })
  await testers(db, l)
  const cl = await checkinAt(db, l)
  eq('4: the profile language', v(await start(db, l, cl)).question, 'Question 1 (German)')
  eq('4: the asked language wins', v(await start(db, l, cl, { lang: 'Persian' })).question, 'Question 1 (Persian)')
  eq('4: junk falls back to the profile', v(await start(db, l, cl, { lang: 'de' })).question, 'Question 1 (German)')
}

// ── 5. one attempt: replay, lost reply, two requests, the clock ─────────────
const clock = async (db, more, secs) => {
  const u = await person(db, 1)
  await testers(db, u)
  await addQ(db, 101)
  const a = v(await start(db, u, await checkinAt(db, u), { more }))
  return { u, a, out: v(await answer(db, u, a.attempt_id, await right(db, a.attempt_id), { now: at(secs) })) }
}
{
  eq('5: 22 s accepted', (await clock(await fresh(), false, 22)).out.result, 'right')
  eq('5: 24 s timed out', (await clock(await fresh(), false, 24)).out.result, 'timeout')
  const long = await clock(await fresh(), true, 42)
  eq('5: more time shows 40', long.a.seconds, 40)
  eq('5: 42 s accepted with more time', long.out.result, 'right')
  eq('5: 44 s timed out with more time', (await clock(await fresh(), true, 44)).out.result, 'timeout')

  const db = await fresh()
  const u = await person(db, 1)
  await testers(db, u)
  const id = await addQ(db, 101)
  const c = await checkinAt(db, u)
  const a = v(await start(db, u, c))
  const again = v(await start(db, u, c, { now: at(7) }))
  eq('5: same request, same question and order', [again.attempt_id, again.question, again.options], [a.attempt_id, a.question, a.options])
  eq('5: with the seconds that are left', again.seconds, 13)
  eq('5: never below zero', v(await start(db, u, c, { now: at(60) })).seconds, 0)
  ok('5: another request is told it was asked', fails(await start(db, u, c, { req: 2 }), /ALREADY_ASKED/))
  eq('5: one attempt row', await count(db, 'question_attempts'), 1)
  // an admin edit while the person is reading changes neither the text nor which position is right
  v(await save(db, question(101, 9, { id, correct_index: 2 })))
  eq('5: the replay shows the same text after an edit', v(await start(db, u, c, { now: at(8) })).options, a.options)
  const pos = a.options.indexOf('Option A1 (English)')
  eq('5: the answer is judged on what was shown', v(await answer(db, u, a.attempt_id, pos, { now: at(9) })).result, 'right')
  ok('5: after the answer the same request is told it was asked', fails(await start(db, u, c, { now: at(10) }), /ALREADY_ASKED/))
}

// ── 6. answer and close ─────────────────────────────────────────────────────
const ownerOnly = async db => {
  const u = await person(db, 1), other = await person(db, 2)
  await testers(db, u, other)
  await addQ(db, 101)
  const a = v(await start(db, u, await checkinAt(db, u)))
  return { u, other, a, r: await answer(db, other, a.attempt_id, 0) }
}
{
  const db = await fresh()
  const { u, other, a, r } = await ownerOnly(db)
  ok('6: another person\'s attempt is not found', fails(r, /ATTEMPT_NOT_FOUND/), r)
  ok('6: a missing one reads the same', fails(await answer(db, u, U(77), 0), /ATTEMPT_NOT_FOUND/))
  ok('6: another person cannot close it', fails(await q(db, other, `SELECT public.question_close('${a.attempt_id}')`), /ATTEMPT_NOT_FOUND/))
  ok('6: a missing one cannot be closed', fails(await q(db, u, `SELECT public.question_close('${U(77)}')`), /ATTEMPT_NOT_FOUND/))
  for (const bad of [null, -1, 3]) ok(`6: choice ${bad}`, fails(await answer(db, u, a.attempt_id, bad), /BAD_CHOICE/))
  eq('6: still open after those', (await attempt(db, a.attempt_id)).result, 'open')
  const first = v(await answer(db, u, a.attempt_id, await wrong(db, a.attempt_id)))
  eq('6: wrong', [first.result, first.correct, first.story, first.tickets_added], ['wrong', await right(db, a.attempt_id), null, 0])
  eq('6: the reply keys', Object.keys(first).sort(), ['correct', 'result', 'story', 'tickets_added'])
  eq('6: a second, right, answer changes nothing', v(await answer(db, u, a.attempt_id, first.correct)), first)
  ok('6: close after an answer is not an error', (await q(db, u, `SELECT public.question_close('${a.attempt_id}')`)).ok)
  eq('6: and changes nothing', (await attempt(db, a.attempt_id)).result, 'wrong')

  const c2 = await checkinAt(db, other, DAY, 101)
  const b = v(await start(db, other, c2))
  ok('6: close', (await q(db, other, `SELECT public.question_close('${b.attempt_id}')`)).ok)
  ok('6: close twice', (await q(db, other, `SELECT public.question_close('${b.attempt_id}')`)).ok)
  const left = v(await answer(db, other, b.attempt_id, await right(db, b.attempt_id)))
  eq('6: after leaving, the answer says left', [left.result, left.tickets_added], ['left', 0])
}

// ── 7. tickets ──────────────────────────────────────────────────────────────
// draw: 'off' | 'testers' | 'on'. Returns the reply to a right (or wrong) answer and the person's tickets.
async function play(db, draw, { correct = true, joined = true, answerNow = at(5), day = DAY, checkNow = NOON, startNow = NOON, between } = {}) {
  const u = await person(db, 1)
  await testers(db, u)
  await addQ(db, 101)
  await setMode(db, draw, '2027-01-04')
  if (draw !== 'off') await week(db, '2027-01-04', draw === 'testers')
  if (joined) await join(db, u)
  const c = (await visit(db, u, day, 101, checkNow)).id
  const a = v(await start(db, u, c, { now: startNow }))
  if (between) await between(db, u, c)
  const out = await answer(db, u, a.attempt_id, correct ? await right(db, a.attempt_id) : await wrong(db, a.attempt_id), { now: answerNow })
  const t = await rows(db, `SELECT source, slot, is_test, week_start::text AS week FROM public.draw_tickets WHERE user_id = '${u}' ORDER BY source, slot`)
  return { u, c, a, out, t }
}
const bonus = t => t.filter(x => x.source === 'question')
const faulty = async (db) => play(db, 'on', { between: async () => {
  await db.exec(`CREATE OR REPLACE FUNCTION private.grant_ticket(p_checkin_id uuid, p_source text, p_now timestamptz DEFAULT now())
    RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $f$ BEGIN RAISE EXCEPTION 'broken' USING ERRCODE = 'XX001'; END $f$`)
} })
{
  const off = await play(await fresh(), 'off')
  eq('7: draw off: right, no tickets', [v(off.out).result, v(off.out).tickets_added, off.t.length], ['right', 0, 0])
  const test = await play(await fresh(), 'testers')
  eq('7: testers: two bonus tickets, test ones', [v(test.out).tickets_added, bonus(test.t).map(x => [x.slot, x.is_test])], [2, [[1, true], [2, true]]])
  eq('7: and the check-in ticket', test.t.length, 3)
  const dbOn = await fresh()
  const on = await play(dbOn, 'on')
  eq('7: on: two real bonus tickets', [v(on.out).tickets_added, bonus(on.t).map(x => x.is_test)], [2, [false, false]])
  eq('7: a repeat answer reads the same and adds none', [v(await answer(dbOn, on.u, on.a.attempt_id, 0)).tickets_added, await count(dbOn, 'draw_tickets')], [2, 3])
  const miss = await play(await fresh(), 'on', { correct: false })
  eq('7: wrong: no bonus', [v(miss.out).tickets_added, bonus(miss.t).length], [0, 0])
  const late = await play(await fresh(), 'on', { answerNow: at(30) })
  eq('7: late: no bonus', [v(late.out).result, bonus(late.t).length], ['timeout', 0])
  const nj = await play(await fresh(), 'on', { joined: false })
  eq('7: not joined: right, nothing', [v(nj.out).result, v(nj.out).tickets_added], ['right', 0])

  const dbF = await fresh()
  const f = await faulty(dbF)
  ok('7: a fault in the draw does not break the answer', f.out.ok && v(f.out).result === 'right' && v(f.out).tickets_added === 0, f.out)
  eq('7: and is noted', await rows(dbF, 'SELECT checkin_id, error_code FROM public.draw_ticket_misses'), [{ checkin_id: f.c, error_code: 'XX001' }])

  // Sunday 23:59:50 Cyprus (21:59:50 UTC), answered ten seconds past midnight: the week of the check-in
  const sun = await play(await fresh(), 'on', { day: '2027-01-10', checkNow: '2027-01-10 21:59:40+00', startNow: '2027-01-10 21:59:50+00', answerNow: '2027-01-10 22:00:05+00' })
  eq('7: Sunday 23:59, answered after midnight', [v(sun.out).result, sun.t.map(x => x.week)], ['right', ['2027-01-04', '2027-01-04', '2027-01-04']])

  // switched off while the question is on the screen
  const dbS = await fresh()
  const s = await play(dbS, 'on', { between: db => rows(db, `UPDATE public.checkin_part_settings SET mode = 'off' WHERE part = 'questions'`) })
  eq('7: questions switched off meanwhile: still answered', [v(s.out).result, v(s.out).tickets_added], ['right', 2])
  ok('7: but no new start', fails(await start(dbS, s.u, s.c, { req: 2 }), /PART_OFF/))
  const sd = await play(await fresh(), 'on', { between: db => setMode(db, 'off') })
  eq('7: draw switched off meanwhile: answered, nothing earned', [v(sd.out).result, v(sd.out).tickets_added], ['right', 0])
}

// ── 8. deleting a check-in gives no second chance ───────────────────────────
const deleteAndAgain = async db => {
  const u = await person(db, 1)
  await testers(db, u)
  await addQ(db, 101, 1); await addQ(db, 101, 2)
  await rows(db, `SELECT public.accept_checkin_notice('2026-10-02')`, u)
  await setMode(db, 'testers'); await join(db, u)
  await week(db, await val(db, `SELECT private.cyprus_week_start(private.cyprus_day(now()))::text`), true)
  const checkIn = async () => (await rows(db, `SELECT checkin_id FROM public.check_in('${P(101)}', 35.0, 33.0, 10)`, u))[0].checkin_id
  const c1 = await checkIn()
  const a = await val(db, `SELECT public.question_start('${c1}', '${RID(1)}')`, u)
  await rows(db, `SELECT public.question_answer('${a.attempt_id}', ${await right(db, a.attempt_id)})`, u)
  const before = await count(db, 'draw_tickets')
  await rows(db, `DELETE FROM public.checkins WHERE id = '${c1}'`, u)   // the app's own delete, under RLS
  const gone = await count(db, 'draw_tickets')
  const c2 = await checkIn()
  const second = await q(db, u, `SELECT public.question_start('${c2}', '${RID(2)}') AS v`)
  return { u, c1, c2, before, gone, second, after: await count(db, 'draw_tickets'), bonus: await count(db, 'draw_tickets', `source = 'question'`) }
}
{
  const db = await fresh()
  const d = await deleteAndAgain(db)
  eq('8: three tickets, then none', [d.before, d.gone], [3, 0])
  ok('8: a new check-in', d.c1 !== d.c2)
  ok('8: delete and check in again: already asked', fails(d.second, /ALREADY_ASKED/), d.second)
  eq('8: one ticket, no second bonus', [d.after, d.bonus], [1, 0])

  const mid = await play(await fresh(), 'on', { between: (db, u, c) => rows(db, `DELETE FROM public.checkins WHERE id = '${c}'`, u) })
  eq('8: deleted between start and answer: answered, no ticket', [v(mid.out).result, v(mid.out).tickets_added, mid.t.length], ['right', 0, 0])

  // the clean-up: a deleted check-in's attempt stays for its day, then goes; one with its check-in stays
  const dbC = await fresh()
  const u = await person(dbC, 1), k = await person(dbC, 2)
  await testers(dbC, u, k)
  await addQ(dbC, 101)
  const c = await checkinAt(dbC, u), ck = await checkinAt(dbC, k)
  v(await start(dbC, u, c)); v(await start(dbC, k, ck))
  await rows(dbC, `DELETE FROM public.checkins WHERE id = '${c}'`)
  const clean = now => val(dbC, `SELECT private.question_cleanup('${now}')`)
  eq('8: kept while the day lasts (23:59 Cyprus)', await clean('2027-01-05 21:59:00+00'), 0)
  eq('8: gone after midnight Cyprus', await clean('2027-01-05 22:00:30+00'), 1)
  eq('8: the other one stays', (await rows(dbC, 'SELECT user_id FROM public.question_attempts')).map(x => x.user_id), [k])
  eq('8: much later too', await clean('2027-06-01 10:00+00'), 0)
  ok('8: the cron command runs', (await q(dbC, 'pg', (await one(dbC, `SELECT command FROM cron.job WHERE jobname = 'question-cleanup'`)).command)).ok)

  const gone = await val(dbC, `SELECT count(*)::int FROM public.question_attempts WHERE user_id = '${k}'`)
  await rows(dbC, 'SELECT public.delete_own_account()', k)
  eq('8: delete_own_account takes the attempts', [gone, await count(dbC, 'question_attempts'), await count(dbC, 'checkin_questions')], [1, 0, 1])
}

// ── 9. which question, and where the right answer sits ──────────────────────
{
  const db = await fresh()
  const u = await person(db, 1)
  await testers(db, u)
  for (const n of [1, 2, 3]) await addQ(db, 101, n)
  const served = []
  for (let d = 1; d <= 7; d++) {
    const day = `2027-02-0${d}`, now = `${day} 10:00:00+00`
    served.push(v(await start(db, u, await checkinAt(db, u, day), { now })).question)
  }
  eq('9: all three before any repeats', new Set(served.slice(0, 3)).size, 3)
  eq('9: then the one seen longest ago, in turn', served.slice(3), [served[0], served[1], served[2], served[0]])
}
async function positions(db, n) {
  const u = await person(db, 1)
  await testers(db, u)
  await addQ(db, 101)
  await db.exec(`INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot, verified_at)
    SELECT '${u}', '${P(101)}', date '2028-01-01' + i, 'x', (date '2028-01-01' + i) + time '10:00' FROM generate_series(0, ${n - 1}) i`)
  await db.exec(`SELECT private.question_start('${u}', k.id, gen_random_uuid(), NULL, false, k.verified_at) FROM public.checkins k WHERE k.user_id = '${u}'`)
  const by = await rows(db, 'SELECT correct_shown AS p, count(*)::int AS c FROM public.question_attempts GROUP BY 1')
  const orders = await val(db, 'SELECT count(DISTINCT option_order)::int FROM public.question_attempts')
  const chi = [0, 1, 2].reduce((s, p) => s + ((by.find(x => x.p === p)?.c ?? 0) - n / 3) ** 2 / (n / 3), 0)
  return { chi, orders, by }
}
{
  const d = await positions(await fresh(), 900)
  // 2 degrees of freedom: a fair shuffle exceeds 27.6 about once in a million runs
  ok('9: the right answer sits evenly in the three places', d.chi < 27.6, d)
  eq('9: all six orders occur', d.orders, 6)
}

// ── 10. the clean-up's minute is its own ────────────────────────────────────
{
  const jobs = new Map()
  for (const f of readdirSync(dir('.')).filter(x => x.endsWith('.sql')).sort()) {
    if (/^-- ledger:undo-of /m.test(read(dir(f)))) continue
    const sql = read(dir(f)).replace(/--.*$/gm, '')
    for (const m of sql.matchAll(/cron\.(schedule|unschedule)\(\s*'([^']+)'(?:\s*,\s*'([^']+)')?/g)) {
      // a call with no literal schedule is a mention inside a check, not a job
      if (m[1] === 'schedule' && m[3]) jobs.set(m[2], m[3])
    }
  }
  const hit = (field, n) => field.split(',').some(part => {
    const [range, step = '1'] = part.split('/')
    const [lo, hi] = range === '*' ? [0, 59] : range.split('-').map(Number)
    return n >= lo && n <= (hi ?? (part.includes('/') ? 59 : lo)) && (n - lo) % Number(step) === 0
  })
  const clash = [...jobs].filter(([name, s]) => { const [m, h] = s.split(' '); return name !== 'question-cleanup' && m !== '*' && hit(m, 51) && hit(h, 1) })
  eq('10: control, the matcher sees the draw clean-up at its own minute', [hit('50', 50), hit('2-57/5', 52), hit('*/15', 45), hit('1,16', 16)], [true, true, true, true])
  eq('10: scheduled at 51 1', jobs.get('question-cleanup'), '51 1 * * *')
  ok('10: control, the schedules were read', jobs.size > 40, jobs.size)
  eq('10: no other timed job fires at 01:51', clash, [])
}

// ── 11. apply twice; the undo ───────────────────────────────────────────────
{
  const db = await fresh({ apply: false })
  const snap = async () => ({
    fns: await rows(db, `SELECT p.oid::regprocedure::text AS f, md5(p.prosrc) AS body, p.proacl::text AS acl, p.prosecdef AS d
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private') ORDER BY 1`),
    rel: await rows(db, `SELECT c.oid::regclass::text AS t, c.relrowsecurity AS rls, c.relacl::text AS acl FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('public','private') ORDER BY 1`),
    con: await rows(db, `SELECT conname, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`),
    cron: await rows(db, 'SELECT jobname, schedule, command FROM cron.job ORDER BY 1'),
    jobs: await rows(db, 'SELECT key, sort FROM public.data_jobs ORDER BY 1'),
  })
  const before = await snap()
  ok('11: applies', (await applyFile(db, dir(QF))).ok)
  const after = await snap()
  ok('11: applies a second time', (await applyFile(db, dir(QF))).ok)
  eq('11: the second apply changes nothing', await snap(), after)

  for (const f of ['20261349_undo_checkin_draw.sql', '20261350_undo_checkin_parts.sql']) {
    const r = await applyFile(db, dir(f))
    ok(`11: ${f} refuses while 20261343 is recorded`, fails(r, /undo the later files first.*20261343_checkin_questions\.sql/), r)
  }
  const refuse = async (name, setup, restore, re) => {
    await rows(db, setup)
    const r = await applyFile(db, dir(QU))
    ok(`11: undo refuses ${name}`, fails(r, re), r)
    await rows(db, restore)
  }
  for (const mode of ['testers', 'on']) await refuse(`while the switch is ${mode}`, `UPDATE public.checkin_part_settings SET mode='${mode}' WHERE part='questions'`,
    `UPDATE public.checkin_part_settings SET mode='off' WHERE part='questions'`, /questions switch is/)
  for (const f of ['20261344_checkin_photos.sql', '20261345_hidden_spots.sql']) await refuse(`while ${f} is applied`,
    `INSERT INTO public.schema_migrations_applied (filename) VALUES ('${f}')`, `DELETE FROM public.schema_migrations_applied WHERE filename = '${f}'`, /undo the later files first/)
  await addQ(db, 101)   // rows do not stop it: the header says they are lost
  const u = await applyFile(db, dir(QU))
  ok('11: undo applies', u.ok, u)
  eq('11: everything equal to before', await snap(), before)
  const u2 = await applyFile(db, dir(QU))
  ok('11: a second undo refuses', fails(u2, /not recorded/), u2)
  ok('11: apply again', (await applyFile(db, dir(QF))).ok)
  eq('11: same as the first apply', await snap(), after)

  const d2 = await build({ apply: false })
  ok('11: refuses without 20261342', fails(await applyFile(d2, dir(QF)), /20261342_checkin_draw\.sql is not recorded/))
}

// ── 12. red first: each probe fails on a copy with the rule broken ──────────
const red = async (name, mutate, probe) => ok(`12: red without ${name}`, (await probe(await fresh({ mutate }))) === false)
{
  const good = await fresh()
  // two starts at once: without the look-up, the unique key still answers ALREADY_ASKED, never a raw unique violation
  const lookUp = [[`  IF FOUND THEN\n    IF a.request_id = p_request_id`, `  IF FOUND AND false THEN\n    IF a.request_id = p_request_id`]]
  for (const [req, re] of [[2, /ALREADY_ASKED/], [1, null]]) {
    const db = await fresh({ mutate: lookUp })
    const u = await person(db, 1)
    await testers(db, u)
    await addQ(db, 101); await addQ(db, 101, 2)
    const c = await checkinAt(db, u)
    const a = v(await start(db, u, c))
    const b = await start(db, u, c, { req })
    ok(`12: the unique key decides (request ${req})`, re ? fails(b, re) : v(b).attempt_id === a.attempt_id, b)
    eq('12: still one attempt', await count(db, 'question_attempts'), 1)
  }
  const clean = async db => replyIsClean(await rawReply(db))
  ok('12: control, the reply probe passes on the file', await clean(good))
  await red('a clean start reply', [[`'attempt_id', a.id,`, `'attempt_id', a.id, 'correct', a.correct_shown,`]], clean)
  await red('one attempt per day, not per check-in', [
    [`UNIQUE (user_id, place_id, day)\n);`, `UNIQUE (user_id, place_id, day, checkin_id)\n);`],
    [`WHERE x.user_id = p_uid AND x.place_id = c.place_id AND x.day = c.checked_in_on;`, `WHERE x.user_id = p_uid AND x.checkin_id = c.id;`],
    [`ON CONFLICT (user_id, place_id, day) DO NOTHING`, `ON CONFLICT DO NOTHING`],
  ], async db => fails((await deleteAndAgain(db)).second, /ALREADY_ASKED/))
  await red('the 3 s of grace', [['+ 3))\n  ON CONFLICT', '+ 0))\n  ON CONFLICT']], async db => (await clock(db, false, 22)).out.result === 'right')
  await red('the guard round grant_ticket', [[`      BEGIN\n        v_n := private.grant_ticket(a.checkin_id, 'question', p_now);\n      EXCEPTION WHEN OTHERS THEN`,
    `      BEGIN\n        v_n := private.grant_ticket(a.checkin_id, 'question', p_now);\n      EXCEPTION WHEN division_by_zero THEN`]], async db => (await faulty(db)).out.ok)
  await red('the shuffle', [['v_pick := private.draw_index(private.random48(), 6);', 'v_pick := 0;']], async db => (await positions(db, 90)).chi < 27.6)
  await red('the owner check on answer', [['WHERE x.id = p_attempt_id AND x.user_id = p_uid FOR UPDATE;', 'WHERE x.id = p_attempt_id FOR UPDATE;']],
    async db => fails((await ownerOnly(db)).r, /ATTEMPT_NOT_FOUND/))
  await red('the 15 minute window', [["interval '15 minutes'", "interval '15 days'"]], async db => {
    const u = await person(db, 1); await testers(db, u); await addQ(db, 101)
    return fails(await start(db, u, await checkinAt(db, u), { now: at(901) }), /TOO_LATE/)
  })
  await red('save switched off', [['verified_at, updated_by)\n    VALUES (v_place, p_question', 'verified_at, updated_by, is_active)\n    VALUES (v_place, p_question'],
    [`p_question ->> 'source_note', v_ver, v_admin)\n    RETURNING id`, `p_question ->> 'source_note', v_ver, v_admin, true)\n    RETURNING id`]], async db => {
    const id = v(await save(db, question(101)))
    return (await count(db, 'checkin_questions', `id = '${id}' AND is_active`)) === 0
  })
  let msg = ''
  try { await fresh({ mutate: [[`('public.question_close(uuid)', 'authenticated'),`, `('public.question_close(uuid)', 'anon, authenticated'),`]] }) } catch (e) { msg = e.message }
  ok('12: the in-file check refuses an extra grant', /EXECUTE on public\.question_close/.test(msg), msg)
}

// ── 13. verify_schema.sql ───────────────────────────────────────────────────
{
  const VERIFY = read(dir('../verify_schema.sql'))
  const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
  const TOK = cut('  -- 1343-BEGIN', '  -- 1348-END')
  const FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
  const tokens = async d => { const r = await q(d, 'pg', `SELECT migration, object, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${TOK}\n) z`); return r.ok ? r.rows : [{ migration: 'ERROR', status: r.msg }] }
  const redOnes = t => t.filter(r => r.migration === '20261343_checkin_questions' && r.status !== true).length
  const kept = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES ('H','20261343_checkin_questions','x','OK'), ('H','20261348_undo_checkin_questions','x','OK')) ${FILTER} ORDER BY r.migration`)).rows.length

  const d = await fresh({ apply: false })
  const before = await tokens(d)
  ok('13 before apply: no error, the five 1343 tokens red, the undo token pending-green', before.length === 6 && redOnes(before) === 5 && before[5].status === true, before)
  eq('13 before apply: rows required', await kept(d), 2)
  ok('13: applies', (await applyFile(d, dir(QF))).ok)
  const up = await tokens(d)
  ok('13 applied: every token green', up.every(r => r.status === true), up)
  for (const [name, breakIt, heal] of [
    ['a client grant on a question table', 'GRANT SELECT ON public.checkin_questions TO authenticated', 'REVOKE SELECT ON public.checkin_questions FROM authenticated'],
    ['a client grant on the inner answer', 'GRANT EXECUTE ON FUNCTION private.question_answer(uuid,uuid,integer,text,timestamptz) TO authenticated', 'REVOKE EXECUTE ON FUNCTION private.question_answer(uuid,uuid,integer,text,timestamptz) FROM authenticated'],
    ['a missing active rule', 'ALTER TABLE public.place_stories DROP CONSTRAINT place_stories_active', 'ALTER TABLE public.place_stories ADD CONSTRAINT place_stories_active CHECK (NOT is_active OR (verified_at IS NOT NULL AND private.question_text_ok(story_i18n, 1200, true)))'],
    ['a job missing', `DELETE FROM public.data_jobs WHERE key='question-cleanup'`, `INSERT INTO public.data_jobs (key, runner, kind, cron_jobnames, schedule_note, switchable, expected_every, sort) VALUES ('question-cleanup','cron_sql','retention',ARRAY['question-cleanup'],NULL,false,interval '36 hours',72)`]]) {
    await rows(d, breakIt)
    eq(`13 RED: ${name} turns one token red`, redOnes(await tokens(d)), 1)
    await rows(d, heal)
  }
  ok('13: undo applies', (await applyFile(d, dir(QU))).ok)
  const down = await tokens(d)
  ok('13 undone: the undo-state token is green', down.at(-1).migration === '20261348_undo_checkin_questions' && down.at(-1).status === true, down)
  eq('13 undone: the 1343 rows are filtered, the undo row stays', await kept(d), 1)
}

done()
