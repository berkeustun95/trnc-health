// Duyurular share: the links, the message text and the per-app URL schemes (pure, jest-tested).
// The shared page is getadaapp.com/duyuru/<id> (ada-web); ada://duyuru/<id> opens it inside the app.
import { t } from './i18n.js'
import { IS_PREVIEW_BUILD } from './redesign.js'

export const DUY_SHARE_BASE = 'https://getadaapp.com/duyuru/'
export const duyuruLink = id => `${DUY_SHARE_BASE}${id}`

// Messenger is Preview-only until a device recording proves it on iPhone AND Android; set true to opt production in.
export const MESSENGER_IN_PRODUCTION = false

export function isPreviewOrDev() {
  return (typeof __DEV__ !== 'undefined' && __DEV__) || IS_PREVIEW_BUILD
}

// Brand names are never translated; SMS has a label key.
export const SHARE_APPS = [
  { key: 'whatsapp',  label: 'WhatsApp',  icon: 'whatsapp',           brand: true,  color: '#128C7E' },
  { key: 'telegram',  label: 'Telegram',  icon: 'telegram-plane',     brand: true,  color: '#229ED9' },
  { key: 'viber',     label: 'Viber',     icon: 'viber',              brand: true,  color: '#7360F2' },
  { key: 'messenger', label: 'Messenger', icon: 'facebook-messenger', brand: true,  color: '#0A7CFF' },
  { key: 'sms',       labelKey: 'duyShareSms', icon: 'sms',           brand: false },
].filter(a => a.key !== 'messenger' || MESSENGER_IN_PRODUCTION || isPreviewOrDev())

export const shareAppLabel = (app, lang) => app.label || t(app.labelKey, lang)

// Viber trims a message at 200 characters and the link must always survive, so the title and
// institution are cut to whatever room the fixed words and the link leave (at most 90 / 60).
export const SHARE_TEXT_MAX = 200
const TITLE_MAX = 90
const INSTITUTION_MAX = 60

export function cut(str, max) {
  const s = String(str ?? '').replace(/\s+/g, ' ').trim()
  if (s.length <= max) return s
  let out = s.slice(0, Math.max(0, max - 1))
  const last = out.charCodeAt(out.length - 1)
  if (last >= 0xD800 && last <= 0xDBFF) out = out.slice(0, -1)
  return `${out.trimEnd()}…`
}

const fill = (tpl, title, institution, link) =>
  tpl.replace('{title}', () => title).replace('{institution}', () => institution).replace('{link}', () => link)

export function shareText(item, lang) {
  const tpl = t('duyShareText', lang)
  const link = duyuruLink(item.id)
  const avail = SHARE_TEXT_MAX - fill(tpl, '', '', link).length
  const institution = cut(item.institution, Math.min(INSTITUTION_MAX, Math.floor(avail * 0.35)))
  const title = cut(item.title, Math.min(TITLE_MAX, avail - institution.length))
  return fill(tpl, title, institution, link)
}

// Telegram takes the link as its own parameter, so its text is the first line only (and, when the link sits inline, without it).
const withoutLink = (text, link) => {
  const first = text.split('\n')[0]
  return first.includes(link) ? first.split(link).join('').trimEnd() : first
}

// The per-app scheme URL for a ready message + link (pure; shared with eventShare).
export function schemeShareUrl(appKey, link, text, platformOS) {
  const enc = encodeURIComponent
  switch (appKey) {
    case 'whatsapp':  return `whatsapp://send?text=${enc(text)}`
    case 'telegram':  return `tg://msg_url?url=${enc(link)}&text=${enc(withoutLink(text, link))}`
    case 'viber':     return `viber://forward?text=${enc(text)}`
    case 'messenger': return `fb-messenger://share?link=${enc(link)}`
    case 'sms':       return `${platformOS === 'ios' ? 'sms:&body=' : 'sms:?body='}${enc(text)}`
    default:          return null
  }
}

export function shareUrl(appKey, item, lang, platformOS) {
  return schemeShareUrl(appKey, duyuruLink(item.id), shareText(item, lang), platformOS)
}

// ada://duyuru/<digits> → the announcement id, else null. Digits only, 1-15, no leading zero.
export function parseDuyuruDeepLink(url) {
  const m = /^ada:\/\/duyuru\/([1-9]\d{0,14})\/?$/.exec(String(url ?? ''))
  return m ? Number(m[1]) : null
}
