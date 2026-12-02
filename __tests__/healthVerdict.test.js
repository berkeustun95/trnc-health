const fs = require('fs')
const os = require('os')
const path = require('path')
const { runEsm } = require('./helpers/runMjs')

const LIB = "import * as v from './scripts/lib/health-verdict.mjs'\nimport { cleanItemName } from './scripts/lib/health-item-name.mjs'\n"
// Run `body` (it may `return` a JSON-able value) against the lib in a plain Node process.
const lib = (body, env) => runEsm(`${LIB}const out = await (async () => { ${body} })(); console.log(JSON.stringify(out))`, env)
const tryErr = expr => `try { ${expr}; return 'no-throw' } catch (e) { return e.message }`

describe('validateItem', () => {
  it('accepts a valid ada and a valid outside item', () => {
    expect(lib(`return [v.validateItem({code:'novest_sync_stale',kind:'ada'}), v.validateItem({code:'eatery_site_down',kind:'outside',since:'2026-11-29'})]`)).toEqual([[], []])
  })
  it('rejects an unknown code', () => {
    expect(lib(`return v.validateItem({code:'made_up',kind:'ada'})`)).toEqual(['code not in the closed list'])
    expect(lib(tryErr(`v.writeVerdict('duyurular_health',[{code:'made_up',kind:'ada'}],{env:{HEALTH_VERDICT_DIR:'/nonexistent-x'},strict:true})`))).toMatch(/made_up|invalid verdict item/)
  })
  it('every label fits 40 chars, and a longer one would fail', () => {
    expect(lib(`return Object.entries(v.CODES).filter(([,s]) => s.label.length > v.LABEL_MAX).map(([c]) => c)`)).toEqual([])
    // red-first: plant an over-long label, the validator must notice
    expect(lib(`v.CODES.novest_sync_stale.label = 'x'.repeat(41); return v.validateItem({code:'novest_sync_stale',kind:'ada'})`)).toContain('label over 40 chars')
  })
  it('outside without since fails; since on ada fails', () => {
    expect(lib(`return v.validateItem({code:'eatery_site_down',kind:'outside'})`)).toContain('outside needs since YYYY-MM-DD')
    expect(lib(`return v.validateItem({code:'novest_sync_stale',kind:'ada',since:'2026-11-29'})`)).toContain('since only on outside')
  })
  it('kind must be allowed for the code', () => {
    expect(lib(`return v.validateItem({code:'duyurular_cert',kind:'ada'})`)).toContain('kind not allowed for this code')
    expect(lib(`return v.validateItem({code:'novest_sync_stale',kind:'outside',since:'2026-11-29'})`)).toContain('kind not allowed for this code')
  })
  it('n only on allowsN codes, and only 1..999', () => {
    expect(lib(`return v.validateItem({code:'novest_sync_stale',kind:'ada',n:3})`)).toContain('n not allowed on this code')
    const bad = n => lib(`return v.validateItem({code:'duyurular_many_down',kind:'ada',n:${n}})`)
    expect(bad(0)).toContain('n must be an integer 1..999')
    expect(bad(1000)).toContain('n must be an integer 1..999')
    expect(bad(1.5)).toContain('n must be an integer 1..999')
    expect(bad(1)).toEqual([])
    expect(bad(999)).toEqual([])
    expect(lib(`return v.validateItem({code:'duyurular_many_down',kind:'ada'})`)).toContain('n must be an integer 1..999')
  })
  it('dates and old fields are checked', () => {
    expect(lib(`return v.validateItem({code:'eatery_site_down',kind:'outside',since:'2026-13-40'})`)).toContain('outside needs since YYYY-MM-DD')
    expect(lib(`return v.validateItem({code:'duyurular_no_new',kind:'ada',at:'yesterday'})`)).toContain('at must be YYYY-MM-DD')
    expect(lib(`return v.validateItem({code:'novest_sync_stale',kind:'ada',old_from:'2026-11-01',clears_on:'by_hand'})`)).toContain('old fields not allowed on this code')
    expect(lib(`return v.validateItem({code:'duty_send_once',kind:'ada',old_from:'2026-11-01',clears_on:'by_hand'})`)).toEqual([])
    expect(lib(`return v.validateItem({code:'duty_send_once',kind:'ada',old_from:'2026-11-01'})`).length).toBe(1)
  })
  it('every check key has a could_not_run code', () => {
    expect(lib(`return Object.keys(v.CHECK_KEYS).filter(k => !v.CODES[k + '_could_not_run'])`)).toEqual([])
  })
})

describe('partner items and names', () => {
  it('item is allowed on the six eatery codes only, and must be a slug', () => {
    expect(lib(`return ['eatery_menu_old','eatery_site_down','eatery_site_read','eatery_id_gone','eatery_no_id','eatery_no_reader'].map(c => v.validateItem({code:c,kind:c==='eatery_site_down'?'outside':'ada',...(c==='eatery_site_down'?{since:'2026-11-29'}:{}),item:'bidda-badadez'}).length)`)).toEqual([0, 0, 0, 0, 0, 0])
    expect(lib(`return [v.validateItem({code:'eatery_db_read',kind:'ada',item:'x'}).length > 0, v.validateItem({code:'eatery_menu_old',kind:'ada',item:'Bidda Badadez'}).length > 0, v.validateItem({code:'eatery_menu_old',kind:'ada',item:'a'.repeat(65)}).length > 0]`)).toEqual([true, true, true])
  })
  it('a prototype-name code is rejected cleanly (no throw)', () => {
    expect(lib(`return ['__proto__','constructor','toString','hasOwnProperty','valueOf'].map(code => { try { return [code, v.validateItem({code, kind:'ada'})] } catch (e) { return [code, 'THREW ' + e.message] } })`))
      .toEqual(['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'].map(c => [c, ['code not in the closed list']]))
  })
  it('cleanItemName: control chars to space, spaces trimmed, 30 chars max (29 + ellipsis), by characters', () => {
    expect(lib(`return [cleanItemName('Bidda\\tBadadez'), cleanItemName('  Pad \\n'), cleanItemName(' \\n '), cleanItemName('c'.repeat(30)), cleanItemName('c'.repeat(31)), cleanItemName('ş'.repeat(31)), cleanItemName(5)]`))
      .toEqual(['Bidda Badadez', 'Pad', null, 'c'.repeat(30), 'c'.repeat(29) + '…', 'ş'.repeat(29) + '…', null])
  })
  it('writeNames merges, cleans, drops bad slugs, and is a no-op without the dir; readNames ignores junk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hvn-'))
    const out = lib(`
      const env = { HEALTH_VERDICT_DIR: ${JSON.stringify(dir)} }
      const none = v.writeNames({ a: 'x' }, { env: {} })
      v.writeNames({ 'bidda-badadez': 'Bidda\\tBadadez', 'Bad_Slug': 'x', 'ok-two': ' ' }, { env })
      v.writeNames({ 'second-one': 'Second' }, { env })
      return { none, names: { ...v.readNames(env) } }`)
    expect(out).toEqual({ none: { written: false }, names: { 'bidda-badadez': 'Bidda Badadez', 'second-one': 'Second' } })
  })
})

describe('writeVerdict', () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hv-'))
  it('is a no-op without HEALTH_VERDICT_DIR', () => {
    expect(lib(`return v.writeVerdict('feeds_freshness',[{code:'feed_stale_gise',kind:'ada'}],{env:{}})`)).toEqual({ written: false, dropped: 0 })
  })
  it('writes the file when the dir is set', () => {
    const d = dir()
    expect(lib(`return v.writeVerdict('feeds_freshness',[{code:'feed_stale_gise',kind:'ada'}],{env:{HEALTH_VERDICT_DIR:${JSON.stringify(d)}}})`).written).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(d, 'feeds_freshness.json'), 'utf8'))).toEqual({ check: 'feeds_freshness', items: [{ code: 'feed_stale_gise', kind: 'ada' }] })
  })
  it('prod mode drops an invalid item, warns with the code only, never throws', () => {
    const d = dir()
    const r = runEsm(`${LIB}const r = v.writeVerdict('feeds_freshness',[{code:'feed_stale_gise',kind:'ada'},{code:'not_a_code',kind:'ada'}],{env:{HEALTH_VERDICT_DIR:${JSON.stringify(d)}}}); console.log(JSON.stringify(r))`)
    expect(r).toEqual({ written: true, dropped: 1 })
    expect(JSON.parse(fs.readFileSync(path.join(d, 'feeds_freshness.json'), 'utf8')).items).toHaveLength(1)
  })
  it('strict mode throws', () => {
    const d = dir()
    expect(lib(tryErr(`v.writeVerdict('feeds_freshness',[{code:'eatery_site_down',kind:'outside'}],{env:{HEALTH_VERDICT_DIR:${JSON.stringify(d)}},strict:true})`))).toMatch(/invalid verdict item/)
    expect(lib(tryErr(`v.writeVerdict('no_such_check',[],{env:{HEALTH_VERDICT_DIR:${JSON.stringify(d)}},strict:true})`))).toBe('unknown check key')
  })
})

describe('renderer', () => {
  const r = (since, todayStr) => lib(`return v.renderItem({code:'eatery_site_down',kind:'outside',since:'${since}'}, '${todayStr}')`)
  it('day-3 boundary: 2 days is "since", 3 days is "needs action"', () => {
    expect(r('2026-11-27', '2026-11-29')).toBe('outside: Eatery: partner site unreadable, since 27.11')
    expect(r('2026-11-26', '2026-11-29')).toBe('outside: Eatery: partner site unreadable, 3 days, needs action')
    expect(r('2026-11-29', '2026-11-29')).toBe('outside: Eatery: partner site unreadable, since 29.11')
  })
  it('counts whole UTC days across a month end', () => {
    expect(r('2026-10-30', '2026-11-02')).toContain('3 days, needs action')
  })
  it('outside first, then ADA; old items say so; no line starts with "- "', () => {
    const out = lib(`return v.renderItems([
      {code:'notify_below',kind:'ada',old_from:'2026-11-20',clears_on:'2026-12-05'},
      {code:'duty_send_once',kind:'ada',old_from:'2026-11-21',clears_on:'by_hand'},
      {code:'novest_sync_stale',kind:'ada'},
      {code:'duyurular_many_down',kind:'outside',n:7,since:'2026-11-28'}], '2026-11-29')`)
    expect(out).toEqual([
      'outside: Duyurular: 7 sites down, since 28.11',
      'ADA: Admin/provider alerts below 95%, old event 20.11, clears 05.12',
      'ADA: Duty push: re-sent/failed batch, old event 21.11, clears by hand',
      'ADA: Novest: sync stale',
    ])
    expect(out.some(l => l.startsWith('- '))).toBe(false)
  })
  const NM = "{'bidda-badadez':'Bidda Badadez'}"
  const BID = "{code:'eatery_menu_old',kind:'ada',item:'bidda-badadez',at:'2026-10-30'}"
  it('names a public partner: "Eatery: Bidda Badadez menu 32 days old"', () => {
    expect(lib(`return v.renderItem(${BID}, '2026-12-01', ${NM})`)).toBe('ADA: Eatery: Bidda Badadez menu 32 days old')
  })
  it('no name, no names, an empty date or a future date all print the generic label exactly as before', () => {
    expect(lib(`return [v.renderItem(${BID}, '2026-12-01', {}), v.renderItem(${BID}, '2026-12-01'),
      v.renderItem({code:'eatery_menu_old',kind:'ada',item:'bidda-badadez'}, '2026-12-01', ${NM}),
      v.renderItem({code:'eatery_menu_old',kind:'ada',item:'bidda-badadez',at:'2026-12-05'}, '2026-12-01', ${NM}),
      v.renderItem({code:'eatery_menu_old',kind:'ada',item:'__proto__',at:'2026-10-30'}, '2026-12-01', ${NM})]`))
      .toEqual(Array(5).fill('ADA: Eatery: menu check overdue'))
  })
  it('a code without a named label never takes a name', () => {
    expect(lib(`return v.renderItem({code:'eatery_db_read',kind:'ada'}, '2026-12-01', ${NM})`)).toBe('ADA: Eatery: menu read failed')
  })
  it('a name never meets another placeholder, and identical lines print once', () => {
    expect(lib(`return v.renderItems([${BID}, ${BID}], '2026-12-01', {'bidda-badadez':'A{n}{at}'})`)).toEqual(['ADA: Eatery: menu check overdue'])
    expect(lib(`return v.renderItems([${BID}, ${BID}], '2026-12-01', {'bidda-badadez':'A n at'})`)).toEqual(['ADA: Eatery: A n at menu 32 days old'])
  })
  it('drops " since {at}" when at is absent', () => {
    expect(lib(`return [v.labelOf({code:'duyurular_no_new',kind:'ada'}), v.labelOf({code:'duyurular_no_new',kind:'ada',at:'2026-11-20'})]`))
      .toEqual(['Duyurular: no new item', 'Duyurular: no new item since 2026-11-20'])
  })
})

describe('old-event helpers', () => {
  const NOW = Date.parse('2026-11-29T12:00:00Z')
  it('isOldEvent: every event older than 24 h', () => {
    expect(lib(`return [v.isOldEvent(['2026-11-28T11:00:00Z'], ${NOW}), v.isOldEvent(['2026-11-28T13:00:00Z'], ${NOW}), v.isOldEvent(['2026-11-20T00:00:00Z','2026-11-28T13:00:00Z'], ${NOW}), v.isOldEvent([], ${NOW})]`))
      .toEqual([true, false, false, false])
  })
  it('send-once: by hand', () => {
    expect(lib(`return v.oldStamp('2026-11-21T03:00:00Z', null)`)).toEqual({ old_from: '2026-11-21', clears_on: 'by_hand' })
  })
  it('24 h streak: clears the day after the newer red run', () => {
    expect(lib(`return v.oldStamp('2026-11-28T22:30:00Z', 24*36e5)`)).toEqual({ old_from: '2026-11-28', clears_on: '2026-11-29' })
  })
  it('notify ratio: clears the day the last miss leaves the 30-day window', () => {
    // 20 events, 2 missed on 5 Nov (90%); the misses leave the window 30 days after 5 Nov = 5 Dec
    const events = []
    for (let i = 0; i < 18; i++) events.push({ at: '2026-11-20T00:00:00Z', ok: true })
    events.push({ at: '2026-11-05T00:00:00Z', ok: false }, { at: '2026-11-05T01:00:00Z', ok: false })
    expect(lib(`return v.notifyClearsOn(${JSON.stringify(events)}, {now: ${NOW}})`)).toBe('2026-12-05')
    // already >= 95%: clears today
    expect(lib(`return v.notifyClearsOn([{at:'2026-11-20T00:00:00Z',ok:true}], {now: ${NOW}})`)).toBe('2026-11-29')
  })
  it('isOutsideError', () => {
    expect(lib(`return ['HTTP 502','HTTP 403','fetch failed: ENOTFOUND','GITHUB_TOKEN not set','TRUNCATED: 3 of 5'].map(v.isOutsideError)`)).toEqual([true, false, true, false, false])
  })
})
