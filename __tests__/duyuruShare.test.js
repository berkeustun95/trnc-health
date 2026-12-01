import { LANG_CODES } from '../constants/i18n'
import {
  DUY_SHARE_BASE, duyuruLink, SHARE_APPS, MESSENGER_IN_PRODUCTION, SHARE_TEXT_MAX, shareText, shareUrl, parseDuyuruDeepLink,
} from '../constants/duyuruShare'

const LANGS = Object.keys(LANG_CODES)
const item = (o = {}) => ({ id: 4821, title: 'Örnek Kamu Kadro Sınavı Sonuçları', institution: 'Kamu Hizmeti Komisyonu', ...o })

describe('duyuruLink', () => {
  it('is the public page for the id', () => {
    expect(DUY_SHARE_BASE).toBe('https://getadaapp.com/duyuru/')
    expect(duyuruLink(4821)).toBe('https://getadaapp.com/duyuru/4821')
  })
})

describe('SHARE_APPS', () => {
  const loadApps = (variant, dev) => {
    let mod
    const prev = global.__DEV__
    global.__DEV__ = dev
    jest.isolateModules(() => {
      jest.doMock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: variant ? { appVariant: variant } : {} } } }))
      mod = require('../constants/duyuruShare')
    })
    global.__DEV__ = prev
    return mod
  }
  const keys = m => m.SHARE_APPS.map(a => a.key)
  it('lists the apps in order with their icons and labels', () => {
    expect(keys(loadApps('preview', false))).toEqual(['whatsapp', 'telegram', 'viber', 'messenger', 'sms'])
    SHARE_APPS.forEach(a => { expect(a.icon).toBeTruthy(); expect(a.label || a.labelKey).toBeTruthy() })
  })
  it('Messenger is off in production by default', () => {
    expect(MESSENGER_IN_PRODUCTION).toBe(false)
    expect(keys(loadApps('production', false))).toEqual(['whatsapp', 'telegram', 'viber', 'sms'])
    expect(keys(loadApps(undefined, false))).not.toContain('messenger')
  })
  it('Messenger shows on the preview channel and in dev', () => {
    expect(keys(loadApps('preview', false))).toContain('messenger')
    expect(keys(loadApps('production', true))).toContain('messenger')
  })
})

describe('shareText', () => {
  it('keeps the link and the Turkish text', () => {
    const txt = shareText(item(), 'Turkish')
    expect(txt).toBe("Örnek Kamu Kadro Sınavı Sonuçları — Kamu Hizmeti Komisyonu\nADA'da gördüm: https://getadaapp.com/duyuru/4821")
  })
  it('stays within 200 characters in all 9 languages, even for a 400-character title, and the link survives', () => {
    expect(LANGS).toHaveLength(9)
    for (const lang of LANGS) {
      for (const id of [7, 4821, 999999999999999]) {
        const txt = shareText(item({ id, title: 'Ş'.repeat(400), institution: 'İ'.repeat(200) }), lang)
        expect(txt.length).toBeLessThanOrEqual(SHARE_TEXT_MAX)
        expect(txt.endsWith(duyuruLink(id))).toBe(true)
      }
    }
  })
  it('caps a long title near 90 and an institution near 60, with an ellipsis', () => {
    const txt = shareText(item({ title: 'A'.repeat(400), institution: 'B'.repeat(200) }), 'Turkish')
    const [first] = txt.split('\n')
    const [title, inst] = first.split(' — ')
    expect(title.length).toBeLessThanOrEqual(90)
    expect(title.endsWith('…')).toBe(true)
    expect(inst.length).toBeLessThanOrEqual(60)
    expect(inst.endsWith('…')).toBe(true)
  })
  it('does not split an emoji and flattens line breaks in the title', () => {
    const txt = shareText(item({ title: `${'a'.repeat(88)}😀😀😀\nsecond line`, institution: 'X' }), 'English')
    expect(txt).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(txt.split('\n')).toHaveLength(2)
  })
  it('puts $ in a title through untouched', () => {
    expect(shareText(item({ title: 'Burs $& $1 duyurusu' }), 'English')).toContain('Burs $& $1 duyurusu')
  })
})

describe('shareUrl', () => {
  const nasty = item({ title: 'Çalışma & İzin #5? Sınav 😀 %20', institution: 'Şube/Ğ' })
  const enc = encodeURIComponent
  it('whatsapp, viber: the full text, encoded', () => {
    const txt = shareText(nasty, 'Turkish')
    expect(shareUrl('whatsapp', nasty, 'Turkish', 'ios')).toBe(`whatsapp://send?text=${enc(txt)}`)
    expect(shareUrl('viber', nasty, 'Turkish', 'android')).toBe(`viber://forward?text=${enc(txt)}`)
  })
  it('telegram: the link as its own parameter, the text without the link line', () => {
    const u = shareUrl('telegram', nasty, 'Turkish', 'ios')
    expect(u).toBe(`tg://msg_url?url=${enc(duyuruLink(4821))}&text=${enc('Çalışma & İzin #5? Sınav 😀 %20 — Şube/Ğ')}`)
    expect(decodeURIComponent(u.split('&text=')[1])).not.toContain('getadaapp.com')
  })
  it('messenger: the link only', () => {
    expect(shareUrl('messenger', nasty, 'Turkish', 'ios')).toBe(`fb-messenger://share?link=${enc(duyuruLink(4821))}`)
  })
  it('sms: &body on iOS, ?body on Android', () => {
    const txt = shareText(nasty, 'Turkish')
    expect(shareUrl('sms', nasty, 'Turkish', 'ios')).toBe(`sms:&body=${enc(txt)}`)
    expect(shareUrl('sms', nasty, 'Turkish', 'android')).toBe(`sms:?body=${enc(txt)}`)
  })
  it('never leaves a raw &, #, ? or space in the encoded part', () => {
    for (const a of ['whatsapp', 'viber', 'sms']) {
      const q = shareUrl(a, nasty, 'Turkish', 'android').split(/body=|text=/)[1]
      expect(q).not.toMatch(/[&#? ]/)
    }
  })
  it('an unknown app has no URL', () => {
    expect(shareUrl('nope', nasty, 'Turkish', 'ios')).toBeNull()
  })
})

describe('parseDuyuruDeepLink', () => {
  it('reads ada://duyuru/<digits>', () => {
    expect(parseDuyuruDeepLink('ada://duyuru/4821')).toBe(4821)
    expect(parseDuyuruDeepLink('ada://duyuru/4821/')).toBe(4821)
    expect(parseDuyuruDeepLink('ada://duyuru/1')).toBe(1)
    expect(parseDuyuruDeepLink('ada://duyuru/999999999999999')).toBe(999999999999999)
  })
  it('rejects everything else', () => {
    for (const bad of [
      'ada://duyuru/', 'ada://duyuru', 'ada://duyuru/0', 'ada://duyuru/007', 'ada://duyuru/-5', 'ada://duyuru/1.5',
      'ada://duyuru/12a', 'ada://duyuru/1234567890123456', 'ada://duyuru/12/extra', 'ada://duyuru/12?x=1', 'ada://duyuru/12#h',
      'ada://duyuru//12', 'ada://duyurular/12', 'ada://x/duyuru/12', 'https://getadaapp.com/duyuru/12', 'ADA://duyuru/12',
      'ada://duyuru/١٢', 'ada://duyuru/12\n', '', null, undefined, 12,
    ]) expect(parseDuyuruDeepLink(bad)).toBeNull()
  })
})
