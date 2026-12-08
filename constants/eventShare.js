// Events social, part 1: the share link, the message text and the ada:// deep links for one event (pure, jest-tested).
// The shared page is getadaapp.com/etkinlik/<events.id uuid> (ada-web); ada://etkinlik/<uuid> opens it inside the app.
import { t, dateLocale } from './i18n.js'
import { SHARE_TEXT_MAX, cut, schemeShareUrl } from './duyuruShare.js'

export const EVENT_SHARE_BASE = 'https://getadaapp.com/etkinlik/'
// The web page speaks only tr and en (ada-web pickLang reads ?lang=); WhatsApp's crawler sends no Accept-Language,
// so the link carries the sharer's language: Turkish → tr, every other app language → en.
export const eventLink = (id, lang) => `${EVENT_SHARE_BASE}${id}?lang=${lang === 'Turkish' ? 'tr' : 'en'}`

const TZ = 'Europe/Nicosia'

// "12 Dec, 20:00" on the Cyprus clock in the reader's language (one helper for the share text, Planlarım and the map sheet).
// '' for an unreadable date. Falls back to the phone zone if Intl lacks the named zone.
export function eventShareDay(iso, lang) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const opts = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }
  try {
    return d.toLocaleString(dateLocale(lang), { ...opts, timeZone: TZ })
  } catch {
    return d.toLocaleString(dateLocale(lang), opts)
  }
}

const VENUE_MAX = 40
const TITLE_MAX = 90

const fill = (tpl, event, day, venue, link) =>
  tpl.replace('{event}', () => event).replace('{day}', () => day).replace('{venue}', () => venue).replace('{link}', () => link)

export function eventShareText(event, lang) {
  const tpl = t('evShareText', lang)
  const link = eventLink(event.id, lang)
  const day = eventShareDay(event.start_date, lang)
  const venueRaw = String(event.location || '').split(',')[0].trim() || String(event.organizer_name || '').trim() || 'ADA'
  const avail = SHARE_TEXT_MAX - fill(tpl, '', day, '', link).length
  const venue = cut(venueRaw, Math.min(VENUE_MAX, Math.floor(avail * 0.35)))
  const title = cut(event.title, Math.min(TITLE_MAX, avail - venue.length))
  return fill(tpl, title, day, venue, link)
}

export function eventShareUrl(appKey, event, lang, platformOS) {
  return schemeShareUrl(appKey, eventLink(event.id, lang), eventShareText(event, lang), platformOS)
}

// ada://etkinlik/<uuid> → the lower-case uuid, else null. Strict: hex only, 8-4-4-4-12, optional trailing slash.
export function parseEventDeepLink(url) {
  const m = /^ada:\/\/etkinlik\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i.exec(String(url ?? ''))
  return m ? m[1].toLowerCase() : null
}

// ada://etkinlikler (the Events list), optional trailing slash.
export const isEventsListDeepLink = url => /^ada:\/\/etkinlikler\/?$/.test(String(url ?? ''))
