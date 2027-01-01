// 20261355 (question_state, when a place is served, admin delete) and its held undo 20261356, against the PGlite harness
// (PostgreSQL 18; prod is 17.6).
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/test-checkin-questions-state-sql.mjs
// Every question, story and place is made up.
// NOT evidence of: PostgREST, or two concurrent sessions (PGlite is one connection: the row locks of the admin deletes are only read as text).
import { build, q, rows, one, val, ok, eq, done, refused, person, lit, setMode, join, week, visit, applyFile, dir, read,
  ADMIN, GUEST, U, P } from './lib/checkin-draw-fixture.mjs'

const QF = '20261343_checkin_questions.sql', QU = '20261348_undo_checkin_questions.sql'
const SF = '20261355_checkin_questions_state.sql', SU = '20261356_undo_checkin_questions_state.sql'
const LANGS = ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']
const DAY = '2027-01-05', NOON = `${DAY} 10:00:00+00`
const at = (sec, base = NOON) => new Date(Date.parse(base.replace(' ', 'T').replace('+00', 'Z')) + sec * 1000).toISOString()

const all = text => Object.fromEntries(LANGS.map(l => [l, `${text} (${l})`]))
const question = (place, n) => ({ place_id: P(place), kind: 'history', question_i18n: all(`Question ${n}`),
  options_i18n: [all(`Option A${n}`), all(`Option B${n}`), all(`Option C${n}`)], correct_index: 0, source_note: 'made up', verified_at: '2026-12-01T00:00:00Z' })
const story = place => ({ place_id: P(place), story_i18n: all('STORYMARK'), source_note: 'made up', verified_at: '2026-12-01T00:00:00Z' })
const J = v => `${lit(JSON.stringify(v))}::jsonb`

const qOn = (db, id, on) => rows(db, `SELECT public.admin_set_question_active('${id}', ${on})`, ADMIN)
const sOn = (db, place, on) => rows(db, `SELECT public.admin_set_place_story_active('${P(place)}', ${on})`, ADMIN)
const addQ = async (db, place, n = 1, active = true) => {
  const id = await val(db, `SELECT public.admin_save_question(${J(question(place, n))})`, ADMIN)
  if (active) await qOn(db, id, true)
  return id
}
const addStory = async (db, place, active = true) => {
  await rows(db, `SELECT public.admin_save_place_story(${J(story(place))})`, ADMIN)
  if (active) await sOn(db, place, true)
}
// a place that is served: a story and two questions
const openPlace = async (db, place = 101) => { await addStory(db, place); return [await addQ(db, place, 1), await addQ(db, place, 2)] }

const must = async (db, f) => { const r = await applyFile(db, dir(f)); if (!r.ok) throw new Error(`${f}: ${r.msg}`) }
// mutate: [from, to] pairs on the text of 20261355, its verification block cut; every anchor must be there, so the break provably landed
async function fresh({ mutate = [], apply = true, keepCheck = false } = {}) {
  const db = await build()
  await must(db, QF)
  if (!apply) return db
  if (!mutate.length) { await must(db, SF); return db }
  let sql = read(dir(SF))
  if (!keepCheck) sql = sql.replace(/-- verification:begin[\s\S]*?-- verification:end/, '')
  for (const [from, to] of mutate) {
    if (!sql.includes(from)) throw new Error(`mutant anchor not found: ${from}`)
    sql = sql.replace(from, () => to)
  }
  await db.exec(sql.replace(/^NOTIFY pgrst.*$/m, ''))
  return db
}

const mode = (db, m) => rows(db, `UPDATE public.checkin_part_settings SET mode = '${m}' WHERE part = 'questions'`)
const tester = (db, u) => rows(db, `INSERT INTO public.checkin_testers (user_id, added_by) VALUES ('${u}', '${ADMIN}') ON CONFLICT DO NOTHING`)
const testers = async (db, ...users) => { await mode(db, 'testers'); for (const u of users) await tester(db, u) }
const checkinAt = async (db, user, day = DAY, place = 101, now = `${day} 10:00:00+00`) => (await visit(db, user, day, place, now)).id
const RID = n => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const start = (db, u, checkin, { req = 1, now = NOON } = {}) =>
  q(db, 'pg', `SELECT private.question_start('${u}', '${checkin}', '${RID(req)}', NULL, false, '${now}') AS v`)
const answer = (db, u, attempt, choice, { now = at(5) } = {}) =>
  q(db, 'pg', `SELECT private.question_answer('${u}', '${attempt}', ${choice}, NULL, '${now}') AS v`)
const v = r => { if (!r.ok) throw new Error(r.msg); return r.rows[0].v }
const state = (db, u, checkin, now = NOON) =>
  val(db, `SELECT private.question_state(${u === null ? 'NULL' : `'${u}'`}, ${checkin === null ? 'NULL' : `'${checkin}'`}, '${now}')`)
const pubState = (db, who, checkin) => val(db, `SELECT public.question_state('${checkin}')`, who)
const right = (db, id) => val(db, `SELECT correct_shown FROM public.question_attempts WHERE id = '${id}'`)
const count = (db, t, where = 'true') => val(db, `SELECT count(*)::int FROM public.${t} WHERE ${where}`)
const fails = (r, re) => !r.ok && re.test(r.msg)

// ── 1. what question_state answers ──────────────────────────────────────────
{
  const db = await fresh()
  const u = await person(db, 1), other = await person(db, 2), plain = await person(db, 3)
  await openPlace(db)
  const c = await checkinAt(db, u), co = await checkinAt(db, other), cp = await checkinAt(db, plain)

  eq('1: switch off', await state(db, u, c), 'none')
  await testers(db, u, other)
  eq('1: a tester is ready', await state(db, u, c), 'ready')
  eq('1: a non-tester while testers', await state(db, plain, cp), 'none')
  await mode(db, 'on')
  eq('1: switch on, an ordinary account is ready', await state(db, plain, cp), 'ready')

  eq('1: someone else\'s check-in, though its owner is ready', [await state(db, u, co), await state(db, other, co)], ['none', 'ready'])
  eq('1: an unknown check-in', await state(db, u, U(77)), 'none')
  eq('1: no check-in id', await state(db, u, null), 'none')
  eq('1: nobody', await state(db, null, c), 'none')

  await rows(db, `UPDATE public.profiles SET ugc_banned_until = '2027-02-01' WHERE id = '${u}'`)
  eq('1: banned', await state(db, u, c), 'none')
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = '2026-01-01' WHERE id = '${u}'`)
  eq('1: the ban over', await state(db, u, c), 'ready')

  eq('1: at exactly 15:00', await state(db, u, c, at(900)), 'ready')
  eq('1: at 15:01', await state(db, u, c, at(901)), 'none')

  const g = await val(db, `INSERT INTO public.checkins (user_id, google_place_id, checked_in_on, display_name_snapshot, verified_at)
    VALUES ('${u}', 'ChIJmadeup0000000000000000', '${DAY}', 'x', '${NOON}') RETURNING id`)
  eq('1: a Google check-in', await state(db, u, g), 'none')

  // the place: no question, one, two without a story, story off, story on; then one of the two switched off
  const c2 = await checkinAt(db, u, DAY, 102)
  eq('1: a place with nothing', await state(db, u, c2), 'none')
  await addStory(db, 102, false)
  const first = await addQ(db, 102, 1)
  await sOn(db, 102, true)
  eq('1: one active question', await state(db, u, c2), 'none')
  await sOn(db, 102, false)
  const second = await addQ(db, 102, 2)
  eq('1: two questions, story off', await state(db, u, c2), 'none')
  await sOn(db, 102, true)
  eq('1: two questions, story on', await state(db, u, c2), 'ready')
  await qOn(db, second, false)
  eq('1: two questions of which one is off', await state(db, u, c2), 'none')
  await qOn(db, second, true)
  await rows(db, `DELETE FROM public.place_stories WHERE place_id = '${P(102)}'`)
  eq('1: two questions, no story saved', await state(db, u, c2), 'none')
  ok('1: control, the first question is still there', (await count(db, 'checkin_questions', `id = '${first}'`)) === 1)
}

// tried: whatever came of the attempt
{
  const db = await fresh()
  await openPlace(db)
  const play = async (n, then) => {
    const u = await person(db, n)
    await testers(db, u)
    const c = await checkinAt(db, u)
    eq(`1: ready before, person ${n}`, await state(db, u, c), 'ready')
    const a = v(await start(db, u, c))
    await then(u, a)
    return { u, c, a }
  }
  const open = await play(1, async () => {})
  eq('1: tried while open', await state(db, open.u, open.c), 'tried')
  const left = await play(2, (u, a) => rows(db, `SELECT public.question_close('${a.attempt_id}')`, u))
  eq('1: tried after left', await state(db, left.u, left.c), 'tried')
  const wrong = await play(3, async (u, a) => v(await answer(db, u, a.attempt_id, ((await right(db, a.attempt_id)) + 1) % 3)))
  eq('1: tried after wrong', await state(db, wrong.u, wrong.c), 'tried')
  const good = await play(4, async (u, a) => v(await answer(db, u, a.attempt_id, await right(db, a.attempt_id))))
  eq('1: tried after right', await state(db, good.u, good.c), 'tried')
  const late = await play(5, async (u, a) => v(await answer(db, u, a.attempt_id, 0, { now: at(60) })))
  eq('1: tried after timeout', await state(db, late.u, late.c), 'tried')
  eq('1: the five results', (await rows(db, 'SELECT result FROM public.question_attempts ORDER BY 1')).map(x => x.result), ['left', 'open', 'right', 'timeout', 'wrong'])
  eq('1: tried after the 15 minutes too', await state(db, open.u, open.c, at(5000)), 'tried')
  eq('1: someone else\'s tried check-in reads none', await state(db, left.u, open.c), 'none')

  await rows(db, `DELETE FROM public.checkins WHERE id = '${good.c}'`, good.u)
  const again = await checkinAt(db, good.u)
  ok('1: control, a second check-in at the same place and day', again !== good.c)
  eq('1: tried for it', await state(db, good.u, again), 'tried')
  await rows(db, `UPDATE public.checkin_questions SET is_active = false`)
  eq('1: tried after the place has closed', await state(db, open.u, open.c), 'tried')
}

// ── 2. through the public function: who may call, and what it reads ─────────
{
  const db = await fresh()
  await openPlace(db)
  const u = await person(db, 1), other = await person(db, 2)
  await testers(db, u, other)
  await rows(db, `SELECT public.accept_checkin_notice('2026-10-02')`, u)
  const real = (await rows(db, `SELECT checkin_id FROM public.check_in('${P(101)}', 35.0, 33.0, 10)`, u))[0].checkin_id
  eq('2: the owner is ready', await pubState(db, u, real), 'ready')
  eq('2: another account', await pubState(db, other, real), 'none')
  eq('2: a guest', await pubState(db, GUEST, real), 'none')
  await refused(db, '2: anon', 'anon', `SELECT public.question_state('${real}')`, /permission denied/)
  await refused(db, '2: service_role', 'service', `SELECT public.question_state('${real}')`, /permission denied/)
  for (const who of ['anon', u, GUEST, ADMIN, 'service']) {
    await refused(db, `2: private state as ${who}`, who, `SELECT private.question_state('${u}', '${real}', now())`, /permission denied/)
    await refused(db, `2: private place rule as ${who}`, who, `SELECT private.question_place_open('${P(101)}')`, /permission denied/)
  }
  eq('2: no place is not open', await val(db, 'SELECT private.question_place_open(NULL)'), false)
  eq('2: control, the place is', await val(db, `SELECT private.question_place_open('${P(101)}')`), true)
  eq('2: both state functions are STABLE', (await rows(db, `SELECT provolatile AS v FROM pg_proc WHERE proname = 'question_state'`)).map(x => x.v), ['s', 's'])

  const everything = () => val(db, `SELECT jsonb_build_array(${['checkins', 'question_attempts', 'checkin_questions', 'place_stories',
    'draw_tickets', 'draw_ticket_misses', 'checkin_part_settings', 'checkin_testers', 'profiles'].map(t =>
    `(SELECT jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text) FROM public.${t} x)`).join(', ')})`)
  const before = await everything()
  for (let i = 0; i < 25; i++) for (const who of [u, other, GUEST]) await pubState(db, who, real)
  eq('2: many calls change no row', await everything(), before)
  ok('2: and the day\'s attempt is still there to use', (await q(db, u, `SELECT public.question_start('${real}', '${RID(1)}')`)).ok)
  eq('2: then it reads tried', await pubState(db, u, real), 'tried')
}

// ── 3. state and start agree, over every combination ────────────────────────
// Returns one row per combination: what was expected, what question_state said, what question_start then did.
async function matrix(db) {
  for (let nq = 0; nq <= 3; nq++) for (let s = 0; s <= 2; s++) {
    const place = 101 + nq * 3 + s
    if (s) await addStory(db, place, s === 2)
    for (let n = 1; n <= nq; n++) await addQ(db, place, n)
    await addQ(db, place, 9, false)   // switched off: what an earlier attempt can point at
  }
  for (let i = 0; i < 5; i++) await person(db, 40 + i)   // 40+tester*2+ban asks; 44 owns the check-ins that are someone else's
  await tester(db, U(42)); await tester(db, U(43))
  await rows(db, `UPDATE public.profiles SET ugc_banned_until = '2027-02-01' WHERE id IN ('${U(41)}', '${U(43)}')`)
  await db.exec(`
    CREATE TABLE public.m_out (mode text, att text, nq int, story int, tester int, ban int, own int, old int, want text, said text, did text);
    CREATE FUNCTION public.m_run() RETURNS void LANGUAGE plpgsql AS $m$
    DECLARE
      r record; i int := 0; v_u uuid; v_owner uuid; v_place uuid; v_day date; v_c uuid; v_said text; v_did text; v_want text;
    BEGIN
      FOR r IN SELECT * FROM unnest(ARRAY['off','testers','on']) m, unnest(ARRAY['none','open','left']) att, generate_series(0,3) nq,
                 generate_series(0,2) story, generate_series(0,1) tester, generate_series(0,1) ban, generate_series(0,1) own, generate_series(0,1) old LOOP
        i := i + 1;
        v_u := ('b0000000-0000-4000-8000-' || lpad((40 + r.tester * 2 + r.ban)::text, 12, '0'))::uuid;
        v_owner := CASE WHEN r.own = 1 THEN v_u ELSE '${U(44)}'::uuid END;
        v_place := ('a0000000-0000-4000-8000-' || lpad((101 + r.nq * 3 + r.story)::text, 12, '0'))::uuid;
        v_day := date '2030-01-01' + i;
        UPDATE public.checkin_part_settings SET mode = r.m WHERE part = 'questions';
        INSERT INTO public.checkins (user_id, place_id, checked_in_on, display_name_snapshot, verified_at)
        VALUES (v_owner, v_place, v_day, 'x', timestamptz '${NOON}' - r.old * interval '901 seconds') RETURNING id INTO v_c;
        IF r.att <> 'none' THEN
          INSERT INTO public.question_attempts (user_id, place_id, question_id, day, checkin_id, request_id, option_order, correct_shown, shown, started_at, deadline_at, result)
          SELECT v_owner, v_place, x.id, v_day, v_c, gen_random_uuid(), ARRAY[0,1,2]::smallint[], 0, '{}', timestamptz '${NOON}', timestamptz '${NOON}', r.att
            FROM public.checkin_questions x WHERE x.place_id = v_place AND NOT x.is_active;
        END IF;
        v_want := CASE WHEN r.m = 'off' OR (r.m = 'testers' AND r.tester = 0) OR r.ban = 1 OR r.own = 0 THEN 'none'
                       WHEN r.att <> 'none' THEN 'tried' WHEN r.old = 1 OR r.nq < 2 OR r.story < 2 THEN 'none' ELSE 'ready' END;
        v_said := private.question_state(v_u, v_c, '${NOON}');
        BEGIN
          PERFORM private.question_start(v_u, v_c, gen_random_uuid(), NULL, false, '${NOON}');
          v_did := 'ready';
        EXCEPTION WHEN raise_exception THEN
          v_did := CASE WHEN SQLERRM = 'ALREADY_ASKED' THEN 'tried' ELSE 'none' END;
        END;
        INSERT INTO public.m_out VALUES (r.m, r.att, r.nq, r.story, r.tester, r.ban, r.own, r.old, v_want, v_said, v_did);
      END LOOP;
    END $m$;
    SELECT public.m_run();`)
  return {
    cells: await count(db, 'm_out'),
    disagree: await count(db, 'm_out', 'said IS DISTINCT FROM did'),
    wrong: await count(db, 'm_out', 'said IS DISTINCT FROM want OR did IS DISTINCT FROM want'),
    sample: await rows(db, 'SELECT * FROM public.m_out WHERE said IS DISTINCT FROM want OR did IS DISTINCT FROM want LIMIT 3'),
    answers: await rows(db, 'SELECT said, count(*)::int AS n FROM public.m_out GROUP BY 1 ORDER BY 1'),
  }
}
{
  const m = await matrix(await fresh())
  eq('3: every combination was run', m.cells, 3 * 3 * 4 * 3 * 2 * 2 * 2 * 2)
  eq('3: ready exactly when start succeeds, tried exactly when ALREADY_ASKED', m.disagree, 0)
  ok('3: and both are what the rules say', m.wrong === 0, m.sample)
  eq('3: all three answers occurred', m.answers.map(x => x.said), ['none', 'ready', 'tried'])
  console.log('matrix', m.cells, JSON.stringify(m.answers))
}

// ── 4. the place rule inside question_start ─────────────────────────────────
{
  const db = await fresh()
  const u = await person(db, 1)
  await testers(db, u)
  await addQ(db, 101, 1)
  await addStory(db, 101)
  const c = await checkinAt(db, u)
  ok('4: one active question', fails(await start(db, u, c), /NO_QUESTION/))
  const two = await addQ(db, 101, 2)
  await sOn(db, 101, false)
  ok('4: no active story', fails(await start(db, u, c), /NO_QUESTION/))
  eq('4: neither used the day up', await count(db, 'question_attempts'), 0)
  await sOn(db, 101, true)
  const a = v(await start(db, u, c))
  eq('4: served with both', Object.keys(a).sort(), ['attempt_id', 'options', 'question', 'seconds'])
  await qOn(db, two, false)
  await sOn(db, 101, false)
  eq('4: a running attempt still replays after the place closes', v(await start(db, u, c, { now: at(3) })).attempt_id, a.attempt_id)
  ok('4: another request is told it was asked', fails(await start(db, u, c, { req: 2 }), /ALREADY_ASKED/))
  const other = await person(db, 2)
  await tester(db, other)
  ok('4: control, a new start there is refused', fails(await start(db, other, await checkinAt(db, other)), /NO_QUESTION/))
}
{
  // two questions in turn; a third joins and is the next one served
  const db = await fresh()
  await openPlace(db)
  const runs = []
  for (let i = 1; i <= 20; i++) {
    const u = await person(db, i)
    await testers(db, u)
    const seen = []
    for (let d = 1; d <= 3; d++) {
      const day = `2027-02-0${d}`, now = `${day} 10:00:00+00`
      seen.push(v(await start(db, u, await checkinAt(db, u, day), { now })).question)
    }
    runs.push(seen)
  }
  ok('4: visit 2 is the other one, visit 3 is visit 1 again (20 people)', runs.every(s => s[0] !== s[1] && s[2] === s[0]), runs)

  await addQ(db, 101, 3)
  const u = U(1)
  const later = []
  for (let d = 4; d <= 7; d++) {
    const day = `2027-02-0${d}`, now = `${day} 10:00:00+00`
    later.push(v(await start(db, u, await checkinAt(db, u, day), { now })).question)
  }
  eq('4: a third question, never had, comes first', later[0], 'Question 3 (English)')
  eq('4: then each of the three once before any repeat', [new Set(later.slice(0, 3)).size, later[3]], [3, later[0]])
}
{
  // the draw off: a result and the story, no ticket, also when the draw opens afterwards
  const db = await fresh()
  await openPlace(db)
  const u = await person(db, 1)
  await testers(db, u)
  const c = await checkinAt(db, u)
  const a = v(await start(db, u, c))
  const choice = await right(db, a.attempt_id)
  const out = v(await answer(db, u, a.attempt_id, choice))
  eq('4: draw off: right, the story, nothing earned', [out.result, out.story, out.tickets_added], ['right', 'STORYMARK (English)', 0])
  eq('4: no ticket and no miss', [await count(db, 'draw_tickets'), await count(db, 'draw_ticket_misses')], [0, 0])
  await setMode(db, 'testers', '2027-01-04')
  await week(db, '2027-01-04', true)
  await join(db, u)
  eq('4: the same answer after the draw opens', v(await answer(db, u, a.attempt_id, choice)).tickets_added, 0)
  eq('4: still no ticket and no miss', [await count(db, 'draw_tickets'), await count(db, 'draw_ticket_misses')], [0, 0])
}

// ── 5. admin delete ─────────────────────────────────────────────────────────
const del = (db, id, who = ADMIN) => q(db, who, `SELECT public.admin_delete_question('${id}')`)
const delStory = (db, place, who = ADMIN) => q(db, who, `SELECT public.admin_delete_place_story('${P(place)}')`)
// one right answer each on the same question, by: 'testers' | 'others' | 'both'; the question is switched off at the end
async function played(db, by) {
  const [id] = await openPlace(db)
  await setMode(db, 'testers', '2027-01-04')
  await week(db, '2027-01-04', true)
  await mode(db, 'on')
  const who = { testers: [true], others: [false], both: [true, false] }[by]
  for (const [i, isTester] of who.entries()) {
    const u = await person(db, i + 1)
    if (isTester) await tester(db, u)
    await join(db, u)
    const a = v(await start(db, u, await checkinAt(db, u)))
    // which of the two was served is random: point the attempt at the one to be deleted
    await rows(db, `UPDATE public.question_attempts SET question_id = '${id}' WHERE id = '${a.attempt_id}'`)
    v(await answer(db, u, a.attempt_id, await right(db, a.attempt_id)))
  }
  await qOn(db, id, false)
  return { id }
}
const kept = async db => ({
  tickets: await rows(db, 'SELECT user_id, checkin_id, source, slot FROM public.draw_tickets ORDER BY 1, 2, 3, 4'),
  checkins: await rows(db, 'SELECT id, user_id, place_id FROM public.checkins ORDER BY 1'),
})
{
  const db = await fresh()
  const u = await person(db, 1)
  const id = await addQ(db, 101, 1)
  await addStory(db, 101)
  for (const [name, fn] of [['admin_delete_question', `admin_delete_question('${id}')`], ['admin_delete_place_story', `admin_delete_place_story('${P(101)}')`]]) {
    await refused(db, `5: ${name} by a customer`, u, `SELECT public.${fn}`, /ADMIN_ONLY/)
    await refused(db, `5: ${name} by a guest`, GUEST, `SELECT public.${fn}`, /ADMIN_ONLY/)
    await refused(db, `5: ${name} by anon`, 'anon', `SELECT public.${fn}`, /permission denied/)
    await refused(db, `5: ${name} by service_role`, 'service', `SELECT public.${fn}`, /permission denied/)
  }
  ok('5: an active question stays', fails(await del(db, id), /^STILL_ACTIVE/))
  ok('5: an active story stays', fails(await delStory(db, 101), /^STILL_ACTIVE/))
  ok('5: an unknown question', fails(await del(db, U(77)), /^NOT_FOUND/))
  ok('5: an unknown story', fails(await delStory(db, 105), /^NOT_FOUND/))
  eq('5: nothing went', [await count(db, 'checkin_questions'), await count(db, 'place_stories')], [1, 1])
  await qOn(db, id, false)
  ok('5: switched off and never asked: deleted', (await del(db, id)).ok)
  eq('5: gone', await count(db, 'checkin_questions'), 0)
  await sOn(db, 101, false)
  ok('5: a switched-off story: deleted', (await delStory(db, 101)).ok)
  eq('5: the story is gone', await count(db, 'place_stories'), 0)
}
{
  const db = await fresh()
  const { id } = await played(db, 'testers')
  const before = await kept(db)
  ok('5: control, one attempt and its tickets', (await count(db, 'question_attempts', `question_id = '${id}'`)) === 1 && before.tickets.length > 0, before.tickets)
  ok('5: only testers\' attempts: deleted', (await del(db, id)).ok)
  eq('5: no attempt left behind', await count(db, 'question_attempts'), 0)
  eq('5: tickets and check-ins unchanged', await kept(db), before)

  const questions = await rows(db, 'SELECT * FROM public.checkin_questions ORDER BY id')
  await sOn(db, 101, false)
  ok('5: the story, after play', (await delStory(db, 101)).ok)
  eq('5: story delete leaves tickets and check-ins', await kept(db), before)
  eq('5: and the questions', await rows(db, 'SELECT * FROM public.checkin_questions ORDER BY id'), questions)
}
for (const by of ['others', 'both']) {
  const db = await fresh()
  const { id } = await played(db, by)
  const before = await kept(db), attempts = await count(db, 'question_attempts')
  eq(`5: control (${by}), attempts on the question`, await count(db, 'question_attempts', `question_id = '${id}'`), by === 'both' ? 2 : 1)
  ok(`5: attempts by ${by}: refused`, fails(await del(db, id), /^HAS_ATTEMPTS/))
  eq(`5: ${by}: question, attempts and tickets all still there`,
    [await count(db, 'checkin_questions', `id = '${id}'`), await count(db, 'question_attempts'), await kept(db)], [1, attempts, before])
  await sOn(db, 101, false)
  ok(`5: ${by}: the story goes all the same`, (await delStory(db, 101)).ok)
  eq(`5: ${by}: attempts and tickets unchanged by it`, [await count(db, 'question_attempts'), await kept(db)], [attempts, before])
}

// ── 6. apply twice, refusals, the undo ──────────────────────────────────────
const snap = async db => ({
  fns: await rows(db, `SELECT p.oid::regprocedure::text AS f, md5(p.prosrc) AS body, p.proacl::text AS acl, p.prosecdef AS d, p.proconfig::text AS cfg
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public','private') ORDER BY 1`),
  rel: await rows(db, `SELECT c.oid::regclass::text AS t, c.relrowsecurity AS rls, c.relacl::text AS acl FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public','private') ORDER BY 1`),
  con: await rows(db, `SELECT conname, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`),
  ledger: await rows(db, `SELECT filename, checksum FROM public.schema_migrations_applied WHERE filename <> '${SU}' ORDER BY 1`),
})
const switches = db => rows(db, 'SELECT * FROM public.checkin_part_settings ORDER BY part')
const refusesWith = async (db, name, f, re) => {
  const before = await snap(db)
  const r = await applyFile(db, dir(f))
  ok(`6: ${name}`, fails(r, re), r)
  eq(`6: ${name}: nothing changed`, await snap(db), before)
}
const breakFn = async (db, sig, from, to) => {
  const def = await val(db, `SELECT pg_get_functiondef('${sig}'::regprocedure)`)
  if (!def.includes(from)) throw new Error(`break anchor not found in ${sig}: ${from}`)
  await db.exec(def.replace(from, () => to))
  return () => db.exec(def)
}
const START = 'private.question_start(uuid,uuid,uuid,text,boolean,timestamptz)'
{
  const db = await fresh({ apply: false })
  await testers(db, await person(db, 1))
  const before = await snap(db), sw = await switches(db)
  await must(db, SF)
  const after = await snap(db)
  await must(db, SF)
  eq('6: a second apply changes nothing', await snap(db), after)
  eq('6: no switch row changes', await switches(db), sw)
  eq('6: new functions', after.fns.length - before.fns.length, 5)
  eq('6: question_start keeps owner and grants', after.fns.find(x => x.f.startsWith('private.question_start')).acl, before.fns.find(x => x.f.startsWith('private.question_start')).acl)

  await mode(db, 'testers')
  await refusesWith(db, 'the undo refuses while the switch is testers', SU, /questions switch is testers/)
  await mode(db, 'on')
  await refusesWith(db, 'the undo refuses while the switch is on', SU, /questions switch is on/)
  await refusesWith(db, '20261348 refuses while 20261355 is recorded', QU, /undo the later files first.*20261355_checkin_questions_state\.sql/)
  await mode(db, 'off')
  await must(db, SU)
  eq('6: after the undo, as before', await snap(db), before)
  await refusesWith(db, 'a second undo refuses', SU, /not recorded/)
  await must(db, SF)
  eq('6: apply again, as the first time', await snap(db), after)
  await must(db, SU)
  await must(db, QU)
  eq('6: 20261348 works after 20261356', await val(db, `SELECT to_regclass('public.checkin_questions') IS NULL`), true)
}
{
  await refusesWith(await build(), 'refuses without 20261343', SF, /20261343_checkin_questions\.sql is not recorded/)
  const db = await fresh({ apply: false })
  const heal = await breakFn(db, START, `RAISE EXCEPTION 'TOO_LATE'`, `RAISE EXCEPTION 'TOO_LATE2'`)
  await refusesWith(db, 'refuses when the live question_start differs', SF, /question_start is not the text.*live md5 [0-9a-f]{32}, expected/)
  await heal()
  await must(db, SF)
  await breakFn(db, 'private.question_place_open(uuid)', '>= 2', '>= 1')
  await refusesWith(db, 'refuses when a new function already has another body', SF, /question_place_open\(uuid\) already exists with another body/)
  await refusesWith(await fresh({ apply: false }), 'the undo refuses before the file', SU, /not recorded/)
}

// ── 7. verify_schema.sql ────────────────────────────────────────────────────
{
  const VERIFY = read(dir('../verify_schema.sql'))
  const cut = (from, to) => { const a = VERIFY.indexOf(from), b = VERIFY.indexOf(to, a + 1); if (a < 0 || b < 0) throw new Error(`verify_schema anchor missing: ${from}`); return VERIFY.slice(a, b) }
  const TOK = cut('  -- 1355-BEGIN', '  -- 1356-END')
  const FILTER = cut('-- undo-filter:begin', '-- undo-filter:end')
  const tokens = async d => { const r = await q(d, 'pg', `SELECT migration, object, status FROM (SELECT ''::text AS migration, ''::text AS object, false AS status WHERE false ${TOK}\n) z`); return r.ok ? r.rows : [{ migration: 'ERROR', status: r.msg }] }
  const redOnes = t => t.filter(r => r.status !== true).length
  const keptRows = async d => (await q(d, 'pg', `WITH report(section, migration, object, status) AS (VALUES ('C','20261355_checkin_questions_state','x','OK'),
    ('G','20261355_checkin_questions_state','x','OK'), ('H','20261355_checkin_questions_state','x','OK'), ('H','20261356_undo_checkin_questions_state','x','OK')) ${FILTER} ORDER BY r.migration`)).rows.length
  for (const name of ['question_state', 'admin_delete_question', 'admin_delete_place_story']) {
    eq(`7: ${name} is in the C and G lists`, VERIFY.split(`('20261355_checkin_questions_state','${name}')`).length - 1, 2)
  }

  const bare = await tokens(await build())
  ok('7 without 20261343: no error', bare.length === 5 && redOnes(bare) === 4, bare)
  const d = await fresh({ apply: false })
  const before = await tokens(d)
  ok('7 before apply: four 1355 tokens red, the undo token pending-green', before.length === 5 && redOnes(before) === 4 && before[4].status === true, before)
  eq('7 before apply: rows required', await keptRows(d), 4)
  await must(d, SF)
  const up = await tokens(d)
  ok('7 applied: every token green', redOnes(up) === 0 && up.length === 5, up)
  eq('7 applied: rows required', await keptRows(d), 4)
  for (const [name, sig, from, to] of [
    ['the place rule loosened', 'private.question_place_open(uuid)', '>= 2', '>= 1'],
    ['start not asking the rule', START, 'IF NOT private.question_place_open(c.place_id)', 'IF false'],
    ['state without the ban', 'private.question_state(uuid,uuid,timestamptz)', 'p.ugc_banned_until > p_now', 'false'],
    ['delete without the attempt rule', 'public.admin_delete_question(uuid)', `RAISE EXCEPTION 'HAS_ATTEMPTS'`, 'NULL'],
    ['a story delete while active', 'public.admin_delete_place_story(uuid)', `IF v_active THEN`, 'IF false THEN'],
  ]) {
    const heal = await breakFn(d, sig, from, to)
    eq(`7 RED: ${name} turns one token red`, redOnes(await tokens(d)), 1)
    await heal()
  }
  await rows(d, 'GRANT EXECUTE ON FUNCTION private.question_state(uuid,uuid,timestamptz) TO authenticated')
  eq('7 RED: a client grant on the inner state turns one token red', redOnes(await tokens(d)), 1)
  await rows(d, 'REVOKE EXECUTE ON FUNCTION private.question_state(uuid,uuid,timestamptz) FROM authenticated')
  eq('7: healed', redOnes(await tokens(d)), 0)
  await must(d, SU)
  const down = await tokens(d)
  ok('7 undone: the undo-state token is green', down[4].migration === '20261356_undo_checkin_questions_state' && down[4].status === true, down)
  eq('7 undone: the 1355 rows are filtered, the undo row stays', await keptRows(d), 1)
  await must(d, SF)
  eq('7 applied again: rows required', await keptRows(d), 4)
  await must(d, SU)
  await must(d, QU)
  eq('7 both undone: still filtered', await keptRows(d), 1)
}

// ── 8. red first: each probe fails on a copy with the rule broken ───────────
const red = async (name, mutate, probe) => {
  const good = await probe(await fresh())
  const broken = await probe(await fresh({ mutate }))
  ok(`8: red without ${name}`, good === true && broken === false, { good, broken })
  if (good === true && broken === false) console.log('red:', name)
}
const m3 = async db => (await matrix(db)).wrong === 0
await red('the owner filter', [['SELECT k.place_id, k.checked_in_on, k.verified_at INTO c FROM public.checkins k WHERE k.id = p_checkin_id AND k.user_id = p_uid;',
  'SELECT k.place_id, k.checked_in_on, k.verified_at INTO c FROM public.checkins k WHERE k.id = p_checkin_id;']], m3)
await red('the second question (2 to 1)', [['x.is_active) >= 2', 'x.is_active) >= 1']], m3)
await red('the story check', [['SELECT EXISTS (SELECT 1 FROM public.place_stories s WHERE s.place_id = p_place_id AND s.is_active)', 'SELECT true']], m3)
await red('the 15 minute window', [[`IF (c.verified_at >= p_now - interval '15 minutes') IS NOT TRUE THEN RETURN 'none'; END IF;`, '']], m3)
await red('the ban', [[`IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_uid AND p.ugc_banned_until > p_now) THEN RETURN 'none'; END IF;`, '']], m3)
await red('the switch (part_mode)', [[`IF private.part_mode(p_uid, 'questions') = 'off' THEN RETURN 'none'; END IF;`, '']], m3)
await red('the day\'s attempt', [[`AND x.day = c.checked_in_on) THEN RETURN 'tried'; END IF;`, `AND false) THEN RETURN 'tried'; END IF;`]], m3)
await red('the line in question_start', [[`  IF NOT private.question_place_open(c.place_id) THEN RAISE EXCEPTION 'NO_QUESTION'; END IF;\n\n`, '\n']], m3)

const denies = (re, f) => async db => fails(await f(db), re)
await red('STILL_ACTIVE on a question', [[`IF v_active THEN RAISE EXCEPTION 'STILL_ACTIVE'; END IF;\n  IF EXISTS`, 'IF EXISTS']],
  denies(/^STILL_ACTIVE/, async db => del(db, await addQ(db, 101))))
await red('STILL_ACTIVE on a story', [[`IF v_active THEN RAISE EXCEPTION 'STILL_ACTIVE'; END IF;\n  -- attempts`, '-- attempts']],
  denies(/^STILL_ACTIVE/, async db => { await addStory(db, 101); return delStory(db, 101) }))
await red('HAS_ATTEMPTS', [[`RAISE EXCEPTION 'HAS_ATTEMPTS';`, 'NULL;']],
  denies(/^HAS_ATTEMPTS/, async db => del(db, (await played(db, 'others')).id)))
await red('the tester exemption', [['AND NOT EXISTS (SELECT 1 FROM public.checkin_testers t WHERE t.user_id = a.user_id)', '']],
  async db => (await del(db, (await played(db, 'testers')).id)).ok)
for (const [fn, mutate] of [
  ['admin_delete_question', [[`  PERFORM private.admin_gate();\n  -- its own statement`, '  -- its own statement']]],
  ['admin_delete_place_story', [[`  PERFORM private.admin_gate();\n  SELECT x.is_active INTO v_active FROM public.place_stories`, '  SELECT x.is_active INTO v_active FROM public.place_stories']]],
]) {
  await red(`the admin gate on ${fn}`, mutate, denies(/ADMIN_ONLY/, async db => {
    const u = await person(db, 1)
    const id = await addQ(db, 101, 1, false)
    await addStory(db, 101, false)
    return fn === 'admin_delete_question' ? del(db, id, u) : delStory(db, 101, u)
  }))
}
const closedTo = sql => denies(/permission denied/, async db => q(db, await person(db, 1), sql))
await red('the grants of the inner state', [[`('private.question_state(uuid,uuid,timestamptz)', ''),`, `('private.question_state(uuid,uuid,timestamptz)', 'authenticated'),`]],
  closedTo(`SELECT private.question_state('${U(1)}', '${U(1)}', now())`))
await red('the grants of the public state', [[`('public.question_state(uuid)', 'authenticated'),`, `('public.question_state(uuid)', 'anon, authenticated'),`]],
  denies(/permission denied/, db => q(db, 'anon', `SELECT public.question_state('${U(1)}')`)))
{
  let msg = ''
  try { await fresh({ keepCheck: true, mutate: [[`('public.question_state(uuid)', 'authenticated'),`, `('public.question_state(uuid)', 'anon, authenticated'),`]] }) } catch (e) { msg = e.message }
  ok('8: the in-file check refuses an extra grant', /1355: EXECUTE on public\.question_state/.test(msg), msg)
}

done()
