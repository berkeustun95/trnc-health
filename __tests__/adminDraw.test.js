// utils/adminDraw.js: the exact rpc name and arguments of every admin_* function of 20261341/20261342, every refusal
// kept apart, missing functions, network errors, and nothing secret on the console.
import {
  PRIZE_LANGUAGES, REQUIRED_LANGUAGES, TEST_DRAW_OUTCOMES, ADMIN_DRAW_REFUSALS,
  loadDrawSwitch, setDrawMode, addTester, removeTester, savePrizeWeek, publishPrizeWeek, cancelPrizeWeek, loadPrizeWeeks,
  markPrizeUsed, cancelPrizeCode, runTestDraw, loadDrawFlags, clearDrawFlag, loadDrawMisses,
  cyprusToday, weekChoices, weekLabel, dayLabel, instantLabel, isDate, addDays,
} from '../utils/adminDraw'
import { LANGUAGES } from '../constants/i18n'

const client = answer => ({ rpc: jest.fn(async () => answer) })
const ok = data => client({ data, error: null, status: 200 })
const refuses = message => client({ data: null, error: { code: 'P0001', message }, status: 400 })

// [name, call, rpc, args, refusal set, a good answer]
const PRIZE = { Turkish: ' Ornek ', English: 'Example prize', German: '  ', Klingon: 'x' }
const CALLS = [
  ['loadDrawSwitch', c => loadDrawSwitch(c), 'admin_get_checkin_parts', undefined, 'read', { parts: [{ part: 'draw', mode: 'off' }], testers: [] }],
  ['setDrawMode', c => setDrawMode(c, 'testers'), 'admin_set_checkin_part', { p_part: 'draw', p_mode: 'testers' }, 'setPart', null],
  ['addTester', c => addTester(c, ' someone@example.test '), 'admin_add_checkin_tester', { p_email: 'someone@example.test' }, 'tester', null],
  ['removeTester', c => removeTester(c, 'someone@example.test'), 'admin_remove_checkin_tester', { p_email: 'someone@example.test' }, 'tester', null],
  ['savePrizeWeek', c => savePrizeWeek(c, { week: '2031-01-06', isTest: true, prize: PRIZE, partner: '  ', awardOn: '2031-01-13' }), 'admin_save_prize_week',
    { p_week: '2031-01-06', p_is_test: true, p_prize: { Turkish: 'Ornek', English: 'Example prize' }, p_partner: null, p_award_on: '2031-01-13' }, 'save', 'uuid'],
  ['publishPrizeWeek', c => publishPrizeWeek(c, '2031-01-06', false), 'admin_publish_prize_week', { p_week: '2031-01-06', p_is_test: false }, 'publish', null],
  ['cancelPrizeWeek', c => cancelPrizeWeek(c, '2031-01-06', true, ' why '), 'admin_cancel_prize_week', { p_week: '2031-01-06', p_is_test: true, p_reason: 'why' }, 'cancelWeek', null],
  ['loadPrizeWeeks', c => loadPrizeWeeks(c), 'admin_list_prize_weeks', undefined, 'read', []],
  ['markPrizeUsed', c => markPrizeUsed(c, 'abcd-ef 23'), 'admin_mark_prize_used', { p_code: 'ABCDEF23' }, 'markUsed', null],
  ['cancelPrizeCode', c => cancelPrizeCode(c, '2031-01-06', true), 'admin_cancel_prize_code', { p_week: '2031-01-06', p_is_test: true }, 'cancelCode', null],
  ['runTestDraw', c => runTestDraw(c, '2031-01-06'), 'admin_run_test_draw', { p_week: '2031-01-06' }, 'testDraw', 'drawn'],
  ['loadDrawFlags', c => loadDrawFlags(c), 'admin_list_draw_flags', undefined, 'read', []],
  ['clearDrawFlag', c => clearDrawFlag(c, 'u-1'), 'admin_clear_draw_flag', { p_user_id: 'u-1' }, 'clearFlag', null],
  ['loadDrawMisses', c => loadDrawMisses(c), 'admin_list_draw_misses', undefined, 'read', []],
]

let spies
beforeEach(() => { spies = ['log', 'info', 'warn', 'error', 'debug'].map(k => jest.spyOn(console, k)) })
afterEach(() => { spies.forEach(s => { expect(s).not.toHaveBeenCalled(); s.mockRestore() }) })

describe.each(CALLS)('%s', (_, run, rpc, args, set, data) => {
  test('calls its function with exactly these arguments and succeeds', async () => {
    const c = ok(data)
    expect(await run(c)).toMatchObject({ ok: true, code: null })
    expect(c.rpc).toHaveBeenCalledTimes(1)
    expect(c.rpc).toHaveBeenCalledWith(rpc, args)
  })
  test('keeps every refusal apart', async () => {
    expect(ADMIN_DRAW_REFUSALS[set]).toContain('ADMIN_ONLY')
    for (const code of ADMIN_DRAW_REFUSALS[set]) expect(await run(refuses(code))).toMatchObject({ ok: false, code })
  })
  test('missing function, network, unknown and a throw', async () => {
    expect(await run(client({ data: null, error: { code: 'PGRST202', message: 'x' }, status: 404 }))).toMatchObject({ ok: false, code: 'MISSING' })
    expect(await run(client({ data: null, error: { message: 'TypeError: Network request failed' }, status: 0 }))).toMatchObject({ ok: false, code: 'NETWORK' })
    expect(await run(refuses('something else'))).toMatchObject({ ok: false, code: 'UNKNOWN' })
    expect(await run({ rpc: jest.fn(async () => { throw new Error('boom') }) })).toMatchObject({ ok: false, code: 'UNKNOWN' })
  })
})

test('the refusal lists are the ones in the SQL', () => {
  expect(ADMIN_DRAW_REFUSALS).toEqual({
    read: ['ADMIN_ONLY'],
    setPart: ['ADMIN_ONLY', 'BAD_PART', 'NEEDS_MIGRATION', 'BAD_MODE'],
    tester: ['ADMIN_ONLY', 'NOT_FOUND'],
    save: ['ADMIN_ONLY', 'BAD_WEEK', 'BAD_DATE', 'WEEK_STARTED', 'LOCKED', 'BAD_PRIZE'],
    publish: ['ADMIN_ONLY', 'NOT_FOUND', 'LOCKED', 'WEEK_STARTED'],
    cancelWeek: ['ADMIN_ONLY', 'REASON_NEEDED', 'NOT_FOUND', 'LOCKED'],
    markUsed: ['ADMIN_ONLY', 'NOT_FOUND', 'ALREADY_USED', 'EXPIRED'],
    cancelCode: ['ADMIN_ONLY', 'NOT_FOUND', 'ALREADY_USED', 'NOT_BANNED'],
    testDraw: ['ADMIN_ONLY', 'NOT_TESTING'],
    clearFlag: ['ADMIN_ONLY', 'NOT_FOUND'],
  })
})

test('a partial or ambiguous code is never sent', async () => {
  for (const bad of ['', 'ABCD', 'ABCD-EF2O', 'ABCD-EF234']) {
    const c = ok(null)
    expect(await markPrizeUsed(c, bad)).toEqual({ ok: false, code: 'BAD_INPUT' })
    expect(c.rpc).not.toHaveBeenCalled()
  }
})

test('every test draw outcome comes through; anything else is unreadable', async () => {
  for (const outcome of TEST_DRAW_OUTCOMES) expect(await runTestDraw(ok(outcome), '2031-01-06')).toEqual({ ok: true, code: null, outcome })
  expect(await runTestDraw(ok('other'), '2031-01-06')).toEqual({ ok: false, code: 'UNREADABLE', outcome: null })
})

test('reads map the SQL shapes, and a wrong shape is not an empty list', async () => {
  const sw = await loadDrawSwitch(ok({ parts: [{ part: 'streak', mode: 'testers' }, { part: 'draw', mode: 'off', live_from: null }], testers: [{ user_id: 'u', name: 'Invented Person', added_at: 'x' }] }))
  expect(sw.draw).toEqual({ mode: 'off', liveFrom: null, testers: [{ userId: 'u', name: 'Invented Person', addedAt: 'x' }] })
  const list = await loadPrizeWeeks(ok([{ week_start: '2031-01-06', is_test: true, prize: { English: 'P' }, partner_name: null, tickets: 3, tickets_in_draw: null, winner: { name: 'N', needs_guardian: true, has_guardian: false, code_state: 'active' } }]))
  expect(list.weeks[0]).toMatchObject({ week: '2031-01-06', isTest: true, tickets: 3, ticketsInDraw: null, winner: { name: 'N', needsGuardian: true, hasGuardian: false, codeState: 'active' } })
  expect(list.weeks[0].winner.guardianMissing).toBe(false)
  const missing = await loadPrizeWeeks(ok([{ week_start: '2031-01-06', is_test: true, winner: { guardian_missing: true } }]))
  expect(missing.weeks[0].winner.guardianMissing).toBe(true)
  for (const read of [loadPrizeWeeks, loadDrawFlags, loadDrawMisses]) expect(await read(ok({}))).toMatchObject({ ok: false, code: 'UNREADABLE' })
  expect(await loadDrawSwitch(ok(null))).toEqual({ ok: false, code: 'UNREADABLE', draw: null })
  for (const parts of [[], [{ part: 'streak', mode: 'off' }], [{ part: 'draw' }], [{ part: 'draw', mode: '' }]]) {
    expect(await loadDrawSwitch(ok({ parts, testers: [] }))).toEqual({ ok: false, code: 'UNREADABLE', draw: null })
  }
})

test('the prize languages are exactly the app languages', () => {
  expect([...PRIZE_LANGUAGES].sort()).toEqual(LANGUAGES.map(l => (typeof l === 'string' ? l : l.key)).sort())
  expect(REQUIRED_LANGUAGES).toEqual(['Turkish', 'English'])
})

test('weeks are Cyprus Mondays: a test week starts now, a real week next Monday', () => {
  // Sunday 21:30 UTC in summer is already Monday in Cyprus.
  const summer = Date.parse('2031-07-06T21:30:00Z')
  expect(cyprusToday(summer)).toBe('2031-07-07')
  expect(weekChoices(true, summer).slice(0, 2)).toEqual(['2031-07-07', '2031-07-14'])
  expect(weekChoices(false, summer)[0]).toBe('2031-07-14')
  const winterSunday = Date.parse('2031-01-05T12:00:00Z')
  expect(weekChoices(true, winterSunday)[0]).toBe('2030-12-30')
  expect(weekChoices(false, winterSunday)[0]).toBe('2031-01-06')
  for (const w of weekChoices(false, summer)) expect(new Date(`${w}T00:00:00Z`).getUTCDay()).toBe(1)
})

test('date labels', () => {
  expect(dayLabel('2031-01-06')).toBe('Mon 6 Jan 2031')
  expect(weekLabel('2031-01-06')).toBe('6 – 12 Jan 2031')
  expect(weekLabel('2030-12-30')).toBe('30 Dec – 5 Jan 2031')
  expect(instantLabel('2031-01-13T08:00:00Z')).toBe('Mon 13 Jan 2031, 10:00')
  expect(instantLabel(null)).toBe('unknown time')
  expect(instantLabel('2031-01-27T21:59:59Z')).toBe('Mon 27 Jan 2031, 23:59')
  expect(instantLabel('2031-03-30T20:59:59Z')).toBe('Sun 30 Mar 2031, 23:59')
  expect(instantLabel('2031-07-28T20:59:59Z')).toBe('Mon 28 Jul 2031, 23:59')
  expect(instantLabel('2031-10-26T21:59:59Z')).toBe('Sun 26 Oct 2031, 23:59')
  expect(isDate('2031-02-30')).toBe(false)
  expect(addDays('2030-12-30', 7)).toBe('2031-01-06')
})
