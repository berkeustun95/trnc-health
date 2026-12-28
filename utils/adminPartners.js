// Pure helpers and the RPC wrappers for the admin Partners tab (components/admin/PartnersTab.js). English only (admin is English-only).
// Server: supabase/migrations/20261271_admin_partner_switch.sql. OFF only from the phone; ON again only inside the 5-minute undo window.
import { supabase } from '../lib/supabase'
import {
  MODULE_FLAGS, EATERY_LIVE, HOTELS_LIVE, DOVEC_PARTNER_LIVE, NORTH_HOUSES_LIVE, DORMS_LIVE, VELES_LIVE,
} from '../constants/flags'
import { timeFamagusta } from './adminHome'

// REMOVED in the go-live PR of the partner switches: while false, phones do not read partner_switches() yet, so a switch for a
// code-defined partner only takes effect in the app after the next app update (north_houses is also enforced in the database).
export const PARTNER_SWITCHES_IN_APP = false
const CODE_PARTNERS = ['north_houses', 'alasia_dorm', 'velesbit']
const PREVIEW_KINDS = ['eatery', 'dealer']   // the only kinds a Preview phone can view before launch
export const DOVEC_KIND = 'dovec'
export const LISTING_CAP = 300
const UNDO_MARGIN_MS = 10000   // the switch goes 10 s early: the device and the server clock differ

// The REAL launch flags (constants/flags.js), never the Preview-resolved values of constants/redesign.js.
export const MODULE_LIVE = {
  eatery: EATERY_LIVE, dealer: MODULE_FLAGS.cars, towing: MODULE_FLAGS.towing, driving_school: MODULE_FLAGS.ehliyet,
  estate_agency: MODULE_FLAGS.accommodation, hotel: HOTELS_LIVE, dovec: DOVEC_PARTNER_LIVE,
  north_houses: NORTH_HOUSES_LIVE, alasia_dorm: DORMS_LIVE, velesbit: VELES_LIVE,
}

export const GROUPS = [
  { key: 'eatery', title: 'Eateries', kinds: ['eatery'], tools: [{ label: 'PINs', tab: 'RestaurantPins' }, { label: 'Hours', tab: 'RestaurantHours' }, { label: 'Auto orders', tab: 'RestaurantAutoOrders' }, { label: 'Order summary', tab: 'AutoOrderSummary' }] },
  { key: 'cars', title: 'Cars', kinds: ['dealer'], tools: [{ label: 'Rental', tab: 'Rental' }, { label: 'Cars', tab: 'Cars' }] },
  { key: 'towing', title: 'Towing', kinds: ['towing'], tools: [] },
  { key: 'driving', title: 'Driving schools', kinds: ['driving_school'], tools: [] },
  { key: 'property', title: 'Property & stay', kinds: ['estate_agency', 'dovec', 'north_houses', 'alasia_dorm'], tools: [] },
  { key: 'hotels', title: 'Hotels', kinds: ['hotel'], tools: [] },
  { key: 'banners', title: 'Banners', kinds: ['velesbit'], tools: [] },
  { key: 'locked', title: 'Locked', kinds: ['home_services', 'pets'], tools: [] },
]

const dayMon = iso => {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Famagusta', day: 'numeric', month: 'short' }).format(new Date(ms))
  } catch {
    return null
  }
}

const noteFor = kind => (!PARTNER_SWITCHES_IN_APP && CODE_PARTNERS.includes(kind) ? 'Takes effect after the next app update' : undefined)

// One row -> { status, visible, control, note? }. control: 'switch-on' (a switch, on) | 'switch-undo' (a switch, off, can still be undone) |
// 'golive' (off past the window: a label only) | 'none-notlaunched' | 'locked' | 'onhold' (Döveç while dark). visible = shown in the app to everyone.
// A locked row (home_services, pets) has no switch; it counts as visible only when the server reports it live.
export function partnerStatus(row, flags = MODULE_LIVE, nowMs = Date.now()) {
  if (row.locked === true) return { status: row.live === true ? 'Locked · live' : 'Locked · hidden', visible: row.live === true, control: 'locked' }
  if (isDovecLocked(row.kind, flags)) return { status: 'On hold', visible: false, control: 'onhold' }
  if (row.off === true) {
    const until = Date.parse(row.undo_until)
    if (row.can_undo !== false && Number.isFinite(until) && nowMs < until - UNDO_MARGIN_MS) {
      const at = timeFamagusta(until)
      return { status: at ? `Hidden · can switch back on until ${at}` : 'Hidden · can switch back on for a few minutes', visible: false, control: 'switch-undo', note: noteFor(row.kind) }
    }
    const since = dayMon(row.off_since)
    return { status: since ? `Hidden since ${since} · switching on is a go-live step` : 'Hidden · switching on is a go-live step', visible: false, control: 'golive' }
  }
  if (row.live === false || flags?.[row.kind] === false) {
    return { status: PREVIEW_KINDS.includes(row.kind) ? 'Hidden — Preview only' : 'Hidden', visible: false, control: 'none-notlaunched' }
  }
  return { status: 'Visible in app', visible: true, control: 'switch-on', note: noteFor(row.kind) }
}

// "3 of 4 live": live = visible in the app.
export function groupSummary(rows, flags = MODULE_LIVE, nowMs = Date.now()) {
  const n = rows.filter(r => partnerStatus(r, flags, nowMs).visible).length
  return `${n} of ${rows.length} live`
}

// All = every row. Visible = visible in the app. Hidden = every row that is NOT visible: switched off, not launched, Doveç on hold,
// and a locked row the server does not report live. So Visible + Hidden = All.
export function pillCounts(rows, flags = MODULE_LIVE, nowMs = Date.now()) {
  const visible = rows.filter(r => partnerStatus(r, flags, nowMs).visible).length
  return { all: rows.length, visible, hidden: rows.length - visible }
}

// The Home tile: switched off by an admin only (off === true), not "not launched".
export const homeSwitchedOff = rows => rows.filter(r => r?.off === true).length

// Case and Turkish-accent insensitive (no locale call: Hermes may lack it). I, İ and ı all become i, then lowercase, then accents go.
const fold = s => String(s ?? '').trim().replace(/[İIı]/g, 'i').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
export const matchesSearch = (name, q) => {
  const needle = fold(q)
  return needle === '' || fold(name).includes(needle)
}

// Rows -> list sections: pill and search narrow the rows, the "n of n live" summary is over the whole group.
export function buildSections(rows, { pill = 'all', query = '', flags = MODULE_LIVE, nowMs = Date.now() } = {}) {
  return GROUPS.map(g => {
    const all = rows.filter(r => g.kinds.includes(r.kind))
    const data = all.filter(r => {
      const st = partnerStatus(r, flags, nowMs)
      return (pill === 'all' || (pill === 'visible' ? st.visible : !st.visible)) && matchesSearch(r.name, query)
    })
    return { key: g.key, title: g.title, tools: g.tools, summary: groupSummary(all, flags, nowMs), data }
  }).filter(sec => sec.data.length > 0)
}

const CODES = ['NOT_ADMIN', 'LOCKED_KIND', 'BAD_KIND', 'NOT_FOUND', 'ALREADY_OFF', 'NOT_OFF', 'UNDO_EXPIRED']
export function refusalCode(error) {
  const msg = String(error?.message ?? error ?? '')
  return CODES.find(c => new RegExp(`(^|[^A-Z_])${c}([^A-Z_]|$)`).test(msg)) ?? null
}
const REFUSALS = {
  ALREADY_OFF: 'Already hidden by another admin',
  UNDO_EXPIRED: 'The 5 minutes are over. Switching it back on is now a go-live step.',
  NOT_OFF: 'It is already back on',
  NOT_FOUND: 'This partner no longer exists',
  NOT_ADMIN: 'Admin access removed',
  LOCKED_KIND: 'This partner is locked',
}
export const refusalMessage = code => REFUSALS[code] ?? 'Could not be saved. Showing what the server has now.'

const UNDO_LINE = 'You can switch it back on here for 5 minutes.'
const SIZE = {
  eatery: 'Its menu and ordering disappear from the app for everyone now.',
  dealer: 'All its cars disappear from the app for everyone now.',
  towing: 'This towing company disappears from the app for everyone now.',
  driving_school: 'All its branches disappear from the app for everyone now.',
  estate_agency: 'All its listings disappear from the app for everyone now.',
  hotel: 'This hotel disappears from the app for everyone now.',
  velesbit: 'The Home banner disappears from the app for everyone.',
  dovec: 'All its projects disappear from the app for everyone now.',
  alasia_dorm: 'The dorm tab disappears from the app for everyone.',
  north_houses: 'Booking requests are refused at once; the tab disappears from the app for everyone.',
}
// While PARTNER_SWITCHES_IN_APP is false the app part of a code partner waits for the next app update.
const APP_WAITS = {
  velesbit: 'The Home banner goes after the next app update.',
  alasia_dorm: 'The dorm tab goes after the next app update.',
  north_houses: 'Booking requests are refused at once; the tab goes after the next app update.',
}
export function confirmBody(row) {
  const waits = CODE_PARTNERS.includes(row.kind) && !PARTNER_SWITCHES_IN_APP
  const size = waits ? APP_WAITS[row.kind] : SIZE[row.kind] ?? 'It disappears from the app for everyone now.'
  return `${size} ${UNDO_LINE}`
}

// A listing's title and its own state in plain words, from the object admin_partner_listings returns for that kind.
// Known status values only (vehicles / properties status checks); anything else is hidden, never shown raw.
const LISTING_STATUS = {
  active: 'Live', pending: 'Waiting for review', rejected: 'Rejected', archived: 'Archived',
  delisted: 'Removed from feed', expired: 'Expired', removed: 'Removed',
}
const listingStatus = v => (Object.prototype.hasOwnProperty.call(LISTING_STATUS, v) ? LISTING_STATUS[v] : null)
export function listingLine(kind, item) {
  if (kind === 'dealer') return { title: [item.make, item.model, item.year].filter(Boolean).join(' ') || 'Car', state: listingStatus(item.status) }
  if (kind === 'estate_agency') return { title: item.title || 'Property', state: listingStatus(item.status) }
  if (kind === 'driving_school') return { title: item.region ? `Branch · ${item.region}` : 'Branch', state: null }
  return { title: item.name || item.title || 'Entry', state: null }
}

// ─── Reads and writes ───────────────────────────────────────────────────────────────────────────────────────────────────
// A set/undo is open from its start until its answer has been applied. A directory read is judged against this: if one was open,
// or opened or settled, while the read ran, the read cannot be trusted and is discarded and repeated. Module level, so it also
// holds while the tab is closed with a save still in flight.
let mutBusy = 0
let mutEpoch = 0
let idleWaiters = []
export const mutationEpoch = () => mutEpoch
export const mutationBusy = () => mutBusy > 0
export function beginMutation() { mutBusy++; mutEpoch++ }
export function endMutation() {
  mutBusy = Math.max(0, mutBusy - 1)
  mutEpoch++
  if (mutBusy === 0) { const w = idleWaiters; idleWaiters = []; w.forEach(f => f()) }
}
export const whenIdle = () => (mutBusy === 0 ? Promise.resolve() : new Promise(r => idleWaiters.push(r)))

const refused = message => ({ data: null, error: { code: 'P0001', message } })

// While Döveç is dark (DOVEC_PARTNER_LIVE false) it is on hold: nothing here reaches the network for it, whatever the caller passes.
// Once live it takes the same switch path as every other partner.
export const isDovecKind = kind => String(kind ?? '').trim().toLowerCase() === DOVEC_KIND
export const isDovecLocked = (kind, flags = MODULE_LIVE) => isDovecKind(kind) && flags?.dovec !== true

export async function setPartnerOff(kind, ref) {
  if (isDovecLocked(kind)) return refused('LOCKED_KIND')
  return supabase.rpc('admin_set_partner_off', { p_kind: kind, p_ref: ref })
}
export async function undoPartnerOff(kind, ref) {
  if (isDovecLocked(kind)) return refused('LOCKED_KIND')
  return supabase.rpc('admin_undo_partner_off', { p_kind: kind, p_ref: ref })
}
export async function loadListings(kind, ref) {
  if (isDovecLocked(kind)) return refused('LOCKED_KIND')
  return supabase.rpc('admin_partner_listings', { p_kind: kind, p_ref: ref })
}

// { rows } | { failed: true } | { missing: true } (the RPC is not deployed). A failed read is never an empty list.
export async function loadDirectory() {
  let res
  try { res = await supabase.rpc('admin_partner_directory') } catch { return { failed: true } }
  if (!res) return { failed: true }
  if (res.error) return res.error.code === 'PGRST202' || res.error.code === '42883' ? { missing: true } : { failed: true }
  if (!Array.isArray(res.data)) return { failed: true }
  return { rows: res.data.filter(r => r && typeof r.kind === 'string') }
}

// The row after a confirmed set/undo: what the server said, nothing assumed.
export function confirmedRow(row, reply) {
  if (reply && reply.off === true) return { ...row, off: true, off_since: reply.off_since, undo_until: reply.undo_until, can_undo: true }
  return { ...row, off: false, off_since: null, undo_until: null, can_undo: false }
}

export const rowKey = r => `${r.kind}:${r.ref ?? ''}`
