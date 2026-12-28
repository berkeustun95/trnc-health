// Pure half of wa-cost: the month window in Famagusta time and the reading of Meta's pricing_analytics answer.
const ZONE = 'Asia/Famagusta'
const PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
})

function wall(ms: number) {
  const p: Record<string, number> = {}
  for (const x of PARTS.formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = Number(x.value)
  return p
}

export const famagustaDay = (ms: number) => {
  const p = wall(ms)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

// Unix ms of 00:00 Famagusta on the 1st of a month (month0 may be 12: it rolls over). The clocks change at 04:00, never at midnight.
function monthStart(year: number, month0: number) {
  const asUtc = Date.UTC(year, month0, 1)
  const p = wall(asUtc)
  return asUtc - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - asUtc)
}

export const MAX_MONTHS_BACK = 24

// start / end in unix SECONDS, as Meta takes them; null = not a month we ask Meta about (malformed, future, too old).
export function monthWindow(month: unknown, nowMs: number): { start: number; end: number } | null {
  if (typeof month !== 'string') return null
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month)
  if (!m) return null
  const year = Number(m[1]), month0 = Number(m[2]) - 1
  const now = wall(nowMs)
  const back = (now.year * 12 + now.month - 1) - (year * 12 + month0)
  if (back < 0 || back > MAX_MONTHS_BACK) return null
  const start = Math.floor(monthStart(year, month0) / 1000)
  const end = Math.floor(Math.min(nowMs, monthStart(year, month0 + 1)) / 1000)
  return end > start ? { start, end } : null
}

export interface Day {
  day: string
  cost: number | null
  volume: number | null
  utility_cost: number | null
  utility_volume: number | null
  tr_utility_cost: number | null
  tr_utility_volume: number | null
}
export interface Cost { currency: string | null; days: Day[]; total_cost: number | null }

// A figure Meta did not send stays unknown: null plus anything is null, never counted as 0.
const add = (sum: number | null, v: unknown) => sum === null || typeof v !== 'number' || !Number.isFinite(v) ? null : sum + v
const round = (n: number | null) => n === null ? null : Math.round(n * 1e6) / 1e6

// null = not an answer we can read (an error body, or something else entirely).
export function parsePricing(body: unknown): Cost | null {
  const b = body as { id?: unknown; currency?: unknown; error?: unknown; pricing_analytics?: { data?: unknown } } | null
  if (!b || typeof b !== 'object' || b.error !== undefined || typeof b.id !== 'string') return null
  const sets = b.pricing_analytics === undefined ? [] : b.pricing_analytics?.data
  if (!Array.isArray(sets)) return null
  const byDay = new Map<string, Day>()
  for (const set of sets) {
    const points = set?.data_points ?? []
    if (!Array.isArray(points)) return null
    for (const x of points) {
      if (typeof x?.start !== 'number') return null
      const day = famagustaDay(x.start * 1000)
      const d = byDay.get(day) ?? { day, cost: 0, volume: 0, utility_cost: 0, utility_volume: 0, tr_utility_cost: 0, tr_utility_volume: 0 }
      d.cost = add(d.cost, x.cost); d.volume = add(d.volume, x.volume)
      if (x.pricing_category === 'UTILITY') {
        d.utility_cost = add(d.utility_cost, x.cost); d.utility_volume = add(d.utility_volume, x.volume)
        if (x.country === 'TR') { d.tr_utility_cost = add(d.tr_utility_cost, x.cost); d.tr_utility_volume = add(d.tr_utility_volume, x.volume) }
      }
      byDay.set(day, d)
    }
  }
  const days = [...byDay.values()].sort((a, c) => c.day.localeCompare(a.day))
    .map((d) => ({ ...d, cost: round(d.cost), utility_cost: round(d.utility_cost), tr_utility_cost: round(d.tr_utility_cost) }))
  return {
    currency: typeof b.currency === 'string' && b.currency ? b.currency : null,
    days,
    total_cost: round(days.reduce<number | null>((s, d) => add(s, d.cost), 0)),
  }
}
