const { runEsm } = require('./helpers/runMjs')

const M = "import * as m from './supabase/functions/_shared/tr-time-suffix.mjs'\n"
const go = body => runEsm(`${M}const out = await (async () => { ${body} })(); console.log(JSON.stringify(out))`)

describe('trTimeAt: the Turkish locative follows how the time is spoken', () => {
  const cases = [
    ['20:00', "20:00'de"], ['20:30', "20:30'da"], ['21:00', "21:00'de"], ['19:00', "19:00'da"],
    ['13:00', "13:00'te"], ['15:45', "15:45'te"], ['00:00', "00:00'da"],
    // the last word of the number decides, hour or minutes
    ['10:00', "10:00'da"], ['22:00', "22:00'de"], ['23:00', "23:00'te"], ['16:00', "16:00'da"],
    ['20:40', "20:40'ta"], ['20:50', "20:50'de"], ['20:10', "20:10'da"], ['20:20', "20:20'de"],
    ['09:00', "09:00'da"], ['05:00', "05:00'te"], ['08:15', "08:15'te"],
  ]
  test.each(cases)('%s -> %s', (t, want) => {
    expect(go(`return m.trTimeAt(${JSON.stringify(t)})`)).toBe(want)
  })

  test('every hour on the hour is a valid Turkish locative (e|a, optionally with a hard t)', () => {
    const all = go('return Array.from({ length: 24 }, (_, h) => m.trTimeAt(String(h).padStart(2, "0") + ":00"))')
    expect(all).toHaveLength(24)
    for (const s of all) expect(s).toMatch(/^\d\d:00'(de|da|te|ta)$/)
  })

  test('the suffix alone', () => {
    expect(go('return [m.trTimeSuffix("20:00"), m.trTimeSuffix("20:30"), m.trTimeSuffix("13:00"), m.trTimeSuffix("20:40")]'))
      .toEqual(['de', 'da', 'te', 'ta'])
  })

  test.each(['', '24:00', '9:00', '20:60', '20-00', 'abc', '20:0'])('refuses %j rather than guessing a suffix', bad => {
    expect(go(`try { m.trTimeSuffix(${JSON.stringify(bad)}); return 'no throw' } catch (e) { return 'threw' }`)).toBe('threw')
  })
})
