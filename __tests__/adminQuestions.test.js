// utils/adminQuestions.js: the pure rules of Admin → "History questions" and the import run. Every place, question and answer is invented.
import {
  LANGS, checkBlock, compareRefs, refOf, parseInstant, editedVerifiedAt, textLength, questionProblems, diffFields, decide,
  openState, openLines, closesPlace, groupPlaces, prepareImport, runImport, previewLine, resultLine, refusalText, writeErrorText,
  loadQuestions, loadQuestionMode, setQuestionActive, deleteQuestion, placeLines, importFinished,
  CALL_TIMEOUT_MS, IMPORT_BUSY, opensPlace, planImport, storedLast,
} from '../utils/adminQuestions'

const PLACE = '11111111-1111-4111-8111-111111111111'
const PLACE_2 = '22222222-2222-4222-8222-222222222222'
const NOW = Date.parse('2027-01-01T12:00:00Z')

const langs = t => Object.fromEntries(LANGS.map(l => [l, `${t} ${l}`]))
const question = (ref, extra = {}) => ({
  ref, kind: 'look', question_i18n: langs(`invented question ${ref}`), options_i18n: [langs('red'), langs('green'), langs('blue')],
  correct_index: 0, source_note: `${ref} · invented source`, verified_at: '2026-06-01T09:00:00Z', ...extra,
})
const story = (ref, extra = {}) => ({ ref, story_i18n: langs(`invented story ${ref}`), source_note: `${ref} · invented source`, verified_at: '2026-06-01', ...extra })
const block = (places) => ({
  version: 1,
  places: places ?? [{ place_id: PLACE, place_name: 'Invented Tower', story: story('9.S'), questions: [question('9.1'), question('9.2'), question('9.10')] }],
})
const text = b => JSON.stringify(b ?? block())

const reversed = o => Object.fromEntries(Object.entries(o).reverse())
const offline = { data: null, error: { message: 'Network request failed' }, status: 0 }
const refusal = message => ({ data: null, error: { code: 'P0001', message }, status: 400 })
const ok = data => ({ data, error: null, status: 200 })

// A stand-in for the admin_* functions: a save is stored switched off, and jsonb gives keys back in another order.
function fakeServer({ names = [[PLACE, 'Invented Tower'], [PLACE_2, 'Invented Gate']] } = {}) {
  const server = { questions: [], stories: [], calls: [], hook: null, next: 0 }
  const store = p => ({
    ...p, verified_at: p.verified_at.replace('Z', '+00:00'), is_active: false, place_name: 'Invented Tower',
    ...(p.story_i18n ? { story_i18n: reversed(p.story_i18n) } : { question_i18n: reversed(p.question_i18n), options_i18n: p.options_i18n.map(reversed) }),
  })
  server.apply = (fn, args) => {
    if (fn === 'admin_list_checkin_questions') {
      const here = r => !args.p_place_id || r.place_id === args.p_place_id
      return ok(JSON.parse(JSON.stringify({ questions: server.questions.filter(here), stories: server.stories.filter(here) })))
    }
    if (fn === 'admin_save_question') {
      const id = args.p_question.id ?? `q${++server.next}`
      server.questions = [...server.questions.filter(q => q.id !== id), { ...store(args.p_question), id }]
      return ok(id)
    }
    if (fn === 'admin_save_place_story') {
      server.stories = [...server.stories.filter(s => s.place_id !== args.p_story.place_id), store(args.p_story)]
      return ok(null)
    }
    throw new Error(`unexpected ${fn}`)
  }
  server.client = {
    from: () => ({ select: () => ({ in: async (_, ids) => ok(names.filter(([id]) => ids.includes(id)).map(([id, name]) => ({ id, name }))) }) }),
    rpc: async (fn, args) => {
      server.calls.push([fn, args])
      return server.hook?.(fn, args) ?? server.apply(fn, args)
    },
  }
  server.writes = () => server.calls.filter(c => /save|active|delete/.test(c[0]))
  return server
}

const preview = async (server, b) => {
  const res = await prepareImport(server.client, text(b), NOW)
  expect(res.problems).toBeUndefined()
  return res.items
}
const importAll = async (server, b) => runImport(server.client, await preview(server, b))
const results = out => out.results.map(r => [r.item.ref, r.result])

let consoleSpies
beforeEach(() => { consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => jest.spyOn(console, k)) })
afterEach(() => {
  const printed = consoleSpies.flatMap(s => s.mock.calls)
  consoleSpies.forEach(s => s.mockRestore())
  expect(printed).toEqual([])
})

describe('the block check', () => {
  const problems = change => {
    const b = block()
    change(b, b.places[0], b.places[0].questions[0])
    return checkBlock(text(b), NOW).problems
  }

  test('a good block has no problems', () => expect(checkBlock(text(), NOW).problems).toEqual([]))

  test('text that is not JSON', () => {
    expect(checkBlock('{"version":1', NOW).problems[0]).toMatch(/not JSON/)
    expect(checkBlock('   ', NOW).problems[0]).toMatch(/Paste a block/)
    expect(checkBlock('[]', NOW).problems[0]).toMatch(/JSON object/)
  })

  test.each([
    ['a wrong version', b => { b.version = 2 }, /version must be 1/],
    ['an unknown block key', b => { b.note = 'x' }, /Block: unknown key "note"/],
    ['a missing place key', (_, p) => { delete p.story }, /missing key "story"/],
    ['an unknown question key', (_, __, q) => { q.is_active = true }, /9\.1: unknown key "is_active"/],
    ['a missing question key', (_, __, q) => { delete q.kind }, /9\.1: missing key "kind"/],
    ['a bad kind', (_, __, q) => { q.kind = 'trivia' }, /9\.1: kind/],
    ['a bad right answer', (_, __, q) => { q.correct_index = '0' }, /9\.1: the right answer/],
    ['two options', (_, __, q) => { q.options_i18n.pop() }, /9\.1: there must be exactly three options/],
    ['a missing language', (_, __, q) => { delete q.question_i18n.Greek }, /9\.1: question has no Greek/],
    ['a blank language', (_, p) => { p.story.story_i18n.Persian = ' \n ' }, /9\.S: story in Persian is blank/],
    ['an unknown language', (_, __, q) => { q.question_i18n.tr = 'x' }, /unknown language "tr"/],
    ['a long question', (_, __, q) => { q.question_i18n.Turkish = 'x'.repeat(301) }, /too long \(301 of 300\)/],
    ['a long option', (_, __, q) => { q.options_i18n[1].English = 'x'.repeat(121) }, /option 2 in English is too long/],
    ['a long story', (_, p) => { p.story.story_i18n.English = 'x'.repeat(1201) }, /too long \(1201 of 1200\)/],
    ['a long source note', (_, __, q) => { q.source_note = `9.1 ${'x'.repeat(1000)}` }, /source note is too long/],
    ['a repeated option', (_, __, q) => { q.options_i18n[2].French = `  ${q.options_i18n[0].French.toUpperCase()} ` }, /9\.1: an option is repeated in French/],
    ['a repeated ref', (_, p) => { p.questions[1] = question('9.1') }, /9\.1: this ref is used more than once/],
    ['a note without its ref', (_, __, q) => { q.source_note = '9.10 · other' }, /9\.1: the source note does not start with its ref/],
    ['no checked date', (_, __, q) => { delete q.verified_at }, /9\.1: verified_at is missing/],
    ['a word as date', (_, __, q) => { q.verified_at = 'now' }, /9\.1: verified_at is missing or unreadable/],
    ['a time without an offset', (_, __, q) => { q.verified_at = '2026-06-01T09:00:00' }, /missing or unreadable/],
    ['a future date', (_, __, q) => { q.verified_at = '2027-01-02' }, /9\.1: verified_at is in the future/],
    ['an unusable ref', (_, __, q) => { q.ref = 5 }, /place 1, question 1: the ref must be text/],
    ['a bad place id', (_, p) => { p.place_id = 'nope' }, /place_id is not a place id/],
  ])('%s', (_, change, expected) => expect(problems(change).join('\n')).toMatch(expected))

  test('the same place twice, whatever the case of its id', () => {
    const id = 'abcdefab-1111-4111-8111-abcdefabcdef'
    const one = (place_id, n) => ({ place_id, place_name: 'Invented Tower', story: story(`${n}.S`), questions: [question(`${n}.1`)] })
    expect(checkBlock(text(block([one(id, 8), one(id.toUpperCase(), 9)])), NOW).problems.join()).toMatch(/twice/)
  })

  test('lengths are counted in code points, as Postgres counts them', () => {
    expect(textLength('\u{1F600}')).toBe(1)
    const long = n => question('9.1', { question_i18n: { ...langs('q'), English: '\u{1F600}'.repeat(n) } })
    expect(questionProblems(long(300))).toEqual([])
    expect(questionProblems(long(301))).toHaveLength(1)
  })

  test('the place name must be exactly the live one, and the place must exist', async () => {
    const server = fakeServer({ names: [[PLACE, 'Invented tower']] })
    const res = await prepareImport(server.client, text(), NOW)
    expect(res.ok).toBe(false)
    expect(res.problems.join()).toMatch(/is called "Invented tower", not "Invented Tower"/)
    expect((await prepareImport(fakeServer({ names: [] }).client, text(), NOW)).problems.join()).toMatch(/cannot be found/)
    expect(server.calls).toEqual([])
  })

  test('nothing is previewed when the names or the stored rows cannot be read', async () => {
    const server = fakeServer()
    const noNames = { ...server.client, from: () => ({ select: () => ({ in: async () => offline }) }) }
    expect(await prepareImport(noNames, text(), NOW)).toEqual({ ok: false, unread: true, problems: [expect.stringMatching(/place names could not be read.*No connection/)] })
    server.hook = () => offline
    expect(await prepareImport(server.client, text(), NOW)).toMatchObject({ unread: true, problems: [expect.stringMatching(/stored questions could not be read/)] })
  })
})

describe('refs, dates and matching', () => {
  test('1.1 is never 1.10, and refs sort as numbers', () => {
    expect(refOf('1.10 · x')).toBe('1.10')
    expect(['1.10', '2.1', '1.S', '', '1.2', '1.1'].sort(compareRefs)).toEqual(['1.1', '1.2', '1.10', '1.S', '2.1', ''])
    const rows = { questions: [{ id: 'a', place_id: PLACE, source_note: '1.10 · x' }], stories: [] }
    expect(decide({ type: 'question', placeId: PLACE, ref: '1.1', data: {} }, rows).outcome).toBe('new')
  })

  test('instants', () => {
    expect(parseInstant('2026-06-01')).toBe(Date.parse('2026-06-01T00:00:00Z'))
    expect(parseInstant('2026-06-01T12:00:00+03:00')).toBe(Date.parse('2026-06-01T09:00:00Z'))
    for (const bad of ['now', 'today', '2026-02-30', '2026-06-01T09:00', '01.06.2026', '', null]) expect(parseInstant(bad)).toBeNull()
  })

  test('an unchanged date keeps the stored instant; a new one must be real and past', () => {
    const stored = '2026-06-01T09:15:22.5+00:00'
    expect(editedVerifiedAt(stored, '2026-06-01', NOW)).toEqual({ value: stored, problem: null })
    expect(editedVerifiedAt(stored, '2026-07-02', NOW).value).toBe('2026-07-02T00:00:00Z')
    for (const bad of ['', 'now', '2026-02-30', '2027-02-01']) expect(editedVerifiedAt(stored, bad, NOW).problem).toBeTruthy()
  })

  test('key order and the way an instant is written are not differences', () => {
    const q = question('1.1')
    const row = { ...q, question_i18n: reversed(q.question_i18n), options_i18n: q.options_i18n.map(reversed), verified_at: '2026-06-01T12:00:00+03:00' }
    expect(diffFields('question', row, q)).toEqual([])
    expect(diffFields('question', { ...row, correct_index: 2 }, q)).toEqual(['right answer'])
    expect(diffFields('question', row, { ...q, question_i18n: { ...q.question_i18n, Greek: 'new' } })).toEqual(['question (Greek)'])
  })
})

describe('the opening rule', () => {
  const place = (active, storyOn = true) => ({
    story: storyOn === null ? null : { is_active: storyOn },
    questions: [0, 1, 2].map(i => ({ id: `q${i}`, is_active: i < active })),
  })

  test('an active story and at least two active questions', () => {
    expect(openState(place(1))).toEqual({ open: false, active: 1, toAdd: [], toSwitchOn: ['1 question'] })
    expect(openState(place(2)).open).toBe(true)
    expect(openState(place(3)).open).toBe(true)
    expect(openState(place(0, null))).toMatchObject({ toAdd: ['a story'], toSwitchOn: ['2 questions'] })
    expect(openState(place(3, false))).toMatchObject({ toAdd: [], toSwitchOn: ['the story'] })
  })

  test('what has to be added is named apart from what only has to be switched on', () => {
    const stored = (...on) => ({ story: { is_active: false }, questions: on.map((is_active, i) => ({ id: `q${i}`, is_active })) })
    expect(openState(stored())).toMatchObject({ open: false, toAdd: ['2 questions'], toSwitchOn: ['the story'] })
    expect(openState(stored(false))).toMatchObject({ toAdd: ['1 more question'], toSwitchOn: ['the story', '1 question'] })
    expect(openState(stored(true))).toMatchObject({ toAdd: ['1 more question'], toSwitchOn: ['the story'] })
    expect(openState(stored(false, false))).toMatchObject({ toAdd: [], toSwitchOn: ['the story', '2 questions'] })
    expect(openLines(stored(false), 'off').detail).toBe('Still to add: 1 more question. Still to switch on: the story and 1 question.')
    expect(openLines({ story: null, questions: [] }, 'off').detail).toBe('Still to add: a story and 2 questions.')
  })

  test('what closes an open place', () => {
    expect(closesPlace(place(2), 'question', 'q0')).toBe(true)
    expect(closesPlace(place(3), 'question', 'q0')).toBe(false)
    expect(closesPlace(place(2), 'question', 'q2')).toBe(false)
    expect(closesPlace(place(3), 'story')).toBe(true)
    expect(closesPlace(place(1), 'question', 'q0')).toBe(false)
  })

  test('would open never claims anybody sees it while the switch is off', () => {
    expect(openLines(place(2), 'off').detail).toMatch(/switch is off, so nobody sees it/)
    expect(openLines(place(2), 'testers').detail).toMatch(/testers only/)
    expect(openLines(place(2), 'on').detail).toMatch(/on for everyone/)
    expect(openLines(place(2), null).detail).toMatch(/could not be read/)
    expect(openLines(place(1), 'on').title).toBe('Would not open')
  })

  test('what opens a place', () => {
    expect(opensPlace(place(1), 'question', 'q1')).toBe(true)
    expect(opensPlace(place(0), 'question', 'q0')).toBe(false)
    expect(opensPlace(place(2, false), 'story')).toBe(true)
    expect(opensPlace(place(2), 'question', 'q2')).toBe(false)
    expect(opensPlace(undefined, 'story')).toBe(false)
  })

  test.each([['on', 'Open to everyone'], ['testers', 'Open to testers'], ['off', 'Ready, but the questions switch is off'], [null, 'Ready']])(
    'with the switch %s a place that meets the rule is titled "%s"', (mode, title) => {
      expect(openLines(place(2), mode)).toMatchObject({ open: true, title })
      expect(openLines(place(1), mode)).toMatchObject({ open: false, title: 'Would not open' })
    })

  test('places and questions keep a steady order', () => {
    const q = (id, ref) => ({ id, place_id: PLACE, place_name: 'Invented Tower', source_note: `${ref} x` })
    expect(groupPlaces([q('a', '1.10'), q('b', '1.2')], [])[0].questions.map(x => x.id)).toEqual(['b', 'a'])
  })
})

describe('calls', () => {
  test('refusals, a missing function, no connection and an unreadable answer', async () => {
    const rpc = answer => ({ rpc: async () => answer })
    for (const code of ['STILL_ACTIVE', 'HAS_ATTEMPTS', 'NOT_FOUND', 'ADMIN_ONLY']) {
      expect((await deleteQuestion(rpc(refusal(code)), 'q')).code).toBe(code)
    }
    for (const code of ['NOT_VERIFIED', 'MISSING_LANGUAGE', 'BAD_SHAPE']) expect((await setQuestionActive(rpc(refusal(code)), 'q', true)).code).toBe(code)
    expect((await loadQuestions(rpc({ data: null, error: { code: 'PGRST202', message: 'x' }, status: 404 }))).code).toBe('MISSING')
    expect((await loadQuestions(rpc(offline))).code).toBe('NETWORK')
    expect((await loadQuestions(rpc(ok({})))).code).toBe('UNREADABLE')
    expect((await loadQuestions({ rpc: async () => { throw new Error('x') } })).code).toBe('UNKNOWN')
    expect(await loadQuestionMode(rpc(ok({ parts: [{ part: 'draw', mode: 'on' }, { part: 'questions', mode: 'testers' }] })))).toEqual({ ok: true, code: null, mode: 'testers' })
    expect(refusalText('HAS_ATTEMPTS')).toMatch(/can only stay off/)
    expect(refusalText('whatever')).toBe(refusalText('UNKNOWN'))
    expect(writeErrorText('NETWORK')).toMatch(/not known whether the change was saved/)
  })
})

describe('import', () => {
  test('new items are saved, off, and read back; nothing is switched on', async () => {
    const server = fakeServer()
    const out = await importAll(server)
    expect(results(out)).toEqual([['9.S', 'saved'], ['9.1', 'saved'], ['9.2', 'saved'], ['9.10', 'saved']])
    expect(out).toMatchObject({ confirmed: true, stopped: null, stories: { expected: 1, found: 1 }, questions: { expected: 3, found: 3 } })
    expect(server.calls.filter(c => /active/.test(c[0]))).toEqual([])
    expect(server.stories[0].verified_at).toBe('2026-06-01T00:00:00+00:00')
    expect(server.questions.every(q => !q.is_active && q.verified_at === '2026-06-01T09:00:00+00:00')).toBe(true)
  })

  test('the same paste again writes nothing', async () => {
    const server = fakeServer()
    await importAll(server)
    server.calls = []
    const items = await preview(server)
    expect(items.map(i => i.outcome)).toEqual(['same', 'same', 'same', 'same'])
    const out = await runImport(server.client, items)
    expect(server.writes()).toEqual([])
    expect(out.questions).toEqual({ expected: 3, found: 3 })
  })

  test('different and off changes the same row', async () => {
    const server = fakeServer()
    await importAll(server)
    const b = block()
    b.places[0].questions[0].correct_index = 1
    server.calls = []
    const items = await preview(server, b)
    const changed = items.find(i => i.ref === '9.1')
    expect(previewLine(changed)).toBe('Will change, stays off: right answer')
    await runImport(server.client, items)
    expect(server.writes()).toHaveLength(1)
    expect(server.writes()[0][1].p_question.id).toBe(changed.row.id)
    expect(server.questions).toHaveLength(3)
  })

  test('a switched-on row is left alone, also when it went live after the preview', async () => {
    const server = fakeServer()
    await importAll(server)
    const b = block()
    b.places[0].questions[0].correct_index = 1
    b.places[0].questions[1].correct_index = 1
    server.questions.find(q => refOf(q.source_note) === '9.1').is_active = true
    const items = await preview(server, b)
    expect(items.find(i => i.ref === '9.1').outcome).toBe('live')
    server.questions.find(q => refOf(q.source_note) === '9.2').is_active = true
    server.calls = []
    const out = await runImport(server.client, items)
    expect(server.writes()).toEqual([])
    expect(results(out)).toEqual([['9.S', 'same'], ['9.1', 'live'], ['9.2', 'live'], ['9.10', 'same']])
  })

  test('a row that appeared or changed after the preview is not written over', async () => {
    const server = fakeServer()
    const items = await preview(server)
    server.apply('admin_save_question', { p_question: { ...items[1].data, correct_index: 2 } })
    const out = await runImport(server.client, items)
    expect(results(out)[1]).toEqual(['9.1', 'changed'])
    expect(server.questions.filter(q => refOf(q.source_note) === '9.1')).toHaveLength(1)
  })

  test('two stored rows with one ref: that item is refused, the others go on', async () => {
    const server = fakeServer()
    const items = await preview(server)
    server.apply('admin_save_question', { p_question: items[1].data })
    server.apply('admin_save_question', { p_question: items[1].data })
    const again = await preview(server)
    expect(again.map(i => i.outcome)).toEqual(['new', 'twice', 'new', 'new'])
    expect(results(await runImport(server.client, again))).toEqual([['9.S', 'saved'], ['9.1', 'twice'], ['9.2', 'saved'], ['9.10', 'saved']])
  })

  test('a refusal about one item does not stop the run', async () => {
    const server = fakeServer()
    server.hook = (fn, args) => (fn === 'admin_save_question' && refOf(args.p_question.source_note) === '9.2' ? refusal('BAD_SHAPE') : null)
    const out = await importAll(server)
    expect(results(out)).toEqual([['9.S', 'saved'], ['9.1', 'saved'], ['9.2', 'refused'], ['9.10', 'saved']])
    expect(out.stopped).toBeNull()
    expect(resultLine(out.results[2], true)).toMatch(/^Refused: The server refused the text/)
    expect(out.questions).toEqual({ expected: 3, found: 2 })
  })

  test.each(['ADMIN_ONLY', 'MISSING'])('%s stops the run', async code => {
    const server = fakeServer()
    const answer = code === 'MISSING' ? { data: null, error: { code: 'PGRST202', message: 'x' }, status: 404 } : refusal(code)
    server.hook = fn => (fn === 'admin_save_question' ? answer : null)
    const out = await importAll(server)
    expect(results(out)).toEqual([['9.S', 'saved'], ['9.1', 'refused'], ['9.2', 'notTried'], ['9.10', 'notTried']])
    expect(out.stopped).toBe(code)
  })

  test('lost signal in the middle, then the same paste finishes without doubles', async () => {
    const server = fakeServer()
    const items = await preview(server)
    let down = false
    server.hook = (fn, args) => {
      if (fn === 'admin_save_question' && refOf(args.p_question.source_note) === '9.2') down = true
      return down ? offline : null
    }
    const out = await runImport(server.client, items)
    expect(results(out)).toEqual([['9.S', 'saved'], ['9.1', 'saved'], ['9.2', 'unknown'], ['9.10', 'notTried']])
    expect(out).toMatchObject({ confirmed: false, stopped: 'NETWORK', questions: { expected: 3, found: null } })
    expect(resultLine(out.results[2], false)).toMatch(/^Not known/)
    server.hook = null
    await importAll(server)
    expect(server.questions.map(q => refOf(q.source_note)).sort()).toEqual(['9.1', '9.10', '9.2'])
  })

  test('a lost answer on a write that landed is settled by the read-back', async () => {
    const server = fakeServer()
    server.hook = (fn, args) => {
      if (fn !== 'admin_save_question' || refOf(args.p_question.source_note) !== '9.2') return null
      server.apply(fn, args)
      return offline
    }
    const out = await importAll(server)
    expect(out.results[2]).toMatchObject({ result: 'unknown', found: true })
    expect(resultLine(out.results[2], true)).toMatch(/^Saved: the answer was lost/)
    expect(out.results[3].result).toBe('notTried')
  })

  test('a failed read-back is unconfirmed', async () => {
    const server = fakeServer()
    const items = await preview(server)
    server.hook = (fn, args) => (fn === 'admin_list_checkin_questions' && !args.p_place_id ? offline : null)
    const out = await runImport(server.client, items)
    expect(out).toMatchObject({ confirmed: false, stopped: null, stories: { expected: 1, found: null } })
    expect(resultLine(out.results[0], false)).toMatch(/not read back/)
  })
})

describe('places that cannot open yet', () => {
  const onePlace = questions => text(block([{ place_id: PLACE, place_name: 'Invented Tower', story: story('9.S'), questions }]))
  const row = (ref, is_active) => ({ id: `id-${ref}`, place_id: PLACE, source_note: `${ref} · invented source`, is_active })
  const line = async (server, pasted) => (await prepareImport(server.client, pasted, NOW)).places.map(p => p.line)

  test.each([
    ['a story and no question', [], '0 questions stored after this import. Will not open yet. Missing: 2 questions.', '0 questions stored. Will not open yet. Missing: 2 questions.'],
    ['a single question', [question('9.1')], '1 question stored after this import. Will not open yet. Missing: 1 more question.', '1 question stored. Will not open yet. Missing: 1 more question.'],
  ])('%s is accepted, previewed and saved', async (_, questions, before, after) => {
    const server = fakeServer()
    const pasted = onePlace(questions)
    expect(checkBlock(pasted, NOW).problems).toEqual([])
    const preview = await prepareImport(server.client, pasted, NOW)
    expect(preview.places).toEqual([{ placeId: PLACE, name: 'Invented Tower', line: before }])
    const out = await runImport(server.client, preview.items)
    expect(server.writes()).toHaveLength(1 + questions.length)
    expect(out.places.map(p => p.line)).toEqual([after])
    expect(importFinished(out)).toBe(true)
  })

  test('a stored question counts once, with the new one beside it', async () => {
    const server = fakeServer()
    await runImport(server.client, (await prepareImport(server.client, onePlace([question('9.1')]), NOW)).items)
    expect(await line(server, onePlace([question('9.1'), question('9.2')])))
      .toEqual(['2 questions stored after this import. It can open once its story and at least 2 questions are switched on.'])
    expect(await line(server, onePlace([question('9.2')])))
      .toEqual(['2 questions stored after this import. It can open once its story and at least 2 questions are switched on.'])
  })

  test('would already open only when the stored switched-on rows meet the rule', () => {
    const items = [{ placeId: PLACE, placeName: 'Invented Tower', type: 'story', outcome: 'same' }]
    const stories = [{ place_id: PLACE, is_active: true }]
    const [open] = placeLines(items, { stories, questions: [row('9.1', true), row('9.2', true)] }, true)
    expect(open.line).toBe('2 questions stored after this import. It would already open with what is switched on.')
    const [off] = placeLines(items, { stories, questions: [row('9.1', true), row('9.2', false)] })
    expect(off.line).toBe('2 questions stored. It can open once its story and at least 2 questions are switched on.')
    const [twice] = placeLines(items, { stories, questions: [row('9.1', false), { ...row('9.1', false), id: 'copy' }] })
    expect(twice.line).toBe('1 question stored. Will not open yet. Missing: 1 more question.')
    const [bare] = placeLines(items, { stories: [], questions: [] })
    expect(bare.line).toBe('0 questions stored. Will not open yet. Missing: a story and 2 questions.')
  })

  test('no place line without a read-back', async () => {
    const server = fakeServer()
    const { items } = await prepareImport(server.client, onePlace([]), NOW)
    server.hook = (fn, args) => (fn === 'admin_list_checkin_questions' && !args.p_place_id ? offline : null)
    expect((await runImport(server.client, items)).places).toBeNull()
  })
})

test('only switched-on and twice-stored leftovers count as finished', () => {
  const done = (...results) => importFinished({ confirmed: true, results: results.map(r => ({ result: r, found: r === 'saved' || r === 'same' })) })
  expect(done('saved', 'same', 'live', 'twice')).toBe(true)
  for (const left of ['unknown', 'refused', 'changed', 'notTried']) expect(done('saved', left)).toBe(false)
  expect(importFinished({ confirmed: true, results: [{ result: 'saved', found: false }] })).toBe(false)
  expect(importFinished({ confirmed: false, results: [{ result: 'live' }] })).toBe(false)
})

test('the right answer first on every question is accepted, with nothing said about it', async () => {
  const places = [{ place_id: PLACE, place_name: 'Invented Tower', story: story('9.S'), questions: ['9.1', '9.2', '9.3'].map(ref => question(ref)) }]
  expect(places[0].questions.every(q => q.correct_index === 0)).toBe(true)
  const server = fakeServer()
  const preview = await prepareImport(server.client, text(block(places)), NOW)
  expect(preview.ok).toBe(true)
  const out = await runImport(server.client, preview.items)
  expect(out.questions).toEqual({ expected: 3, found: 3 })
  const said = [...preview.items.map(previewLine), ...preview.places.map(p => p.line), ...out.results.map(r => resultLine(r, true))]
  expect(said.join(' ')).not.toMatch(/right answer/i)
})

// The size of the real block (10 places, 10 stories, 17 questions in nine languages), filled with invented text.
describe('a large block', () => {
  const LETTERS = { Arabic: 'ا', Persian: 'پ', Russian: 'ж', Greek: 'λ' }
  const filled = (tag, length) => Object.fromEntries(LANGS.map(l => [l, `${tag} ${l} `.padEnd(length, `${LETTERS[l] ?? 'x'}${LETTERS[l] ?? 'x'}${LETTERS[l] ?? 'x'} `)]))
  const note = ref => `${ref} · invented source `.padEnd(300, 'x')
  const many = [0, 1, 1, 1, 2, 2, 2, 2, 3, 3]
  const id = i => `${String(i + 1).padStart(8, '0')}-1111-4111-8111-111111111111`
  const places = many.map((n, i) => ({
    place_id: id(i), place_name: `Invented Place ${i + 1}`,
    story: story(`${i + 1}.S`, { story_i18n: filled('invented story', 1000), source_note: note(`${i + 1}.S`) }),
    questions: Array.from({ length: n }, (_, q) => question(`${i + 1}.${q + 1}`, {
      question_i18n: filled('invented question', 180), options_i18n: ['a', 'b', 'c'].map(o => filled(o, 50)), source_note: note(`${i + 1}.${q + 1}`),
    })),
  }))

  test('it is checked, saved in 27 writes, and a second paste writes nothing', async () => {
    const server = fakeServer({ names: places.map(p => [p.place_id, p.place_name]) })
    const pasted = JSON.stringify(block(places), null, 2)
    expect(pasted.length).toBeGreaterThan(150000)
    expect(checkBlock(pasted, NOW).problems).toEqual([])
    const first = await prepareImport(server.client, pasted, NOW)
    expect(first.places).toHaveLength(10)
    expect(first.places.filter(p => /Will not open yet/.test(p.line))).toHaveLength(4)
    const out = await runImport(server.client, first.items)
    expect(server.writes()).toHaveLength(27)
    expect(out).toMatchObject({ confirmed: true, stopped: null, stories: { expected: 10, found: 10 }, questions: { expected: 17, found: 17 } })

    server.calls = []
    const second = await prepareImport(server.client, pasted, NOW)
    expect(second.items.every(i => i.outcome === 'same')).toBe(true)
    await runImport(server.client, second.items)
    expect(server.writes()).toEqual([])
  })
})

describe('one import at a time', () => {
  // Holds the first save of `ref`; land() stores it and answers, as a slow network would.
  const holdSave = (server, ref) => {
    const held = {}
    server.hook = (fn, args) => {
      if (held.land || fn !== 'admin_save_question' || refOf(args.p_question.source_note) !== ref) return null
      return new Promise(resolve => { held.land = () => resolve(server.apply(fn, args)) })
    }
    return held
  }
  const tick = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }
  const refsStored = server => server.questions.map(q => refOf(q.source_note)).sort()

  test('a second run beside the first is refused before it reads or writes, and nothing is stored twice', async () => {
    const server = fakeServer()
    const items = await preview(server)
    const held = holdSave(server, '9.1')
    const first = runImport(server.client, items)
    await tick()
    const before = server.calls.length
    expect(await runImport(server.client, items)).toEqual({ busy: true })
    expect(server.calls).toHaveLength(before)
    held.land()
    await first
    expect(refsStored(server)).toEqual(['9.1', '9.10', '9.2'])
    server.calls = []
    await runImport(server.client, items)
    expect(server.writes()).toEqual([])
  })

  test('a run whose page has gone stops before its next write', async () => {
    const server = fakeServer()
    const items = await preview(server)
    const held = holdSave(server, '9.1')
    let gone = false
    const first = runImport(server.client, items, undefined, () => gone)
    await tick()
    gone = true
    held.land()
    expect(results(await first)).toEqual([['9.S', 'saved'], ['9.1', 'saved'], ['9.2', 'notTried'], ['9.10', 'notTried']])
    expect(refsStored(server)).toEqual(['9.1'])
    await importAll(server)
    expect(refsStored(server)).toEqual(['9.1', '9.10', '9.2'])
    expect(server.stories).toHaveLength(1)
  })

  test('a page that goes during the fresh read writes nothing', async () => {
    const server = fakeServer()
    const items = await preview(server)
    let gone = false
    server.hook = (fn, args) => { if (args.p_place_id) gone = true; return null }
    await runImport(server.client, items, undefined, () => gone)
    expect(server.writes()).toEqual([])
  })

  test('a write that never answers is "not known", and the hold stays until it settles', async () => {
    const server = fakeServer()
    const items = await preview(server)
    const held = holdSave(server, '9.1')
    jest.useFakeTimers()
    try {
      const first = runImport(server.client, items)
      await jest.advanceTimersByTimeAsync(CALL_TIMEOUT_MS)
      const out = await first
      expect(results(out)).toEqual([['9.S', 'saved'], ['9.1', 'unknown'], ['9.2', 'notTried'], ['9.10', 'notTried']])
      expect(out.stopped).toBe('NETWORK')
      expect(await runImport(server.client, items)).toEqual({ busy: true })
      held.land()
      await jest.advanceTimersByTimeAsync(0)
    } finally {
      jest.useRealTimers()
    }
    await importAll(server)
    expect(refsStored(server)).toEqual(['9.1', '9.10', '9.2'])
  })

  test('a read that never answers is no connection', async () => {
    const never = () => new Promise(() => {})
    const server = fakeServer()
    const noNames = { ...server.client, from: () => ({ select: () => ({ in: never }) }) }
    jest.useFakeTimers()
    try {
      const list = loadQuestions({ rpc: never })
      const check = prepareImport(noNames, text(), NOW)
      await jest.advanceTimersByTimeAsync(CALL_TIMEOUT_MS)
      expect(await list).toEqual({ ok: false, code: 'NETWORK' })
      expect(await check).toMatchObject({ ok: false, unread: true, problems: [expect.stringMatching(/No connection/)] })
    } finally {
      jest.useRealTimers()
    }
    expect(IMPORT_BUSY).toMatch(/still finishing/)
  })
})

test('a new question whose ref is stored under another place carries a note, and is still saved', async () => {
  const other = { id: 'x', place_id: PLACE_2, place_name: 'Invented Gate', source_note: '9.1 · invented source', is_active: false }
  const { places } = checkBlock(text(), NOW)
  const items = planImport(places, { questions: [other], stories: [] })
  expect(items.map(i => [i.ref, i.outcome, i.note])).toEqual([
    ['9.S', 'new', undefined], ['9.1', 'new', 'This ref is already stored under Invented Gate'], ['9.2', 'new', undefined], ['9.10', 'new', undefined],
  ])
})

test('in a result, the items that are not stored come first', () => {
  const r = (ref, result, found) => ({ item: { ref }, result, found })
  const order = report => storedLast(report).map(x => x.item.ref)
  expect(order({ confirmed: true, results: [r('a', 'saved', true), r('b', 'refused', false), r('c', 'unknown', true), r('d', 'notTried', false)] })).toEqual(['b', 'd', 'a', 'c'])
  expect(order({ confirmed: false, results: [r('a', 'saved'), r('b', 'unknown'), r('c', 'same')] })).toEqual(['b', 'a', 'c'])
})
