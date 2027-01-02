// Yeme-İçme (eatery partners) — pure helpers behind EateryScreen / EateryPartnerScreen, in the
// petPartnerSections() mould: emptiness is decided HERE, so a screen renders what it is given and
// partner #2 is data only. Plain JS, no React, no network.
import { dateLocale, t } from './i18n.js'
import { openState } from '../utils/towingHours.js'
import { ADULT_AGE } from './profileGate.js'
import { parseKey } from '../utils/eateryBasketCore.js'

export const EATERY_BUCKET = 'eatery-images'

export const EATERY_CATEGORY_KEY = {
  fast_food:  'eateryCatFastFood',
  restaurant: 'eateryCatRestaurant',
  cafe:       'eateryCatCafe',
  bakery:     'eateryCatBakery',
  dessert:    'eateryCatDessert',
}

// towing_hours shape keys, Monday first (the existing towingDay* labels).
export const EATERY_DAYS = [
  ['mon', 'towingDayMon'], ['tue', 'towingDayTue'], ['wed', 'towingDayWed'], ['thu', 'towingDayThu'],
  ['fri', 'towingDayFri'], ['sat', 'towingDaySat'], ['sun', 'towingDaySun'],
]

// ─── Admin hours editor: form <-> the admin_set_eatery_hours payload (20261247) ──────────────────────────────
// form = { mon: { on, open, close }, … } for the 7 DAY keys. A partner with no hours starts with every day off.
export const HOURS_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
export const HOURS_DEFAULT = { open: '09:00', close: '22:00' }
export function hoursToForm(hours) {
  const h = hours && typeof hours === 'object' ? hours : {}
  const form = {}
  for (const [k] of EATERY_DAYS) {
    const w = h[k]
    form[k] = w && typeof w === 'object' ? { on: true, open: String(w.open ?? ''), close: String(w.close ?? '') } : { on: false, open: '', close: '' }
  }
  return form
}
// All 7 keys; a closed day is an explicit null.
export function formToHours(form) {
  const out = {}
  for (const [k] of EATERY_DAYS) out[k] = form?.[k]?.on ? { open: form[k].open, close: form[k].close } : null
  return out
}
export const hoursFormValid = form => EATERY_DAYS.every(([k]) => !form?.[k]?.on || (HOURS_TIME_RE.test(form[k].open) && HOURS_TIME_RE.test(form[k].close)))
export const hoursFormChanged = (form, loaded) => JSON.stringify(formToHours(form)) !== JSON.stringify(formToHours(loaded))
// Digits only, HH:MM as you type (max 4 digits).
export function formatTimeInput(raw) {
  const d = String(raw ?? '').replace(/\D/g, '').slice(0, 4)
  return d.length > 2 ? `${d.slice(0, 2)}:${d.slice(2)}` : d
}
// 'allDay' (00:00-00:00) | 'nextDay' (close <= open, crosses midnight) | null (invalid or same-day window).
export function hoursDayHint(day) {
  if (!day?.on || !HOURS_TIME_RE.test(day.open) || !HOURS_TIME_RE.test(day.close)) return null
  if (day.open === '00:00' && day.close === '00:00') return 'allDay'
  return day.close <= day.open ? 'nextDay' : null
}

// A partner behind its own dark flag stays out of a live section (CRUNCHY_EXPRESS_LIVE).
// gates = { <slug>: boolean }; a slug with no gate is visible. Shared by the list and the map.
export const eateryPartnerVisible = (row, gates) => gates?.[row?.slug] !== false

const filled = v => typeof v === 'string' && v.trim().length > 0
const https = v => (filled(v) && /^https:\/\/\S+$/.test(v.trim()) ? v.trim() : null)

// The ONLY place a partner's phone/WhatsApp is turned into a number to dial or message (calls, wa.me, orders).
// Production: the partner's own numbers; testNumber is ignored. ADA Preview: ALWAYS the test number, never the
// partner's own, and no test number = no contact at all (fail closed). A fixture partner has none either way.
// A dev server / Expo Go (isDev, not Preview) gets nothing either: a dev session must never dial a real shop.
export function eateryContactNumbers(p, { isPreview = false, testNumber = null, isDev = false } = {}) {
  if (!p || p.placeholder) return { phone: null, whatsapp: null }
  if (isPreview === true) {
    const n = filled(testNumber) ? testNumber.trim() : null
    return { phone: n, whatsapp: n }
  }
  if (isDev === true) return { phone: null, whatsapp: null }
  return { phone: filled(p.phone) ? p.phone.trim() : null, whatsapp: filled(p.whatsapp) ? p.whatsapp.trim() : null }
}

// Test taps (Preview, dev) must not count toward a real partner's contact_events once it is live.
export const eateryLogsContacts = ({ isPreview = false, isDev = false } = {}) => isPreview !== true && isDev !== true

// One entry per contact button that has something behind it; an empty field yields no entry.
// action is the contact_events action ('call' | 'whatsapp' | 'website' | 'maps'). nums = eateryContactNumbers(...).
export function eateryContacts(p, nums) {
  const out = []
  const phone = filled(nums?.phone) ? nums.phone.replace(/[^\d+]/g, '') : ''
  if (phone.length > 3) out.push({ action: 'call', url: `tel:${phone}`, value: nums.phone.trim() })
  const wa = filled(nums?.whatsapp) ? nums.whatsapp.replace(/\D/g, '') : ''
  if (wa.length > 3) out.push({ action: 'whatsapp', url: `https://wa.me/${wa}`, value: nums.whatsapp.trim() })
  const site = https(p?.website_url)
  if (site) out.push({ action: 'website', url: site, value: null })
  const maps = https(p?.maps_url)
  if (maps) out.push({ action: 'maps', url: maps, value: null })
  return out
}

export const eateryMenuUrl = p => https(p?.menu_url)

// photoPath: the stored file (null = none); photoPlaceholder: Preview fixture only, a labelled frame instead of a file.
const withDishPhoto = i => ({
  ...i,
  photoPath: filled(i.photo_path) ? i.photo_path : null,
  photoPlaceholder: i.photo_placeholder === true,
  aspect: i.photo_width > 0 && i.photo_height > 0 ? i.photo_width / i.photo_height : null,
})

// Available items grouped by section, in section_order then sort_order (id breaks ties).
// adultOk: may this viewer see 18+ items (eatery_menu_items.adult_only, 20261157)? Default false: an 18+ item is shown only
// when the caller says so (eateryAdultItemsOk). EateryScreen COLS always selects the column (check-required-columns gates it).
export function eateryMenuSections(p, { adultOk = false } = {}) {
  const items = (p?.eatery_menu_items || []).filter(i => i && i.is_available !== false && filled(i.name) && (adultOk || i.adult_only !== true))
  const by = new Map()
  for (const i of items) {
    if (!by.has(i.section)) by.set(i.section, { title: i.section, order: i.section_order ?? 0, items: [] })
    const g = by.get(i.section)
    g.order = Math.min(g.order, i.section_order ?? 0)
    g.items.push(i)
  }
  const cmp = (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || (a.id ?? 0) - (b.id ?? 0)
  return [...by.values()]
    .sort((a, b) => a.order - b.order)   // Array.sort is stable: ties keep first-seen (DB) order, never alphabetised
    .map(g => ({ title: g.title, items: g.items.sort(cmp).map(withDishPhoto) }))
}

// Photos of one kind ('gallery' | 'menu'), in order. path null = a placeholder slot (no file yet).
export function eateryPhotos(p, kind) {
  return (p?.eatery_photos || [])
    .filter(x => x && x.kind === kind)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || (a.id ?? 0) - (b.id ?? 0))
    .map(x => ({
      key: String(x.id),
      path: filled(x.storage_path) ? x.storage_path : null,
      aspect: x.width > 0 && x.height > 0 ? x.width / x.height : null,
    }))
}

// ─── Opening hours (20261247-49): the Cyprus clock, the open-now state, the week ───────────────────────────
// ONE rule shared with the server and pinned by __tests__/fixtures/eatery-hours-cases.json: a day window opens at `open` and
// closes at `close`; close <= open crosses midnight (the tail belongs to the day it STARTED); 00:00-00:00 is open all day.
// `closed_on` (a Cyprus date) closes the window that STARTS that day, its after-midnight tail included; yesterday's tail
// still running in the early hours of that date stays open. No hours (null / not an object) = no claim: null, never "closed".
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/
const hhmmMin = v => { const m = typeof v === 'string' ? HHMM.exec(v) : null; return m ? Number(m[1]) * 60 + Number(m[2]) : null }
const lastSundayUtc = (year, month) => {   // 01:00 UTC on the last Sunday of a 0-based month (the EU switch instant)
  const d = new Date(Date.UTC(year, month + 1, 0, 1))
  return d.getTime() - d.getUTCDay() * 86400000
}
const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

// { day: 'mon'|…, minutes: 0..1439, date: 'YYYY-MM-DD' } in Europe/Nicosia. A stripped ICU build (Intl throws or answers garbage)
// falls back to the EU summer-time rule, NOT a fixed +03:00: summer UTC+3 from the last Sunday of March 01:00 UTC to the last
// Sunday of October 01:00 UTC, otherwise UTC+2 (the server's Europe/Nicosia agrees with that rule).
export function eateryCyprusNow(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Nicosia', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(now)
    const get = ty => parts.find(x => x.type === ty)?.value
    const wd = (get('weekday') || '').toLowerCase().slice(0, 3)
    const h = Number(get('hour')), m = Number(get('minute'))
    const date = `${get('year')}-${get('month')}-${get('day')}`
    if (DAY_KEYS.includes(wd) && Number.isFinite(h) && Number.isFinite(m) && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return { day: wd, minutes: (h % 24) * 60 + m, date }
    }
  } catch { /* falls through to the EU rule */ }
  const ms = now.getTime()
  const y = now.getUTCFullYear()
  const summer = ms >= lastSundayUtc(y, 2) && ms < lastSundayUtc(y, 9)
  const t2 = new Date(ms + (summer ? 3 : 2) * 3600 * 1000)
  return { day: DAY_KEYS[t2.getUTCDay()], minutes: t2.getUTCHours() * 60 + t2.getUTCMinutes(), date: t2.toISOString().slice(0, 10) }
}

const fmtMin = mins => `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`
const winOf = w => {
  if (!w || typeof w !== 'object') return null
  const open = hhmmMin(w.open), close = hhmmMin(w.close)
  return open == null || close == null ? null : { open, close }
}
const isAllDay = w => w?.open === '00:00' && w?.close === '00:00'
const dateOnly = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null)

// null = no claim. Else { state: 'open', until, allDay } | { state: 'opens', at, days, day, oneOff } | { state: 'closed', oneOff }.
// days = 0 (later today) .. 7; `day` is the opening day's key. oneOff = today is the closed_on date. The next opening skips the closure date.
export function eateryOpenState(p, now = new Date()) {
  const hours = p?.opening_hours
  if (!hours || typeof hours !== 'object') return null
  const local = eateryCyprusNow(now)
  const closedOn = dateOnly(p.closed_on)
  const oneOff = closedOn != null && closedOn === local.date
  let masked = hours
  if (oneOff) masked = { ...hours, [local.day]: null }
  else if (closedOn != null && closedOn === addDays(local.date, -1)) masked = { ...hours, [DAY_KEYS[(DAY_KEYS.indexOf(local.day) + 6) % 7]]: null }
  const st = openState({ opening_hours: masked }, now, eateryCyprusNow)
  if (st.state === 'open') return { state: 'open', until: st.until, allDay: !oneOff && isAllDay(hours[local.day]) }
  for (let i = 0; i <= 7; i++) {
    if (closedOn != null && addDays(local.date, i) === closedOn) continue
    const day = DAY_KEYS[(DAY_KEYS.indexOf(local.day) + i) % 7]
    const w = winOf(hours[day])
    if (w && (i > 0 || w.open > local.minutes)) return { state: 'opens', at: fmtMin(w.open), days: i, day, ...(oneOff ? { oneOff } : null) }
  }
  return { state: 'closed', ...(oneOff ? { oneOff } : null) }
}

// Seven rows, Monday first; text null = closed that day. null when the partner gave no hours. `today` = the Cyprus day;
// `oneOff` = today and closed by closed_on (the row shows the normal hours struck through). A 00:00-00:00 day reads "24 saat açık".
export function eateryWeek(p, lang, now = new Date()) {
  const h = p?.opening_hours
  if (!h || typeof h !== 'object') return null
  const local = eateryCyprusNow(now)
  const closedOn = dateOnly(p.closed_on)
  return EATERY_DAYS.map(([day, labelKey]) => {
    const w = h[day]
    const hasText = w && typeof w === 'object' && w.open && w.close
    const text = !hasText ? null : isAllDay(w) ? t('eateryAllDayRow', lang) : `${w.open} – ${w.close}`
    const today = day === local.day
    return { day, labelKey, text, today, oneOff: today && closedOn != null && closedOn === local.date }
  })
}

// Price in the reader's language and the row's currency. A stripped ICU build falls back to plain text.
export function formatPrice(price, currency, lang) {
  if (price == null || price === '' || !Number.isFinite(Number(price))) return ''
  const n = Number(price)
  try {
    return new Intl.NumberFormat(dateLocale(lang), { style: 'currency', currency: currency || 'TRY' }).format(n)
  } catch {
    return `${n.toFixed(2)} ${currency || ''}`.trim()
  }
}

// "when it opens next" without a leading "Kapalı · " (the one-off closure and the basket line build on it); null when nothing opens.
export function eateryReopenText(st, lang) {
  if (st?.state !== 'opens') return null
  const time = () => st.at
  if (st.days === 0) return t('eateryReopensToday', lang).replace('{time}', time)
  if (st.days === 1) return t('eateryReopensTomorrow', lang).replace('{time}', time)
  const dayKey = EATERY_DAYS.find(([k]) => k === st.day)?.[1]
  return t('eateryReopensOnDay', lang).replace('{day}', () => t(dayKey, lang)).replace('{time}', time)
}

// The open-now line for a card / header: { text, tone: 'ok' | 'neutral' | 'warn' }, or null when the partner gave no hours
// (an absent line says nothing; a guessed "closed" would be a claim). Suffix-free wording ("Açılış 11:00", never "11:00'de").
// A later-day opening names the day: a bare "Açılış 09:00" reads as later today, which for a restaurant is a wasted trip.
export function eateryOpenStatus(p, lang, now = new Date()) {
  const st = eateryOpenState(p, now)
  if (!st) return null
  if (st.state === 'open') {
    return { text: st.allDay ? t('eateryOpenAllDay', lang) : t('eateryOpenUntil', lang).replace('{time}', () => st.until), tone: 'ok' }
  }
  const next = eateryReopenText(st, lang)
  if (st.oneOff) return { text: next ? `${t('eateryClosedOneOff', lang)} · ${next}` : t('eateryClosedOneOff', lang), tone: 'warn' }
  if (st.state === 'opens') {
    const key = st.days === 0 ? 'eateryOpensToday' : st.days === 1 ? 'eateryOpensTomorrow' : 'eateryOpensOnDay'
    const dayKey = EATERY_DAYS.find(([k]) => k === st.day)?.[1]
    return { text: t(key, lang).replace('{day}', () => t(dayKey, lang)).replace('{time}', () => st.at), tone: 'neutral' }
  }
  return { text: t('towingClosedToday', lang), tone: 'warn' }
}

// ─── Order via WhatsApp (pure; the basket itself lives in utils/eateryBasket.js) ───────────────
// A dish can be ordered when it has a real price and is on today's menu; a priced-nothing dish has no control.
export const eateryOrderable = i => !!i && i.is_available !== false && i.price != null && i.price !== '' && Number.isFinite(Number(i.price))
export const ORDER_NOTE_MAX = 200

// The basket exists only for a partner that takes WhatsApp orders. Fail closed: a row without order_method (an older
// column list, a fixture) or any other value (e.g. 'phone') is not a basket partner. Always combined with a number.
export const eateryOrdersByWhatsapp = p => p?.order_method === 'whatsapp'

// Closed right now AND takes WhatsApp orders: the basket cannot send (the server refuses with eatery_closed too, 20261249).
// ONLY WhatsApp partners are blocked (Berke): phone and website partners show the status, their Call / Listem / site buttons keep working.
// No hours = no claim = orderable.
export function eateryOrderClosed(p, now = new Date()) {
  if (!eateryOrdersByWhatsapp(p)) return false
  const st = eateryOpenState(p, now)
  return !!st && st.state !== 'open'
}

// Which "my list" a partner offers: 'whatsapp' (the basket that sends an order), 'phone' (a list read out on the call: no send, no
// server) or null (none). Fail closed on any other order_method. nums = eateryContactNumbers(...): a fixture partner has none, so none.
export function eateryListMode(p, nums) {
  if (eateryOrdersByWhatsapp(p)) return eateryOrderDigits(nums?.whatsapp) ? 'whatsapp' : null
  if (p?.order_method === 'phone') return eateryContacts(p, nums).some(c => c.action === 'call') ? 'phone' : null
  if (eateryOrdersOnWebsite(p)) return 'website'   // the basket hands off to the partner's site (eaterySiteCartUrl)
  return null
}

// Website partners (20261157): the ADA basket hands off to the partner's own site, opened in the in-app browser, as
// ?cart=<their id>:<qty>,... (20261159 partner_item_id; Berke 2026-11-02). Every outbound link carries ADA's UTM tags so the
// partner can count us too. Only cart + utm_* are ever added: a partner's site may give ?partner= / ?venue= / ?table= a meaning
// of its own.
export const EATERY_UTM = 'utm_source=ada&utm_medium=app&utm_campaign=yeme-icme'
export const eateryOrdersOnWebsite = p => p?.order_method === 'website' && !!https(p?.website_url)
const PARTNER_ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/
function siteUrl(p, query) {
  if (!eateryOrdersOnWebsite(p)) return null
  const site = https(p.website_url)
  const hash = site.indexOf('#')
  const base = (hash < 0 ? site : site.slice(0, hash)).replace(/^(https:\/\/[^/?]+)(?=\?|$)/, '$1/')   // bare host -> host/
  const frag = hash < 0 ? '' : site.slice(hash)
  return base + (base.includes('?') ? '&' : '?') + query + frag
}
export const eaterySiteOrderUrl = p => siteUrl(p, EATERY_UTM)
// The site's host for the order button ("Sipariş ver — example.com"); null when there is no site.
export const eaterySiteHost = p => (eateryOrdersOnWebsite(p) ? https(p.website_url).replace(/^https:\/\/(www\.)?/, '').split(/[/?#]/)[0] : null)
// lines = basketLines(...) built from the VISIBLE menu (eateryMenuSections already drops 18+ items for a minor), so an item
// the viewer cannot see can never be sent. Lines without a valid partner id are skipped; quantities of one id are summed.
export function eaterySiteCartLines(lines) {
  const by = new Map()
  for (const l of lines || []) {
    const id = l?.item?.partner_item_id
    if (typeof id !== 'string' || !PARTNER_ITEM_ID.test(id) || !(l.qty > 0)) continue
    const e = by.get(id) || { id, qty: 0, itemId: l.id }   // itemId: our eatery_menu_items.id, for the tap log
    e.qty += Math.floor(l.qty)
    by.set(id, e)
  }
  return [...by.values()]
}
export function eaterySiteCartUrl(p, lines) {
  const cart = eaterySiteCartLines(lines)
  if (!cart.length) return eaterySiteOrderUrl(p)
  return siteUrl(p, 'cart=' + cart.map(c => `${c.id}:${c.qty}`).join(',') + '&' + EATERY_UTM)
}

// The partner's own colour for the order-on-site button, or null (= ADA primary) when it is missing, malformed or too light
// for white text (WCAG AA 4.5:1).
export function eateryBrandInk(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return null
  const lin = c => { const v = parseInt(hex.slice(c, c + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
  const L = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5)
  return 1.05 / (L + 0.05) >= 4.5 ? hex : null
}

// wa.me wants digits only (country code first). Same rule as eateryContacts(); null when too short to dial.
export const eateryOrderDigits = wa => {
  const d = filled(wa) ? wa.replace(/\D/g, '') : ''
  return d.length > 3 ? d : null
}

// "1.240,00 TL": the order message is always Turkish, so the format is fixed here instead of leaning on
// Intl('tr-TR'), which a stripped ICU build would turn into something else. Integer cents: no float drift.
export function formatTl(amount) {
  const cents = Math.round(Number(amount) * 100)
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  const lira = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${sign}${lira},${String(abs % 100).padStart(2, '0')} TL`
}

// ─── Per-dish options ("Malzeme çıkar" / "Ekstra ekle"; eatery_item_options, 20261134) ───
// A dish's visible options: available, and either a removal or an extra with a price (0 = free, shown without a price; price NULL = hidden). A row fetched
// without the embed has none, and then nothing about the dish changes.
export function eateryItemOptions(item) {
  const list = Array.isArray(item?.eatery_item_options) ? item.eatery_item_options : []
  return list
    .filter(o => o && Number.isFinite(Number(o.id)) && o.is_available !== false &&
      (o.kind === 'remove' || (o.kind === 'extra' && o.price != null && o.price !== '' && Number.isFinite(Number(o.price)) && Number(o.price) >= 0)))
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || Number(a.id) - Number(b.id))
}

// An extra that costs nothing (Bidda's domates / maydanoz): the sheet shows it as a tick, never a stepper, so its quantity is 0 or 1.
export const isFreeExtra = opt => opt?.kind === 'extra' && opt.price != null && opt.price !== '' && Number(opt.price) === 0

// What the customer reads: their language's label, else English, else the Turkish text the restaurant reads.
export function eateryOptionLabel(opt, lang) {
  const l = opt?.label_i18n
  const pick = v => (filled(v) ? v.trim() : null)
  return pick(l?.[lang]) || pick(l?.English) || pick(opt?.message_tr) || ''
}

const sortedByOrder = (a, b) => (a.opt.sort_order ?? 0) - (b.opt.sort_order ?? 0) || Number(a.opt.id) - Number(b.opt.id)

// The ONE Turkish detail text, the same the server stores (create_eatery_order, 20261134): removals first as the restaurant's
// removed form, then extras "+ekstra x" / "+2 ekstra x", all in (sort_order, id) order, joined with ", ".
// bareFree (the phone list on screen only, never a stored or compared text): a free add reads "+maydanoz", not "+ekstra maydanoz".
export function optionDetail(removals, extras, bareFree = false) {
  return [
    ...[...removals].sort((a, b) => sortedByOrder({ opt: a }, { opt: b })).map(o => o.message_tr),
    ...[...extras].sort((a, b) => sortedByOrder(a, b)).map(({ opt, qty }) => (bareFree && isFreeExtra(opt) ? `+${opt.message_tr}` : qty > 1 ? `+${qty} ekstra ${opt.message_tr}` : `+ekstra ${opt.message_tr}`)),
  ].join(', ')
}

// item + chosen opts [{ id, qty }] -> { ok, unit, removals: [opt], extras: [{ opt, qty }], detail }. ok is false when an id is no
// longer a visible option of the dish (the menu changed under a line) or a quantity is out of range; then unit is the base price.
export function resolveLineOptions(item, opts) {
  const base = Number(item?.price)
  const list = opts || []
  const known = new Map(eateryItemOptions(item).map(o => [Number(o.id), o]))
  const removals = [], extras = []
  let extraCents = 0, ok = true
  for (const o of list) {
    const opt = known.get(Number(o.id))
    const qty = Number(o.qty)
    if (!opt || !Number.isInteger(qty) || qty < 1) { ok = false; continue }
    if (opt.kind === 'remove') {
      if (qty !== 1) { ok = false; continue }
      removals.push(opt)
    } else {
      if (qty > (Number(opt.max_qty) || 1)) { ok = false; continue }
      extras.push({ opt, qty })
      extraCents += Math.round(Number(opt.price) * 100) * qty
    }
  }
  if (!ok) return { ok: false, unit: base, removals: [], extras: [], detail: '' }
  removals.sort((x, y) => sortedByOrder({ opt: x }, { opt: y }))
  extras.sort(sortedByOrder)
  return { ok: true, unit: (Math.round(base * 100) + extraCents) / 100, removals, extras, detail: optionDetail(removals, extras) }
}

// The basket's lines for the orderable dishes of a partner, in menu order (a dish's own lines in basket order):
// [{ key, id, item, name, qty, price (unit, extras included), photoPath, opts, removals, extras, detail, stale }].
// A key whose dish is no longer on the menu is skipped (as before); a key whose options no longer resolve stays, stale.
export function basketLines(items, basket) {
  const byId = new Map((items || []).map(i => [String(i.id), i]))
  const per = new Map()
  for (const key of Object.keys(basket || {})) {
    const qty = basket[key]
    if (!(qty > 0)) continue
    const { itemId, opts } = parseKey(key)
    const item = byId.get(itemId)
    if (!item) continue
    const r = resolveLineOptions(item, opts)
    const line = { key, id: item.id, item, name: item.name, qty, price: r.unit, photoPath: item.photoPath, opts, removals: r.removals, extras: r.extras, detail: r.detail, stale: !r.ok }
    if (!per.has(itemId)) per.set(itemId, [])
    per.get(itemId).push(line)
  }
  return (items || []).flatMap(i => per.get(String(i.id)) || [])
}

export const orderTotal = lines => lines.reduce((sum, l) => sum + Math.round(l.qty * Number(l.price) * 100), 0) / 100

// ─── Server-recorded order (create_eatery_order, 20261125) ───
// The app asks the server to record the order FIRST; the WhatsApp text is built from what the server answered
// (names, quantities, DATABASE prices) and ends with a code the partner can verify at getadaapp.com/o/<code>.
const ORDER_CODE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/
export function orderCodeLine(code) {
  const c = typeof code === 'string' ? code.trim().toUpperCase() : ''
  if (!ORDER_CODE.test(c)) return ''
  return `ADA Sipariş No: ${c.slice(0, 4)}-${c.slice(4)} · Doğrula: getadaapp.com/o/${c}`
}

// The server's lines in the shape buildOrderMessage reads: [{ id, name, qty, price, detail }] (detail '' on a plain line).
export const serverOrderLines = res => (Array.isArray(res?.lines) ? res.lines : [])
  .map(l => ({ id: l.item_id, name: l.name, qty: Number(l.qty), price: Number(l.unit_price), detail: typeof l.detail === 'string' ? l.detail.trim() : '' }))

const cents = n => Math.round(Number(n) * 100)

// True when the server's answer is not exactly the basket the person saw: a line missing or extra, a different
// quantity, a different unit price, a different option detail, or a different total. The server keeps the input order, so the
// comparison is POSITIONAL (two lines of one dish, with different options, share an item id). A malformed answer counts as a
// mismatch. Then NOTHING is sent.
export function orderMismatch(basketLines, res) {
  if (!res || !Array.isArray(res.lines) || res.lines.length === 0 || !Number.isFinite(Number(res.total))) return true
  const srv = serverOrderLines(res)
  if (srv.length !== basketLines.length) return true
  for (let i = 0; i < basketLines.length; i++) {
    const b = basketLines[i], m = srv[i]
    if (String(m.id) !== String(b.id) || m.qty !== Number(b.qty) || cents(m.price) !== cents(b.price) || m.detail !== (typeof b.detail === 'string' ? b.detail.trim() : '')) return true
  }
  return cents(res.total) !== cents(orderTotal(basketLines))
}

// null = the server's answer may be sent; else 'prices' (not the basket the person saw) or 'generic' (no valid code: a message
// ADA cannot verify is never sent).
export function orderCheck(basketLines, res) {
  if (orderMismatch(basketLines, res)) return 'prices'
  return orderCodeLine(res.code) ? null : 'generic'
}

// 18+ ordering (adult_only partners). Age by the calendar date in Europe/Nicosia WITH summer time (UTC+2 / UTC+3), dob 'YYYY-MM-DD'.
// A missing or malformed dob is NOT an adult. ADULT_AGE is the one shared constant (constants/profileGate.js).
// The date is built from formatToParts, not the formatted string: an engine's en-CA pattern is not guaranteed to be YYYY-MM-DD.
// An engine without the time zone falls back to fixed UTC+3 (the old rule). The server gate still uses Europe/Istanbul (20261193),
// so in winter between 23:00 and midnight the app is the stricter of the two, never the looser.
let nicosiaFmt = null
export function nicosiaDate(now = new Date()) {
  try {
    nicosiaFmt = nicosiaFmt || new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Nicosia', year: 'numeric', month: '2-digit', day: '2-digit' })
    const p = Object.fromEntries(nicosiaFmt.formatToParts(now).map(x => [x.type, x.value]))
    const d = `${p.year}-${p.month}-${p.day}`
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d
  } catch { /* falls through to the fixed offset */ }
  return new Date(now.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10)
}
export function isAdultForOrder(dob, now = new Date()) {
  if (typeof dob !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return false
  const today = nicosiaDate(now)
  return dob <= `${Number(today.slice(0, 4)) - ADULT_AGE}${today.slice(4)}`
}

// null = may order; else why not: 'guest' | 'no_dob' | 'under_18'. Only an adult_only partner gates.
// 18+ menu items (Berke, 2026-11-02): adults only. Guests, accounts without a birth date and under-18s do not see them.
export const eateryAdultItemsOk = ({ guest, dob, now }) => orderAgeGate({ adultOnly: true, guest, dob, now }) == null

export function orderAgeGate({ adultOnly, guest, dob, now }) {
  if (adultOnly !== true) return null
  if (guest) return 'guest'
  if (!dob) return 'no_dob'
  return isAdultForOrder(dob, now) ? null : 'under_18'
}

// PostgREST error -> what the sheet says: 'rate' | 'account' | 'adult' | 'items' | 'closed' | 'generic' (network, anything unknown).
export function orderErrorKind(err) {
  const m = typeof err?.message === 'string' ? err.message : ''
  if (m === 'rate_limited') return 'rate'
  if (m === 'order_requires_account') return 'account'
  if (m === 'adult_only') return 'adult'
  if (m === 'eatery_closed') return 'closed'
  if (m === 'prices_changed') return 'prices'
  if (m === 'item_unavailable' || m === 'invalid_items' || m === 'mixed_currency' || m === 'option_unavailable') return 'items'
  return 'generic'
}

// Automatic path: 'lost' = no answer came back (network, or an error place_eatery_order did not raise itself), so the order may
// have landed. Its own refusals are P0001 (20261321): an answer, with the usual text. NOT_SENT (utils/sendAs.js): nothing left the phone.
export const NOT_SENT = 'not_sent'
export function autoErrorKind(err) {
  const kind = orderErrorKind(err)
  return kind === 'generic' && err?.code !== 'P0001' && err?.code !== NOT_SENT ? 'lost' : kind
}

// The ONLY arguments create_eatery_order receives: ids and quantities (and, for a line with options, their ids and quantities),
// plus p_mode = the order TYPE alone, 'pickup' | 'delivery' (20261193; Berke 2026-11-12), so the restaurant can show the right status.
// Anything else as mode (an address object, a typo) sends no p_mode at all. Delivery details (address, phone, location) travel in the
// WhatsApp text alone and never reach the server; a test pins this shape and the call site. A plain line is exactly { item_id, qty }.
export const orderMode = d => (d?.mode === 'pickup' || d?.mode === 'delivery' ? d.mode : null)
export const orderRpcArgs = (partnerId, lines, mode = null) => ({
  p_partner: partnerId,
  p_items: lines.map(l => (Array.isArray(l.opts) && l.opts.length > 0
    ? { item_id: l.id, qty: l.qty, opts: l.opts.map(o => ({ id: o.id, qty: o.qty })) }
    : { item_id: l.id, qty: l.qty })),
  ...(mode === 'pickup' || mode === 'delivery' ? { p_mode: mode } : null),
})

// ─── Automatic WhatsApp orders (20261321): signed-in customers of a partner with auto_order_enabled. place_eatery_order gets the
// contact details too (kept server-side for at most 2 hours); create_eatery_order above NEVER does. ───
// What the person saw, in cents-exact numbers: the server refuses the order (prices_changed) if its own prices differ.
export const orderExpected = lines => ({
  total: orderTotal(lines),
  lines: lines.map(l => ({ item_id: l.id, qty: l.qty, unit_price: Math.round(Number(l.price) * 100) / 100 })),
})
// The server refuses control characters and over-long text, so both are removed here (and no half emoji is left by the cut).
const wireText = (v, max) => oneLine(typeof v === 'string' ? v.replace(/\s/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '') : '', max).replace(/[\uD800-\uDBFF]$/, '')
const wireDelivery = d => {
  const { lat, lng } = d.coords || {}
  const pin = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
  return {
    kind: addressKind(d.kind),
    name: wireText(d.name, ADDRESS_NAME_MAX),
    street: wireText(d.street, ADDRESS_FIELD_MAX),
    building: wireText(d.building, ADDRESS_FIELD_MAX),
    district: wireText(d.district, ADDRESS_FIELD_MAX),
    floor: wireText(d.floor, ADDRESS_UNIT_MAX),
    flat: wireText(d.flat, ADDRESS_UNIT_MAX),
    directions: wireText(d.directions, ADDRESS_DIRECTIONS_MAX),
    call_phone: '',   // the address's courier number stays on the phone: the privacy text lists only the number typed at sending
    ...(pin ? { lat, lng } : null),
  }
}
export const placeOrderArgs = (partnerId, lines, mode, requestId, expected, contact) => {
  const { phone, note: typed, delivery } = contact || {}
  const note = wireText(typed, ORDER_NOTE_MAX)
  return {
    p_partner: partnerId,
    p_items: orderRpcArgs(partnerId, lines).p_items,
    p_mode: mode,
    p_request_id: requestId,
    p_expected: expected,
    p_contact: {
      phone,
      ...(note ? { note } : null),
      ...(mode === 'delivery' && delivery ? { delivery: wireDelivery(delivery) } : null),
    },
  }
}

// What an automatic order's status row says and offers, from the send state and the time since the order was created.
export const AUTO_SEND_SLOW_MS = 60000       // not accepted yet -> offer WhatsApp
export const AUTO_SEND_CALL_MS = 120000      // not delivered -> call first
export const AUTO_SEND_CONFIRM_MS = 300000   // not confirmed -> call
export const AUTO_POLL_MS = 5000
const orderAge = (o, nowMs) => { const a = nowMs - Date.parse(o?.created_at); return a > 0 ? a : 0 }
// -> null (not automatic, or cancelled) | { phase: 'sending'|'reached'|'confirmed'|'fallback', offerSend, call: null|'not_delivered'|'not_confirmed' }
export const autoSendView = (order, nowMs) => {
  const state = order?.send_state
  if (state == null || orderStatusOf(order) === 'cancelled') return null
  if (order.confirmed_at || orderStatusOf(order) !== 'sent') return { phase: 'confirmed', offerSend: false, call: null }
  const open = order.status_open !== false
  const age = orderAge(order, nowMs)
  if (order.delivered_at || state === 'delivered' || state === 'read') return { phase: 'reached', offerSend: false, call: open && age >= AUTO_SEND_CONFIRM_MS ? 'not_confirmed' : null }
  if (state === 'failed' || state === 'fallback' || state === 'expired') return { phase: 'fallback', offerSend: open, call: null }
  return {
    phase: 'sending',
    offerSend: open && age >= AUTO_SEND_SLOW_MS && (state === 'sending' || state === 'unknown'),
    call: open && age >= AUTO_SEND_CALL_MS ? 'not_delivered' : null,
  }
}
// 'unconfirmed_open' normally goes to WhatsApp (a deliberate second order). Only after a lost answer is that unconfirmed order
// probably this same one: then nothing is sent and WhatsApp is not opened.
export const autoOrderBlocked = (own, data, lost) => !!own && !!lost && data?.auto === false && data.reason === 'unconfirmed_open'
// A newer server (20261335) creates nothing for that second order (code null), so the app places the plain WhatsApp order itself.
// An older one (20261321) has already created it and answers with its code.
export const autoOrderUnplaced = (own, data) => !!own && data?.auto === false && data.reason === 'unconfirmed_open' && !data.code
// Sepetim's call button under the 'waiting' message: that text alone would be a dead end. 'lost' has its own way on (tap again).
// Keyed to the message on screen, so it never sits under another one; gone while the keyboard is open.
export const orderCallOffered = (msgKey, canCall, keyboardOpen) => msgKey === 'eateryAutoWaiting' && canCall === true && !keyboardOpen
// 'opened' = the person was handed to WhatsApp; whether they pressed send is unknown, so it is neither sent nor failed.
export const autoCardPhase = (view, copy) => (copy?.whatsappOpenedAt && view.phase !== 'reached' && view.phase !== 'confirmed' ? 'opened' : view.phase)
const AUTO_CALL_KEY = {
  not_delivered: ['eateryAutoCallFirst', 'eateryAutoCallFirstNoCall'],
  not_confirmed: ['eateryAutoCallConfirm', 'eateryAutoCallConfirmNoCall'],
}
// The line under the card's title. A text that asks for a tap is used only where that button is shown.
export const autoBodyKey = (view, { phase, canSend, canCall }) => {
  if (phase === 'opened') return 'eateryAutoWaOpenedBody'
  if (view.offerSend && !canSend) return canCall ? 'eateryAutoNoCopy' : 'eateryAutoNoCopyNoCall'
  if (view.call) return AUTO_CALL_KEY[view.call][canCall ? 0 : 1]
  if (phase === 'fallback') return canSend ? 'eateryAutoFallbackBody' : 'eateryAutoFailedBody'
  if (view.offerSend) return 'eateryAutoSlow'
  return phase === 'reached' ? 'eateryAutoReachedNext' : null
}
export const autoFastPoll = (order, nowMs) => {
  const phase = autoSendView(order, nowMs)?.phase
  return (phase === 'sending' || phase === 'reached') && orderAge(order, nowMs) < AUTO_SEND_CONFIRM_MS
}

// ─── Order status from the restaurant (20261193/94) ───
// Same rule as the verify page (worker/index.js statusModel): a card shows only where status is in use — a TEST order, a restaurant
// that has it switched on, or an order that has already moved past 'sent'.
export const ORDER_STATUSES = ['sent', 'received', 'preparing', 'on_the_way', 'ready', 'cancelled']
export const ORDER_CANCEL_REASONS = ['closed', 'busy', 'item_out', 'no_delivery_there', 'unreachable', 'other']
export const ORDER_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/
export const ORDER_POLL_MS = 30000
const orderStatusOf = o => (ORDER_STATUSES.includes(o?.order_status) ? o.order_status : 'sent')
export const orderTimelineShown = o => !!o && (o.is_test === true || o.status_enabled === true || orderStatusOf(o) !== 'sent')
// An automatic order always has a card: how the sending went.
export const orderStatusShown = o => orderTimelineShown(o) || (!!o && o.send_state != null)
// Still worth polling: shown, and the restaurant can still move it (under 12 h, not final; the server decides status_open).
export const orderStatusLive = o => orderStatusShown(o) && o.status_open === true
// Poll only while the list is on screen, the app is in front and at least one shown order can still move.
export const shouldPollOrders = ({ active, appActive, orders }) => active === true && appActive === true && Array.isArray(orders) && orders.some(orderStatusLive)
// Status pushes already reach THIS phone (20261194 falls back to a signed-in customer's profile token): not a guest, notifications
// allowed, and the profile's push_token is the token this phone registered.
export const orderPushCovered = ({ guest, permGranted, profileToken, deviceToken }) =>
  guest === false && permGranted === true && typeof deviceToken === 'string' && deviceToken.length > 0 && profileToken === deviceToken
// The card's notify area: 'none' (the order can no longer move) | 'on' ("we'll let you know") | 'button' ("Durum değişince haber ver").
export const orderNotifyView = (order, covered) => (order?.status_open !== true ? 'none' : order.notify_set === true || covered === true ? 'on' : 'button')
export const formatOrderCode = c => (typeof c === 'string' && ORDER_CODE_RE.test(c) ? `${c.slice(0, 4)}-${c.slice(4)}` : '')
// A push's data.code -> the code, or null (the push carries { screen: 'eatery_order', code }, 20261194).
export const orderPushCode = data => (data?.screen === 'eatery_order' && typeof data.code === 'string' && ORDER_CODE_RE.test(data.code) ? data.code : null)
// The timeline, as the verify page draws it: sent -> received -> preparing -> on_the_way (delivery) | ready (pickup) | 'either' (an
// order from an older app, type unknown, not yet at the last step). A cancelled order is no timeline: { cancelled, reason }.
// Times: the server keeps only the latest change (status_at), so the current step shows it and 'sent' shows created_at.
// -> { cancelled: true, reason, at } | { cancelled: false, steps: [{ key, done, current, at }] }
export function orderTimeline(o) {
  const st = orderStatusOf(o)
  if (st === 'cancelled') return { cancelled: true, reason: ORDER_CANCEL_REASONS.includes(o.cancel_reason) ? o.cancel_reason : 'other', at: o.status_at || null }
  const last = o?.fulfilment === 'delivery' ? 'on_the_way' : o?.fulfilment === 'pickup' ? 'ready'
    : st === 'on_the_way' || st === 'ready' ? st : 'either'
  const rank = { sent: 0, received: 1, preparing: 2, on_the_way: 3, ready: 3 }[st]
  return {
    cancelled: false,
    steps: ['sent', 'received', 'preparing', last].map((key, i) => ({
      key, done: i <= rank, current: i === rank,
      at: i === 0 ? o.created_at || null : i === rank ? o.status_at || null : null,
    })),
  }
}

// ─── Delivery choice (Sepetim) ───
export const ADDRESS_FIELD_MAX = 100
// Invisible / direction-control characters, and all whitespace (newlines included) collapsed to single spaces: free text
// the customer types (address fields, note) can never forge a line of the message or hide inside an empty-looking field.
const INVISIBLE = /[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\u034F\u115F\u1160\u17B4\u17B5\u3164\uFFA0\uFEFF]/g
export const oneLine = (v, max) => (typeof v === 'string' ? v.replace(INVISIBLE, '').replace(/[\s\u0085]+/g, ' ').trim().slice(0, max).trim() : '')
export const sanitizeAddressField = (v) => oneLine(v, ADDRESS_FIELD_MAX)

// ─── Courier phone (optional, per address). Stored as canonical digits "+905331234567" / "+903921234567"; shown (editor and message) as
// "+90 533 123 45 67" / "+90 392 123 45 67". Only a TRNC-reachable number: a Turkish mobile (5xx) or a TRNC landline (392).
// Input (Persian / Arabic-Indic digits included): "+90 …", "0090 …", "0 …" or bare national digits; spaces, dashes, dots and parentheses are ignored. Never throws.
export const PHONE_INPUT_MAX = 32
export function normalizePhone(input) {
  if (input == null || input === '') return { ok: true, value: null }
  if (typeof input !== 'string') return { ok: false }
  const raw = input.replace(INVISIBLE, '').replace(/[\u0660-\u0669\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) & 0xF))   // fa / ar keyboards type their own digits
  if (raw.length > 40) return { ok: false }
  const s = raw.replace(/[\s\u0085\-.()]/g, '')
  if (!s) return { ok: true, value: null }
  if (!/^\+?\d+$/.test(s)) return { ok: false }
  let national
  if (s.startsWith('+')) { if (!s.startsWith('+90')) return { ok: false }; national = s.slice(3) }
  else if (s.startsWith('00')) { if (!s.startsWith('0090')) return { ok: false }; national = s.slice(4) }
  else if (s.startsWith('0')) national = s.slice(1)
  else national = s
  return /^(5\d{9}|392\d{7})$/.test(national) ? { ok: true, value: '+90' + national } : { ok: false }
}
// The orderer's own number on an automatic order (required, never stored): the forms above, or any international number written
// with + or 00. -> { ok, value: E.164 } in the shape the server checks. Empty is not ok. Never throws.
export function normalizeOrderPhone(input) {
  const local = normalizePhone(input)
  if (local.ok) return local.value ? local : { ok: false }
  if (typeof input !== 'string' || input.length > 40) return { ok: false }
  const s = input.replace(INVISIBLE, '').replace(/[\u0660-\u0669\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) & 0xF))
    .replace(/\(0\)/g, '').replace(/[\s\u0085\-.()]/g, '')
  const digits = /^(?:\+|00)([1-9]\d{7,14})$/.exec(s)?.[1]
  if (!digits || (digits.startsWith('90') && digits.length !== 12)) return { ok: false }   // a cut-off Turkish number is not "foreign"
  return { ok: true, value: '+' + digits }
}
// The standard display form of a normalised value; '' when it is not a valid phone.
export function formatPhone(value) {
  const r = normalizePhone(value)
  if (!r.ok || !r.value) return ''
  const n = r.value.slice(3)
  return `+90 ${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6, 8)} ${n.slice(8)}`
}
// The ONE place the pin link's shape is decided ({lat} / {lng} are 5-decimal substitutions). Berke picks the final format after a
// phone test: a bare `?q=lat,lng` snapped to the nearest labelled business (the clinic next door), so this is a one-constant change.
export const MAPS_LINK_FORMAT = 'https://www.google.com/maps/search/?api=1&query={lat},{lng}'
const validPin = (lat, lng) => typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
// "35.17900, 33.35745" (5 dp), or '' when the pin is missing / invalid.
export const coordText = (lat, lng) => (validPin(lat, lng) ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : '')
export function mapsLink(lat, lng) {
  if (!validPin(lat, lng)) return ''
  return MAPS_LINK_FORMAT.replace('{lat}', () => lat.toFixed(5)).replace('{lng}', () => lng.toFixed(5))
}

// ─── Address book entries (utils/eateryAddressCore.js stores them; the pin is optional) ───
export const ADDRESS_BOOK_MAX = 10
export const ADDRESS_NAME_MAX = 30
export const ADDRESS_UNIT_MAX = 10          // floor / flat
export const ADDRESS_DIRECTIONS_MAX = 140
export const ADDRESS_KINDS = ['home', 'work', 'other']
export const addressKind = k => (ADDRESS_KINDS.includes(k) ? k : 'other')
// Home and work carry an implicit name; only 'other' needs the customer's own. Floor, flat, directions and pin are optional.
export function addressComplete(e) {
  if (!e || typeof e !== 'object') return false
  const need = [e.district, e.street, e.building]
  if (addressKind(e.kind) === 'other') need.push(oneLine(e.name, ADDRESS_NAME_MAX))
  return need.every(v => sanitizeAddressField(v))
}
export function deliveryReady(delivery) {
  if (delivery?.mode === 'pickup') return true
  return delivery?.mode === 'delivery' && addressComplete(delivery)
}
const KIND_LABEL = { home: 'Ev', work: 'İş' }
// A building typed by an older version often already starts with "No" ("No 4", "No: 4", "no.4"): the line adds its own "No".
// A building that is only "No" keeps itself rather than vanishing.
const buildingNo = v => { const b = sanitizeAddressField(v); return b.replace(/^no\b[\s.:]*/i, '') || b }
// ONE line, always Turkish: "<name>: <sokak> No <bina>, Kat <kat>, Daire <daire>, <mahalle> · Teslimatta aranacak: <telefon> · Tarif: … · Konum (haritada aç): <link> · Koordinat: <lat>, <lng>".
// A pin adds BOTH the link and the plain coordinates (a restaurant that cannot open the link can still read the numbers); no pin, neither.
export function deliveryLine(delivery) {
  if (!deliveryReady(delivery)) return ''
  if (delivery.mode === 'pickup') return 'Teslimat: Gel-al'
  const kind = addressKind(delivery.kind)
  const name = KIND_LABEL[kind] || oneLine(delivery.name, ADDRESS_NAME_MAX)
  const f = sanitizeAddressField
  const floor = oneLine(delivery.floor, ADDRESS_UNIT_MAX), flat = oneLine(delivery.flat, ADDRESS_UNIT_MAX)
  const addr = [`${f(delivery.street)} No ${buildingNo(delivery.building)}`, floor && `Kat ${floor}`, flat && `Daire ${flat}`, f(delivery.district)].filter(Boolean).join(', ')
  const phone = formatPhone(delivery.callPhone)
  const directions = oneLine(delivery.directions, ADDRESS_DIRECTIONS_MAX)
  const pin = delivery.coords || delivery
  const link = mapsLink(pin?.lat, pin?.lng), coords = coordText(pin?.lat, pin?.lng)
  return ['Teslimat: Adrese teslim — ' + (name ? `${name}: ` : '') + addr, phone && `Teslimatta aranacak: ${phone}`, directions && `Tarif: ${directions}`, link && `Konum (haritada aç): ${link}`, coords && `Koordinat: ${coords}`].filter(Boolean).join(' · ')
}

// Partner page photo banner. 240 = the photo's height below the status bar (mockup lever 160-320). The head card overlaps
// the photo by one bar row, so the scroll content starts BANNER_H - 2 rows down (the ScrollView itself starts one row down).
export const EATERY_BANNER_H = 240
export const BANNER_BAR_ROW = 56   // ScreenHeader's minHeight: the bar's row under the status bar
export const bannerContentPad = () => EATERY_BANNER_H - 2 * BANNER_BAR_ROW
// Banner mode only when the row has a banner that resolves to a URL and it has not failed to load.
export const eateryBannerOn = (url, failed) => !!url && failed !== true

// The address editor's Back: step 3 -> 2 -> 1 -> closed (the editor is the first layer in the back chain, then the basket).
export const editorBack = step => (step === 3 ? 2 : step === 2 ? 1 : 'closed')

// What one Back press does on the partner page, top layer first: the address editor (its map picker, then 3 -> 2 -> 1 -> closed),
// the quiz, Sepetim, the dish photo. quizBack() is called only when the editor did not take the press; true = it closed something.
// -> { layer:'editor', step, picker:false } | { layer:'editor', close:true } | { layer:'quiz' | 'basket' | 'viewing' } | null
export function eateryPartnerBack({ editorOpen, editorStep, pickerOpen, quizBack, basketOpen, viewing }) {
  if (editorOpen) {
    if (pickerOpen) return { layer: 'editor', step: 2, picker: false }
    const n = editorBack(editorStep)
    return n === 'closed' ? { layer: 'editor', close: true } : { layer: 'editor', step: n, picker: false }
  }
  if (quizBack?.()) return { layer: 'quiz' }
  if (basketOpen) return { layer: 'basket' }
  if (viewing) return { layer: 'viewing' }
  return null
}

// Editor: a new address starts at step 1; an incomplete one at the first step that lacks something (name -> 1, else the details -> 3);
// a complete one at the details (3), where most edits happen.
export function firstIncompleteStep(e) {
  return addressKind(e?.kind) === 'other' && !oneLine(e?.name, ADDRESS_NAME_MAX) ? 1 : 3
}
export const editorStartStep = e => (!e ? 1 : addressComplete(e) ? 3 : firstIncompleteStep(e))
// The required fields still empty, in the order the editor shows them: 'name' (Diğer only), 'district', 'street', 'building'.
export function addressMissing(e) {
  const out = []
  if (addressKind(e?.kind) === 'other' && !oneLine(e?.name, ADDRESS_NAME_MAX)) out.push('name')
  for (const k of ['district', 'street', 'building']) if (!sanitizeAddressField(e?.[k])) out.push(k)
  return out
}
// A book entry -> the Sepetim delivery state (pin as coords). UI only: a name is never invented here.
export function deliveryFromEntry(a) {
  const { lat, lng, id, updatedAt, ...fields } = a
  return { ...fields, addressId: id, coords: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null }
}
// The short address the card and the sheet show: "<sokak> No <bina>, <mahalle>" (the message line minus floor / flat / directions). Sanitized.
export function shortAddress(e) {
  const street = sanitizeAddressField(e?.street), b = sanitizeAddressField(e?.building)
  const head = street && b ? `${street} No ${buildingNo(b)}` : street || (b ? `No ${buildingNo(b)}` : '')
  return [head, sanitizeAddressField(e?.district)].filter(Boolean).join(', ')
}
// What the Sepetim card shows for an entry (a book entry with lat / lng, or the delivery state with coords):
// 'none' (nothing selected) | 'incomplete' (a required field is empty) | 'noPin' (complete, no map pin) | 'pin'.
export function cardState(e) {
  if (!e || typeof e !== 'object') return 'none'
  if (!addressComplete(e)) return 'incomplete'
  const p = e.coords || e
  return Number.isFinite(p.lat) && Number.isFinite(p.lng) ? 'pin' : 'noPin'
}
export const canAddMore = n => Number.isFinite(n) && n < ADDRESS_BOOK_MAX
export const EMPTY_DELIVERY_ADDRESS = { addressId: null, kind: 'home', name: '', street: '', building: '', district: '', floor: '', flat: '', directions: '', callPhone: null, coords: null }

// lines: [{ name, qty, price, detail? }]. ALWAYS Turkish whatever the app language: the restaurant reads it, not the customer.
// code: the server's order code; its line is the LAST one.
export function buildOrderMessage(lines, note, code = null, delivery = null) {
  const out = ['ADA üzerinden sipariş:']
  for (const l of lines) {
    const d = typeof l.detail === 'string' ? l.detail.trim() : ''
    out.push(`${l.qty} × ${l.name}${d ? ` — ${d}` : ''} — ${formatTl(l.qty * Number(l.price))}`)
  }
  out.push('', `Toplam: ${formatTl(orderTotal(lines))}`)
  const n = oneLine(note, ORDER_NOTE_MAX)
  if (n) out.push(`Not: ${n}`)
  const dl = deliveryLine(delivery)
  if (dl) out.push(dl)
  out.push('Fiyatlar ADA menüsündendir, değişiklik olabilir.')
  const cl = orderCodeLine(code)
  if (cl) out.push(cl)
  return out.join('\n')
}

export const orderWhatsAppUrl = (digits, message) => `https://wa.me/${digits}?text=${encodeURIComponent(message)}`

// ─── "Konumumu ekle": what happened → what the user sees (pure; the device calls live in EateryOrder.js) ───
export const LOCATE_TIMEOUT_MS = 12000
// null on timeout; a result that arrives later is ignored (the race has already settled), a rejection too.
export function withTimeout(promise, ms) {
  let timer
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), ms) })
  return Promise.race([Promise.resolve(promise).catch(() => null), timeout]).finally(() => clearTimeout(timer))
}
const validFix = fix => Number.isFinite(fix?.coords?.latitude) && Number.isFinite(fix?.coords?.longitude)
// iOS reports "denied" while location services are off, so services-off wins over the permission states.
export function locateOutcome({ granted, canAskAgain, servicesOn, fix }) {
  if (granted && validFix(fix)) return 'ok'
  if (servicesOn === false) return 'servicesOff'
  if (!granted) return canAskAgain === false ? 'blocked' : 'denied'
  return 'noFix'
}
export function locateNote(outcome) {
  switch (outcome) {
    case 'servicesOff': return { msgKey: 'eateryLocOff', action: 'locationSettings' }
    case 'blocked': return { msgKey: 'eateryLocBlocked', action: 'appSettings' }
    case 'denied': case 'noFix': return { msgKey: 'eateryDeliveryLocFail', action: null }
    default: return null
  }
}

// ─── A better fix before the pin is shown (the first fix of a cold GPS can be tens of metres off) ───
export const LOCATE_REFINE_MS = 6000   // listen for fixes this long at most
export const LOCATE_GOOD_M = 10        // ... and stop at once when one is this accurate (metres)
export const LOCATE_POOR_M = 15        // a fix worse than this tells the person in the picker
const fixAcc = f => (Number.isFinite(f?.coords?.accuracy) && f.coords.accuracy >= 0 ? f.coords.accuracy : Infinity)
// The most accurate of the valid fixes (finite coordinates inside the globe); a fix without an accuracy ranks last but still counts.
// Ties keep the earlier one. null when none is usable.
export function pickBestFix(fixes) {
  let best = null
  for (const f of Array.isArray(fixes) ? fixes : []) {
    if (!validPin(f?.coords?.latitude, f?.coords?.longitude)) continue
    if (!best || fixAcc(f) < fixAcc(best)) best = f
  }
  return best
}
// null = say nothing; else the metres to show, rounded UP to the next 5 so a value over 15 m never reads as 15 or less
// (15 -> null, 15.1 -> 20, 22 -> 25, 40 -> 40). Shown only in the picker's state: never stored, never in the message.
export function accuracyNote(acc) {
  return Number.isFinite(acc) && acc > LOCATE_POOR_M ? Math.ceil(acc / 5) * 5 : null
}
// After a refine with no fix: ask for a one-shot fresh fix only when location services are on (or unknown); off -> skip, the
// caller reports services-off instead of stacking a second system dialog.
export const askFreshFix = servicesOn => servicesOn !== false
// Listens through watch(cb) -> Promise<{ remove() } | null> and settles on the best fix at the first of: a fix <= goodM, the
// timeout, stop(). The subscription is removed on EVERY exit (also when it arrives after the exit). Resolves null with no valid fix
// (also when watch() rejects, e.g. location services off and declined): then the caller falls back to the one-shot chain.
// { done: Promise<fix | null>, stop() }. setT / clearT are injectable for tests.
export function refineFix(watch, { ms = LOCATE_REFINE_MS, goodM = LOCATE_GOOD_M, setT = setTimeout, clearT = clearTimeout } = {}) {
  let best = null, sub = null, settled = false, timer = null, resolveDone
  const done = new Promise(r => { resolveDone = r })
  const drop = () => { const s = sub; sub = null; try { s?.remove?.() } catch {} }
  const finish = () => {
    if (settled) return
    settled = true
    clearT(timer)
    drop()
    resolveDone(best)
  }
  timer = setT(finish, ms)
  Promise.resolve().then(() => settled ? null : watch(fix => {
    if (settled) return
    best = pickBestFix([best, fix])
    if (best && fixAcc(best) <= goodM) finish()
  })).then(s => { sub = s || null; if (settled) drop() }, finish)
  return { done, stop: finish }
}
// Dish options sheet: show the bottom fade only while the list overflows its viewport and is not scrolled to the end
// (SHEET_FADE_TOL pt of slack at the end, so sub-pixel rounding never leaves a fade on a list that is fully scrolled).
export const SHEET_FADE_TOL = 2
export function sheetFadeVisible({ contentH, viewH, offsetY } = {}) {
  if (![contentH, viewH, offsetY].every(Number.isFinite) || viewH <= 0 || contentH <= viewH) return false
  return offsetY < contentH - viewH - SHEET_FADE_TOL
}

// Admin "Automatic orders" (20261321 admin_set_eatery_auto_order). The server decides; these only mirror it so a control
// that would be refused is greyed out. Switching off needs no owner: it is the safety action.
const AUTO_ORDER_ERROR_KEY = {
  owner_only: 'adminAutoOrderErrOwner', BAD_NUMBER: 'adminAutoOrderErrBadNumber', NO_RECIPIENT: 'adminAutoOrderErrNoRecipient',
  NOT_ADMIN: 'adminAutoOrderErrNotAdmin', NOT_FOUND: 'adminAutoOrderErrNotFound', BAD_ARGS: 'adminAutoOrderErrBadArgs',
}
export const autoOrderErrorKey = e => (Object.prototype.hasOwnProperty.call(AUTO_ORDER_ERROR_KEY, e?.message) ? AUTO_ORDER_ERROR_KEY[e.message] : 'adminAutoOrderErrGeneric')
const bareAutoOrderNumber = text => String(text ?? '').replace(/[\s().-]/g, '')
export const autoOrderNumberValid = text => /^\+[1-9][0-9]{7,14}$/.test(bareAutoOrderNumber(text))
// Same shape as the server's wa_masked, for a number that was typed and not saved yet.
export const maskAutoOrderNumber = text => { const n = bareAutoOrderNumber(text); return `${n.slice(0, 3)} ••• •• ${n.slice(-2)}` }
export function autoOrderRowView(row, typedNumberValid) {
  const on = row?.enabled === true
  const owner = row?.can_switch_on === true
  const hasNumber = row?.has_recipient === true || typedNumberValid === true
  return {
    canOn: !on && owner && hasNumber,
    canOff: on,
    canEditNumber: owner,
    reasonKey: !owner ? 'adminAutoOrderOwnerOnly' : !on && !hasNumber ? 'adminAutoOrderNeedNumber' : null,
  }
}
