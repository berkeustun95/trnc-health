import * as D from '../utils/checkinDraw'

const client = (answer, calls = []) => ({
  rpc: jest.fn(async (fn, args) => { calls.push([fn, args]); return typeof answer === 'function' ? answer(fn, args) : answer }),
})
const ok = data => client({ data, error: null, status: 200 })
const refuse = (message, status = 400, code = 'P0001') => client({ data: null, error: { message, code }, status })

const EVERY = {
  loadCheckinParts: [], loadDrawStatus: ['English'], loadDrawRules: [], joinDraw: [], loadMyPrizes: ['English'], markPrizeSeen: ['w'],
  createGuardianCode: [], claimGuardianCode: ['482913'], confirmGuardian: [true], endGuardianLink: [], loadGuardianLinks: [],
}

describe.each(Object.entries(EVERY))('%s failures', (name, args) => {
  const run = c => D[name](c, ...args)
  test('missing function, network, unknown and a throwing client stay apart', async () => {
    expect(await run(refuse('Could not find the function', 404, 'PGRST202'))).toMatchObject({ ok: false, code: 'MISSING' })
    expect(await run(refuse('function does not exist', 404, '42883'))).toMatchObject({ ok: false, code: 'MISSING' })
    expect(await run(refuse('TypeError: Network request failed', 0, ''))).toMatchObject({ ok: false, code: 'NETWORK' })
    expect(await run(refuse('boom', 500, 'XX000'))).toMatchObject({ ok: false, code: 'UNKNOWN' })
    expect(await run({ rpc: () => { throw new Error('x') } })).toMatchObject({ ok: false, code: 'UNKNOWN' })
    expect(await run(null)).toMatchObject({ ok: false, code: 'UNKNOWN' })
  })
})

test.each([
  ['joinDraw', 'join', []], ['markPrizeSeen', 'seen', ['w']], ['createGuardianCode', 'createCode', []],
  ['claimGuardianCode', 'claim', ['482913']], ['confirmGuardian', 'confirm', [true]], ['endGuardianLink', 'end', []],
])('%s returns each of its refusal codes exactly', async (name, set, args) => {
  for (const code of D.DRAW_REFUSALS[set]) expect(await D[name](refuse(code), ...args)).toMatchObject({ ok: false, code })
  // A longer message that merely contains a code is not that code.
  expect(await D[name](refuse(`X ${D.DRAW_REFUSALS[set][0]} Y`), ...args)).toMatchObject({ code: 'UNKNOWN' })
})

test('codes that look alike never pass for one another', () => {
  expect(D.drawErrorCode({ message: 'NOT_NEEDED' }, 400, ['NOT_OPEN'])).toBe('UNKNOWN')
  expect(D.drawErrorCode({ message: 'NOT_OPENED' }, 400, ['NOT_OPEN'])).toBe('UNKNOWN')
})

describe('reads', () => {
  const row = { week_start: '2026-12-28', prize: 'Dinner', partner_name: null, award_on: '2027-01-05', tickets: 0, eligibility: 'ok_self', paused_until: null }

  test('parts', async () => {
    expect((await D.loadCheckinParts(ok([{ draw: true, questions: false, photos: false, hidden: false }]))).parts.draw).toBe(true)
    for (const bad of [[], null, [{}], [{ draw: 'true' }]]) expect(await D.loadCheckinParts(ok(bad))).toMatchObject({ ok: false, parts: null, code: 'UNREADABLE' })
  })

  test('status: no row, a real zero, and unreadable counts', async () => {
    expect(await D.loadDrawStatus(ok([]))).toEqual({ ok: true, code: null, status: null })
    expect((await D.loadDrawStatus(ok([row]))).status.tickets).toBe(0)
    for (const tickets of [null, undefined, -1, 1.5, '3', NaN]) {
      expect((await D.loadDrawStatus(ok([{ ...row, tickets }]))).status.tickets).toBeNull()
    }
    expect((await D.loadDrawStatus(ok([{ ...row, eligibility: 7 }]))).status.eligibility).toBe('unknown')
    for (const bad of [null, {}, [null], [{ ...row, prize: '' }], [{ ...row, week_start: 'soon' }]]) {
      expect(await D.loadDrawStatus(ok(bad))).toMatchObject({ ok: false, code: 'UNREADABLE' })
    }
  })

  test('rules: null is off', async () => {
    expect(await D.loadDrawRules(ok(null))).toEqual({ ok: true, code: null, rules: null })
    expect((await D.loadDrawRules(ok({ rules_version: 'a', consent_version: 'b' }))).ok).toBe(true)
    expect(await D.loadDrawRules(ok([]))).toMatchObject({ ok: false, code: 'UNREADABLE' })
  })

  test('prizes: a child never carries a code, a winner without one is unreadable', async () => {
    const p = { week_id: 'w', role: 'winner', prize: 'Dinner', state: 'active', code: 'K7M42QXD', seen: false }
    expect((await D.loadMyPrizes(ok([p]))).prizes[0].code).toBe('K7M42QXD')
    expect((await D.loadMyPrizes(ok([{ ...p, role: 'child' }]))).prizes[0].code).toBeNull()
    for (const bad of [[{ ...p, code: null }], [{ ...p, role: 'x' }], [{ ...p, state: 'x' }], null]) {
      expect(await D.loadMyPrizes(ok(bad))).toMatchObject({ ok: false, prizes: [], code: 'UNREADABLE' })
    }
  })

  test('prizes: guardian_ready is a child’s yes or no, anything else is null and never unreadable', async () => {
    const p = { week_id: 'w', role: 'child', prize: 'Dinner', state: 'active', seen: false }
    const read = async over => (await D.loadMyPrizes(ok([{ ...p, ...over }]))).prizes[0].guardian_ready
    expect(await read({ guardian_ready: true })).toBe(true)
    expect(await read({ guardian_ready: false })).toBe(false)
    for (const over of [{}, { guardian_ready: null }, { guardian_ready: 'false' }, { role: 'winner', code: 'K7M42QXD', guardian_ready: false }]) {
      expect(await read(over)).toBeNull()
    }
  })

  test('prizes: child_name is a guardian’s only, anything else is null and never unreadable', async () => {
    const p = { week_id: 'w', role: 'guardian', prize: 'Dinner', state: 'active', code: 'K7M42QXD', seen: false }
    const read = async over => D.loadMyPrizes(ok([{ ...p, ...over }]))
    for (const [sent, kept] of [['Invented Child', 'Invented Child'], ['  Invented Child ', 'Invented Child'], ['', ''], ['  ', '']]) {
      expect((await read({ child_name: sent })).prizes[0].child_name).toBe(kept)
    }
    // No key at all is an older server.
    for (const over of [{}, { child_name: null }, { child_name: 7 }, { child_name: {} }, { role: 'winner', child_name: 'Invented Child' }, { role: 'child', child_name: '' }]) {
      const res = await read(over)
      expect(res.ok).toBe(true)
      expect(res.prizes[0].child_name).toBeNull()
    }
  })

  test('guardian links: unknown kinds are dropped, a non-list is unreadable', async () => {
    const res = await D.loadGuardianLinks(ok([{ kind: 'code', code: '482913' }, { kind: 'later' }]))
    expect(res.links.map(l => l.kind)).toEqual(['code'])
    expect(await D.loadGuardianLinks(ok(null))).toMatchObject({ ok: false, code: 'UNREADABLE' })
  })
})

describe('writes', () => {
  test('void functions succeed on null data, with the right arguments', async () => {
    const calls = []
    const c = client({ data: null, error: null, status: 204 }, calls)
    for (const res of [await D.joinDraw(c), await D.markPrizeSeen(c, 'w'), await D.endGuardianLink(c)]) expect(res).toEqual({ ok: true, code: null })
    expect(calls).toEqual([['join_draw', { p_version: '2026-12-30' }], ['mark_draw_prize_seen', { p_week_id: 'w' }], ['end_guardian_link', { p_link: null }]])
  })

  test('create code', async () => {
    expect(await D.createGuardianCode(ok({ ok: true, code: '482913', expires_at: 't' }))).toEqual({ ok: true, code: null, guardianCode: '482913', expiresAt: 't' })
    expect(await D.createGuardianCode(ok({ ok: true, code: '48' }))).toMatchObject({ ok: false, code: 'UNREADABLE' })
  })

  test('claim: result refusals, success, and nothing sent for a partial code', async () => {
    for (const code of ['TOO_MANY', 'INVALID']) expect(await D.claimGuardianCode(ok({ ok: false, code }), '482913')).toEqual({ ok: false, childInitial: null, code })
    const calls = []
    const c = client({ data: { ok: true, child_initial: 'A' }, error: null, status: 200 }, calls)
    expect(await D.claimGuardianCode(c, ' 482 913 ')).toEqual({ ok: true, code: null, childInitial: 'A' })
    expect(calls).toEqual([['claim_guardian_code', { p_code: '482913', p_consent_version: '2026-12-30' }]])
    expect(await D.claimGuardianCode(c, '48291')).toMatchObject({ ok: false, code: 'BAD_INPUT' })
    expect(c.rpc).toHaveBeenCalledTimes(1)
    expect(await D.claimGuardianCode(ok({ ok: false, code: 'ODD' }), '482913')).toMatchObject({ code: 'UNREADABLE' })
  })

  test('confirm sends a strict boolean', async () => {
    const calls = []
    const c = client({ data: { ok: true, linked: false }, error: null, status: 200 }, calls)
    expect(await D.confirmGuardian(c, undefined)).toEqual({ ok: true, code: null, linked: false })
    expect(calls[0][1]).toEqual({ p_yes: false })
  })
})

describe('drawSurface', () => {
  const of = (eligibility, tickets = 3) => D.drawSurface({ ok: true, status: { eligibility, tickets } })
  test.each([
    [null, 'join'], ['not_joined', 'join'], ['ok_self', 'count'], ['ok_guardian', 'count'], ['needs_guardian', 'step'],
    ['needs_birthdate_or_guardian', 'step'], ['won_recently', 'paused'], ['age_check', 'agecheck'], ['not_open', 'hidden'], ['later_word', 'hidden'],
  ])('%s -> %s', (e, surface) => expect(of(e)).toBe(surface))
  test('off, no prize, unreadable count', () => {
    expect(D.drawSurface({ ok: false, code: 'MISSING' })).toBe('off')
    expect(D.drawSurface(undefined)).toBe('off')
    expect(D.drawSurface({ ok: true, status: null })).toBe('hidden')
    expect(of('ok_self', null)).toBe('hidden')
    expect(of('ok_self', 0)).toBe('count')
  })
})

describe('first open of the week', () => {
  const memory = () => {
    const m = new Map()
    return { getItem: async k => m.get(k) ?? null, setItem: async (k, v) => { m.set(k, v) } }
  }
  test('per account and per week', async () => {
    const s = memory()
    expect(await D.hasSeenDrawWeek(s, 'a', '2026-12-28')).toBe(false)
    await D.markDrawWeekSeen(s, 'a', '2026-12-28')
    expect(await D.hasSeenDrawWeek(s, 'a', '2026-12-28')).toBe(true)
    expect(await D.hasSeenDrawWeek(s, 'b', '2026-12-28')).toBe(false)
    expect(await D.hasSeenDrawWeek(s, 'a', '2027-01-04')).toBe(false)
  })
  test('a broken or missing store reads as seen and never throws', async () => {
    const broken = { getItem: async () => { throw new Error('x') }, setItem: async () => { throw new Error('x') } }
    expect(await D.hasSeenDrawWeek(broken, 'a', '2026-12-28')).toBe(true)
    await expect(D.markDrawWeekSeen(broken, 'a', '2026-12-28')).resolves.toBeUndefined()
    expect(await D.hasSeenDrawWeek(null, 'a', '2026-12-28')).toBe(true)
    expect(await D.hasSeenDrawWeek(memory(), null, '2026-12-28')).toBe(true)
  })
})

describe('codes', () => {
  test('display', () => {
    expect(D.formatPrizeCode('K7M42QXD')).toBe('K7M4-2QXD')
    expect(D.formatGuardianCode('482913')).toBe('482 913')
    expect(D.formatPrizeCode(null)).toBe('')
  })
  test('input', () => {
    expect(D.normalizePrizeCode(' k7m4-2qxd ')).toBe('K7M42QXD')
    for (const bad of ['K7M4-2QX', 'K7M4-2QX0', 'K7M4-2QXI', '', null]) expect(D.normalizePrizeCode(bad)).toBeNull()
    expect(D.normalizeGuardianCode('482-913')).toBe('482913')
    expect(D.normalizeGuardianCode('۴۸۲۹۱۳')).toBe('482913')
    expect(D.normalizeGuardianCode('٤٨٢٩١٣')).toBe('482913')
    for (const bad of ['48291', '4829134', '48291a', null]) expect(D.normalizeGuardianCode(bad)).toBeNull()
  })
})

describe('the week closes Sunday 23:59 in Cyprus', () => {
  const iso = w => new Date(D.weekClosesAt(w)).toISOString()
  test('winter, summer and the two weeks the clocks change', () => {
    expect(iso('2026-12-28')).toBe('2027-01-03T22:00:00.000Z')
    expect(iso('2027-07-05')).toBe('2027-07-11T21:00:00.000Z')
    expect(iso('2027-03-22')).toBe('2027-03-28T21:00:00.000Z')
    expect(iso('2027-10-25')).toBe('2027-10-31T22:00:00.000Z')
  })
  test('agrees with the time zone database for every week of 2027 and 2028', () => {
    const wall = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Famagusta', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    for (let i = 0; i < 105; i++) {
      const week = new Date(Date.UTC(2027, 0, 4 + 7 * i)).toISOString().slice(0, 10)
      expect([week, wall.format(D.weekClosesAt(week))]).toEqual([week, 'Mon 00:00'])
    }
  })
  test('time left', () => {
    const at = s => D.timeLeftInWeek('2026-12-28', Date.parse(s))
    expect(at('2027-01-01T20:30:00Z')).toEqual({ closed: false, days: 2, hours: 1, minutes: 30 })
    expect(at('2027-01-03T21:59:30Z')).toEqual({ closed: false, days: 0, hours: 0, minutes: 0 })
    expect(at('2027-01-03T22:00:00Z')).toEqual({ closed: true, days: 0, hours: 0, minutes: 0 })
    expect(D.timeLeftInWeek(undefined)).toBeNull()
  })
})

test('where each route lands', () => {
  expect(D.drawTarget('draw')).toEqual({ view: 'main' })
  expect(D.drawTarget('draw_prize')).toEqual({ view: 'prize' })
  expect(D.drawTarget('draw_guardian')).toEqual({ view: 'guardian' })
  expect(D.drawTarget('draw_ended')).toEqual({ view: 'main', ended: true })
  expect(D.drawTarget('duty')).toBeNull()
})
