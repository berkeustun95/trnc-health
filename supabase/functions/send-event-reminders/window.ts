// send-event-reminders: WHEN each reminder is due and for whom. Pure (no network, no remote imports), so
// window_test.ts runs under `deno test`. Every wall-clock rule uses the named zone Asia/Famagusta, never a fixed offset.

export const TZ = 'Asia/Famagusta'
const H = 3600_000

export type Kind = 'day_before' | 'three_hours' | 'off_sale' | 'plan_check'

export interface EventRow {
  id: string
  title: string
  start_date: string
  end_date: string | null
  location: string | null
  status: string
  source: string | null
  last_seen_at: string | null
  latitude: number | string | null
  longitude: number | string | null
  hidden_at?: string | null      // only read when the server switch is live (20261290 columns)
  hidden_reason?: string | null
}
export interface GoingRow { user_id: string; event_id: string; created_at: string }
export interface Planned { userId: string; eventId: string; kind: Kind }

interface Local { y: number; m: number; d: number; hh: number; mm: number }

export function localParts(at: Date): Local {
  const p = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at)
  const get = (t: string) => Number(p.find(x => x.type === t)?.value)
  return { y: get('year'), m: get('month'), d: get('day'), hh: get('hour'), mm: get('minute') }
}

const two = (n: number) => String(n).padStart(2, '0')
export const ymd = (y: number, m: number, d: number) => `${y}-${two(m)}-${two(d)}`

// The local calendar day `plus` days after (y, m, d).
export function addDays(y: number, m: number, d: number, plus: number): { y: number; m: number; d: number } {
  const t = new Date(Date.UTC(y, m - 1, d + plus))
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}

// The instant of local wall-clock y-m-d hh:mm (DST-correct: try both offsets in force in this zone and keep the one that reads back).
export function zonedInstant(y: number, m: number, d: number, hh: number, mm = 0): Date {
  const guess = Date.UTC(y, m - 1, d, hh, mm)
  for (const off of [2, 3]) {
    const at = new Date(guess - off * H)
    const l = localParts(at)
    if (l.y === y && l.m === m && l.d === d && l.hh === hh && l.mm === mm) return at
  }
  return new Date(guess - 3 * H)   // a wall time that does not exist (spring-forward gap): the later reading
}

// An event starting 00:00-04:59 local belongs to the PREVIOUS evening ("Yarın" the day before it).
export const EVENING_CUTOFF_HOUR = 5
export function eveningDate(start: Date): string {
  const l = localParts(start)
  const base = addDays(l.y, l.m, l.d, l.hh < EVENING_CUTOFF_HOUR ? -1 : 0)
  return ymd(base.y, base.m, base.d)
}

// ── day_before: 18:00-21:59 local, events whose evening date is TOMORROW ─────────────────────────────────────
export const DAY_BEFORE_FROM_HOUR = 18
export const DAY_BEFORE_TO_HOUR = 21   // the last hour of the window (inclusive: 21:59)

export interface DayBeforeSlot {
  tomorrow: string        // 'YYYY-MM-DD', the evening date being reminded
  reminderAt: Date        // today 18:00 local: a plan made after it does not need the reminder
  startFrom: Date         // tomorrow 05:00 local
  startTo: Date           // the day after tomorrow 05:00 local (exclusive)
}
export function dayBeforeSlot(now: Date): DayBeforeSlot | null {
  const l = localParts(now)
  if (l.hh < DAY_BEFORE_FROM_HOUR || l.hh > DAY_BEFORE_TO_HOUR) return null
  const t = addDays(l.y, l.m, l.d, 1)
  const t2 = addDays(l.y, l.m, l.d, 2)
  return {
    tomorrow: ymd(t.y, t.m, t.d),
    reminderAt: zonedInstant(l.y, l.m, l.d, DAY_BEFORE_FROM_HOUR),
    startFrom: zonedInstant(t.y, t.m, t.d, EVENING_CUTOFF_HOUR),
    startTo: zonedInstant(t2.y, t2.m, t2.d, EVENING_CUTOFF_HOUR),
  }
}

// ── three_hours: now in [start-3h, start-1h), i.e. start in (now+1h, now+3h] ────────────────────────────────
export function threeHoursStartRange(now: Date): { after: Date; upTo: Date } {
  return { after: new Date(now.getTime() + 1 * H), upTo: new Date(now.getTime() + 3 * H) }
}

// ── off_sale: mirrors private.event_off_sale (20261261) ──────────────────────────────────────────────────────
export const OFF_SALE_STALE_HOURS = 20
export function offSale(e: Pick<EventRow, 'status' | 'source' | 'last_seen_at'>, newestGisekibrisSeen: string | null): boolean {
  if (e.status === 'cancelled') return true
  if (e.source !== 'gisekibris' || !e.last_seen_at || !newestGisekibrisSeen) return false
  const seen = Date.parse(e.last_seen_at), newest = Date.parse(newestGisekibrisSeen)
  if (!Number.isFinite(seen) || !Number.isFinite(newest)) return false
  return seen < newest - OFF_SALE_STALE_HOURS * H
}

// More than 5 distinct events, or more than 25% of the upcoming gisekibris events, qualifying at once looks like a broken feed
// (a stale importer), not 5 real cancellations: send nothing. With no upcoming gisekibris events the percentage rule is silent.
export const OFF_SALE_MAX_EVENTS = 5
export const OFF_SALE_MAX_SHARE = 0.25
export function offSaleCapped(qualifying: number, upcomingGisekibris: number): boolean {
  if (qualifying > OFF_SALE_MAX_EVENTS) return true
  return upcomingGisekibris > 0 && qualifying / upcomingGisekibris > OFF_SALE_MAX_SHARE
}

// ── who gets what ────────────────────────────────────────────────────────────────────────────────────────────
const byEvent = (going: GoingRow[]) => {
  const m = new Map<string, GoingRow[]>()
  for (const g of going) { const a = m.get(g.event_id); if (a) a.push(g); else m.set(g.event_id, [g]) }
  return m
}

// ── Gişe hide (Events 2C): everything below runs only when the server switch is live ─────────────────────────
export interface GiseSwitch { live: boolean; liveSince: string | null }
export const GISE_OFF: GiseSwitch = { live: false, liveSince: null }

// hidden_reason = 'ADA-GIZLE|<kind>|<ISO time>|<by>'. Legacy texts and anything unrecognised have no kind.
export function hideKind(reason: string | null | undefined): string | null {
  const p = (reason ?? '').split('|')
  return p[0] === 'ADA-GIZLE' && p[1] ? p[1] : null
}

const isGiseHidden = (e: Pick<EventRow, 'source' | 'hidden_at'>) => e.source === 'gisekibris' && !!e.hidden_at
const hiddenAfterLive = (e: Pick<EventRow, 'hidden_at'>, sw: GiseSwitch) => {
  const h = Date.parse(e.hidden_at ?? ''), l = Date.parse(sw.liveSince ?? '')
  return Number.isFinite(h) && Number.isFinite(l) && h >= l
}

// "Counts as cancelled": the organiser cancelled it, or a Gişe event hidden as iptal / gise_iptal (at or after live_since).
export function countsAsCancelled(e: Pick<EventRow, 'status' | 'source' | 'hidden_at' | 'hidden_reason'>, sw: GiseSwitch): boolean {
  if (!sw.live) return false
  if (e.status === 'cancelled') return true
  if (!isGiseHidden(e) || !hiddenAfterLive(e, sw)) return false
  const k = hideKind(e.hidden_reason)
  return k === 'iptal' || k === 'gise_iptal'
}

// ── plan_check: a hidden (not cancelled) Gişe event in someone's plan ─────────────────────────────────────────
export const PLAN_CHECK_FROM_HOUR = 10   // window 10:00-19:59 local
export const PLAN_CHECK_TO_HOUR = 20     // exclusive
export const PLAN_CHECK_URGENT_HOURS = 2 // starts before the next window opens + 2 h -> send at once

// The next instant the 10:00 window opens, strictly looking forward from a time outside it.
export function nextPlanCheckOpening(now: Date): Date {
  const l = localParts(now)
  const day = l.hh < PLAN_CHECK_FROM_HOUR ? addDays(l.y, l.m, l.d, 0) : addDays(l.y, l.m, l.d, 1)
  return zonedInstant(day.y, day.m, day.d, PLAN_CHECK_FROM_HOUR)
}
export function inPlanCheckWindow(now: Date): boolean {
  const h = localParts(now).hh
  return h >= PLAN_CHECK_FROM_HOUR && h < PLAN_CHECK_TO_HOUR
}

export function planCheckDue(e: EventRow, now: Date, sw: GiseSwitch): boolean {
  if (!sw.live || e.status !== 'approved' || !isGiseHidden(e) || !hiddenAfterLive(e, sw)) return false
  if (countsAsCancelled(e, sw)) return false
  const start = Date.parse(e.start_date), nowMs = now.getTime()
  if (!Number.isFinite(start) || start <= nowMs) return false
  if (e.end_date && Date.parse(e.end_date) <= nowMs) return false
  if (inPlanCheckWindow(now)) return true
  return start < nextPlanCheckOpening(now).getTime() + PLAN_CHECK_URGENT_HOURS * H
}

export interface PlanInput {
  now: Date
  events: EventRow[]                 // approved or cancelled, already limited to the windows by the query; every rule is re-checked here
  going: GoingRow[]
  newestGisekibrisSeen: string | null
  upcomingGisekibris: number
  gise?: GiseSwitch                  // absent or live=false: exactly the behaviour before Events 2C
}
export interface Plan { sends: Planned[]; offSaleEvents: number; offSaleCapped: boolean }

export function plan(i: PlanInput): Plan {
  const sends: Planned[] = []
  const going = byEvent(i.going)
  const slot = dayBeforeSlot(i.now)
  const range = threeHoursStartRange(i.now)
  const nowMs = i.now.getTime()

  // off_sale first: the cap decides whether it sends, and the day_before rule skips an off-sale event
  // ("No ticket yet? There's still time" would be wrong for it).
  const sw = i.gise ?? GISE_OFF
  const offSaleEvents = i.events.filter(e => {
    const s = Date.parse(e.start_date)
    if (sw.live) return (e.status === 'approved' || e.status === 'cancelled') && Number.isFinite(s) && s > nowMs && countsAsCancelled(e, sw)
    return (e.status === 'approved' || e.status === 'cancelled') && Number.isFinite(s) && s > nowMs && offSale(e, i.newestGisekibrisSeen)
  })
  // Live: an event leaves the feed only through a hide, which has its own server-side cap; the stale-feed cap no longer applies.
  const capped = sw.live ? false : offSaleCapped(offSaleEvents.length, i.upcomingGisekibris)
  const offSaleIds = new Set(offSaleEvents.map(e => e.id))
  if (!capped) {
    for (const e of offSaleEvents) for (const g of going.get(e.id) ?? []) sends.push({ userId: g.user_id, eventId: e.id, kind: 'off_sale' })
  }

  for (const e of i.events) {
    if (e.status !== 'approved') continue
    const start = new Date(e.start_date)
    if (!Number.isFinite(start.getTime())) continue
    if (sw.live && isGiseHidden(e)) {
      if (planCheckDue(e, i.now, sw)) for (const g of going.get(e.id) ?? []) sends.push({ userId: g.user_id, eventId: e.id, kind: 'plan_check' })
      continue   // a hidden event gets no "No ticket yet?" / "Starting soon"
    }
    if (slot && !offSaleIds.has(e.id) && eveningDate(start) === slot.tomorrow
        && start.getTime() >= slot.startFrom.getTime() && start.getTime() < slot.startTo.getTime()) {
      for (const g of going.get(e.id) ?? []) {
        if (Date.parse(g.created_at) > slot.reminderAt.getTime()) continue   // planned after the reminder moment
        sends.push({ userId: g.user_id, eventId: e.id, kind: 'day_before' })
      }
    }
    if (start.getTime() > range.after.getTime() && start.getTime() <= range.upTo.getTime()) {
      const threeBefore = start.getTime() - 3 * H
      for (const g of going.get(e.id) ?? []) {
        if (Date.parse(g.created_at) > threeBefore) continue   // planned inside the last 3 hours
        sends.push({ userId: g.user_id, eventId: e.id, kind: 'three_hours' })
      }
    }
  }
  return { sends, offSaleEvents: offSaleEvents.length, offSaleCapped: capped }
}

// Local HH:MM of an instant, for the message text.
export function hhmm(at: Date): string {
  const l = localParts(at)
  return `${two(l.hh)}:${two(l.mm)}`
}
