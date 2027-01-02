import { normalizeLinkCode, formatLinkCode, parseLinkPlaceDeepLink, LINK_CODE_MIN } from '../utils/placeLink'

describe('placeLink helpers', () => {
  test('normalizeLinkCode strips separators and upper-cases, as the server does', () => {
    expect(normalizeLinkCode('abcd-efgh jkmn')).toBe('ABCDEFGHJKMN')
    expect(normalizeLinkCode(null)).toBe('')
  })

  test('formatLinkCode groups a 12-character code in fours and never leaves a trailing space', () => {
    expect(formatLinkCode('ABCDEFGHJKMN')).toBe('ABCD EFGH JKMN')
    expect(formatLinkCode('abcd')).toBe('ABCD')
    expect(formatLinkCode('')).toBe('')
  })

  test('the minimum matches the server (10) and a real code is longer', () => {
    expect(LINK_CODE_MIN).toBe(10)
    expect(normalizeLinkCode('ABCD EFGH JKMN').length).toBeGreaterThanOrEqual(LINK_CODE_MIN)
  })
})

describe('parseLinkPlaceDeepLink', () => {
  test('a plain code is returned upper-cased', () => {
    expect(parseLinkPlaceDeepLink('ada://isletme-bagla/abcdefghjkmn')).toEqual({ code: 'ABCDEFGHJKMN' })
    expect(parseLinkPlaceDeepLink('ada://isletme-bagla/ABCD-EFGH-JKMN/')).toEqual({ code: 'ABCD-EFGH-JKMN' })
  })

  test('no code, or anything that is not a plain code, opens the screen empty', () => {
    expect(parseLinkPlaceDeepLink('ada://isletme-bagla')).toEqual({ code: '' })
    expect(parseLinkPlaceDeepLink('ada://isletme-bagla/')).toEqual({ code: '' })
    expect(parseLinkPlaceDeepLink('ada://isletme-bagla/AB%20CD')).toEqual({ code: '' })
    expect(parseLinkPlaceDeepLink('ada://isletme-bagla/AB CD')).toEqual({ code: '' })
    expect(parseLinkPlaceDeepLink('ada://isletme-bagla/' + 'A'.repeat(33))).toEqual({ code: '' })
    expect(parseLinkPlaceDeepLink('ada://isletme-bagla/ABC/extra')).toEqual({ code: '' })
    expect(parseLinkPlaceDeepLink('ada://isletme-bagla?code=ABCDEFGHJKMN')).toEqual({ code: '' })
    expect(parseLinkPlaceDeepLink('ada://isletme-bagla/ABC?x=1')).toEqual({ code: '' })
  })

  test('other links are not ours', () => {
    expect(parseLinkPlaceDeepLink('ada://etkinlik/abc')).toBeNull()
    expect(parseLinkPlaceDeepLink('ada://isletme-baglan/ABC')).toBeNull()
    expect(parseLinkPlaceDeepLink('https://getadaapp.com/isletme-bagla#ABC')).toBeNull()
    expect(parseLinkPlaceDeepLink(undefined)).toBeNull()
  })
})
