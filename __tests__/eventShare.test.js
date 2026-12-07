import { LANG_CODES, t } from '../constants/i18n'
import { SHARE_TEXT_MAX, SHARE_APPS } from '../constants/duyuruShare'
import {
  EVENT_SHARE_BASE, eventLink, eventShareDay, eventShareText, eventShareUrl, parseEventDeepLink, isEventsListDeepLink,
} from '../constants/eventShare'

const LANGS = Object.keys(LANG_CODES)
const ID = '3f2b8c1e-9a4d-4e7b-8c55-0d1f6a7b9e21'
const ev = (o = {}) => ({ id: ID, title: 'Gece Konseri', start_date: '2026-12-12T18:00:00Z', location: 'Rock Bar, Girne', ...o })
const LONG = 'Çok Uzun Bir Etkinlik Adı '.repeat(12)

describe('eventLink', () => {
  it('is the public page for the id', () => {
    expect(EVENT_SHARE_BASE).toBe('https://getadaapp.com/etkinlik/')
    expect(eventLink(ID, 'Turkish')).toBe(`https://getadaapp.com/etkinlik/${ID}?lang=tr`)
  })
  it('carries the sharer language as the web code: Turkish tr, every other language en', () => {
    LANGS.forEach(l => expect(eventLink(ID, l)).toBe(`https://getadaapp.com/etkinlik/${ID}?lang=${l === 'Turkish' ? 'tr' : 'en'}`))
  })
})

describe('eventShareDay', () => {
  it('reads the Cyprus clock (winter +02:00) whatever the phone zone', () => {
    expect(eventShareDay('2026-12-12T18:00:00Z', 'English')).toContain('20:00')
    expect(eventShareDay('2026-07-12T18:00:00Z', 'English')).toContain('21:00')
  })
  it('is empty for an unreadable date', () => { expect(eventShareDay('nope', 'Turkish')).toBe('') })
})

describe('eventShareText', () => {
  it('has the same four placeholders in all 9 languages', () => {
    expect(LANGS).toHaveLength(9)
    LANGS.forEach(l => {
      const tpl = t('evShareText', l)
      for (const p of ['{event}', '{day}', '{venue}', '{link}']) expect(tpl).toContain(p)
    })
  })
  it('Turkish and English read as agreed', () => {
    expect(eventShareText(ev(), 'Turkish')).toMatch(/^Gece Konseri, .+, Rock Bar\. Gelsene! 👉 https:\/\/getadaapp\.com\/etkinlik\//)
    expect(eventShareText(ev(), 'English')).toMatch(/^Gece Konseri, .+ at Rock Bar\. Coming\? 👉 https:\/\/getadaapp\.com\/etkinlik\//)
  })
  it('uses the first location segment as the venue', () => {
    expect(eventShareText(ev({ location: 'Rock Bar, Girne, KKTC' }), 'English')).not.toContain('Girne')
  })
  LANGS.forEach(l => {
    it(`${l}: stays within ${SHARE_TEXT_MAX} characters and the link survives, long or short`, () => {
      const link = eventLink(ID, l)
      for (const e of [ev(), ev({ title: LONG, location: LONG }), ev({ title: LONG, location: null, organizer_name: LONG })]) {
        const text = eventShareText(e, l)
        expect(text.length).toBeLessThanOrEqual(SHARE_TEXT_MAX)
        expect(text.endsWith(link)).toBe(true)
        expect(text).not.toMatch(/\{(event|day|venue|link)\}/)
      }
    })
  })
})

describe('eventShareUrl', () => {
  const e = ev()
  it('builds each app URL from the event link', () => {
    const enc = encodeURIComponent
    expect(eventShareUrl('whatsapp', e, 'English', 'ios')).toBe(`whatsapp://send?text=${enc(eventShareText(e, 'English'))}`)
    expect(eventShareUrl('messenger', e, 'English', 'ios')).toBe(`fb-messenger://share?link=${enc(eventLink(ID, 'English'))}`)
    expect(eventShareUrl('sms', e, 'English', 'android')).toMatch(/^sms:\?body=/)
    expect(eventShareUrl('nope', e, 'English', 'ios')).toBeNull()
  })
  it('Telegram carries the link once, as its own parameter', () => {
    const url = eventShareUrl('telegram', e, 'English', 'ios')
    expect(url.startsWith(`tg://msg_url?url=${encodeURIComponent(eventLink(ID, 'English'))}&text=`)).toBe(true)
    expect(decodeURIComponent(url.split('&text=')[1])).not.toContain('getadaapp.com')
  })
  it('a Turkish sharer gets the ?lang=tr link in Messenger and in the text', () => {
    expect(eventShareUrl('messenger', e, 'Turkish', 'ios')).toBe(`fb-messenger://share?link=${encodeURIComponent(eventLink(ID, 'Turkish'))}`)
    expect(decodeURIComponent(eventShareUrl('whatsapp', e, 'Turkish', 'ios'))).toContain(`/etkinlik/${ID}?lang=tr`)
  })
  it('reuses the duyuru app list', () => { expect(SHARE_APPS.length).toBeGreaterThan(0) })
})

describe('parseEventDeepLink', () => {
  it('accepts a uuid, with an optional trailing slash, and lower-cases it', () => {
    expect(parseEventDeepLink(`ada://etkinlik/${ID}`)).toBe(ID)
    expect(parseEventDeepLink(`ada://etkinlik/${ID}/`)).toBe(ID)
    expect(parseEventDeepLink(`ada://etkinlik/${ID.toUpperCase()}`)).toBe(ID)
  })
  it('rejects anything else', () => {
    for (const u of [
      null, undefined, '', 'ada://etkinlik/', 'ada://etkinlik/123', 'ada://etkinlikler', `ada://duyuru/${ID}`,
      `ada://etkinlik/${ID}x`, `ada://etkinlik/${ID}?a=1`, `ada://etkinlik/${ID.slice(1)}`, `ada://etkinlik/${ID.replace('3f', 'zz')}`,
      `https://getadaapp.com/etkinlik/${ID}`, `xada://etkinlik/${ID}`,
    ]) expect(parseEventDeepLink(u)).toBeNull()
  })
})

describe('isEventsListDeepLink', () => {
  it('matches ada://etkinlikler only', () => {
    expect(isEventsListDeepLink('ada://etkinlikler')).toBe(true)
    expect(isEventsListDeepLink('ada://etkinlikler/')).toBe(true)
    expect(isEventsListDeepLink('ada://etkinlik')).toBe(false)
    expect(isEventsListDeepLink('ada://etkinlikler/x')).toBe(false)
    expect(isEventsListDeepLink(`ada://etkinlik/${ID}`)).toBe(false)
  })
})
