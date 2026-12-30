/* eslint-env jest */
// The last day a prize code works, as the app shows it.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }))
jest.mock('../lib/supabase', () => ({ supabase: { rpc: jest.fn() } }))

import { cyprusDay, codeEndText, fill } from '../components/checkins/draw/common'
import { t, tCount, LANG_CODES } from '../constants/i18n'
import { DRAW_CODE_DAYS } from '../constants/checkinDraw'

const langs = Object.keys(LANG_CODES)

// The server stores 23:59:59 Cyprus time; the next second is already the next day.
test.each([
  ['winter', '2031-01-27T21:59:59Z', '2031-01-27T22:00:00Z', '27 January', '28 January'],
  ['summer', '2031-07-28T20:59:59Z', '2031-07-28T21:00:00Z', '28 July', '29 July'],
  ['the Sunday the clocks go forward', '2031-03-30T20:59:59Z', '2031-03-30T21:00:00Z', '30 March', '31 March'],
  ['the Sunday the clocks go back', '2031-10-26T21:59:59Z', '2031-10-26T22:00:00Z', '26 October', '27 October'],
])('last day in %s', (_, end, next, day, after) => {
  expect(cyprusDay(end, 'English')).toBe(day)
  expect(cyprusDay(next, 'English')).toBe(after)
})

const rule = lang => fill('drawRuleCode', lang, { days: tCount('drawDays', DRAW_CODE_DAYS, lang), time: codeEndText(lang) })

test('the rules line as Berke approved it', () => {
  expect(rule('English')).toBe('The code is valid for 14 days from the draw, until 23:59 on the last day.')
  expect(rule('Turkish')).toBe("Kod, çekilişten sonra 14 gün boyunca, son gün saat 23.59'a kadar geçerli.")
})

test('every language says the days and the time', () => {
  expect(langs).toHaveLength(9)
  for (const lang of langs) {
    expect(t('drawRuleCode', lang)).toMatch(/\{days\}.*\{time\}/)
    expect(rule(lang)).not.toMatch(/[{}]/)
    expect(rule(lang)).toContain(codeEndText(lang))
  }
})
