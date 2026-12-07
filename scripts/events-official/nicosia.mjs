// Cyprus (TRNC) wall clock <-> instant with the REAL Europe/Nicosia offset: EET +02:00 in winter, EEST +03:00 in summer
// (the TRNC follows Cyprus time; the app compares days in 'Europe/Nicosia' too, utils/eventVisibility.js).
// This replaces the fixed UTC+3 of scripts/duyurular/lib/text.mjs for everything under events-official. Needs full ICU (Node 18+).

const TZ = 'Europe/Nicosia'
const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

// { y, m (0-11), d, hh, mm, ss } as the Nicosia wall clock reads at this instant.
export function nicosiaParts(instant) {
  const p = fmt.formatToParts(new Date(instant))
  const get = t => Number(p.find(x => x.type === t)?.value)
  const r = { y: get('year'), m: get('month') - 1, d: get('day'), hh: get('hour') % 24, mm: get('minute'), ss: get('second') }
  if (Object.values(r).some(v => !Number.isFinite(v))) throw new Error('Intl could not format Europe/Nicosia (no full ICU?)')
  return r
}

const offsetMsAt = instant => {
  const p = nicosiaParts(instant)
  return Date.UTC(p.y, p.m, p.d, p.hh, p.mm, p.ss) - Math.floor(new Date(instant).getTime() / 1000) * 1000
}

// Instant of a Nicosia wall clock. A time that does not exist (spring-forward gap) moves forward by the gap; an ambiguous
// one (autumn fall-back hour) takes the first (EEST) reading. Two passes of the offset settle it.
export function wallToInstant({ y, m, d }, h = 0, min = 0, s = 0) {
  const naive = Date.UTC(y, m, d, h, min, s)
  let t = naive - offsetMsAt(naive - 3 * 3600e3)
  const off = offsetMsAt(t)
  t = naive - off
  if (offsetMsAt(t) !== off) t = naive - offsetMsAt(t)
  return new Date(t)
}

export const ymdOf = instant => { const p = nicosiaParts(instant); return { y: p.y, m: p.m, d: p.d } }
export const dayKey = instant => { const { y, m, d } = ymdOf(instant); return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}` }
export const endOfDay = ymd => wallToInstant(ymd, 23, 59, 59)
export const isLocalMidnight = instant => { const p = nicosiaParts(instant); return p.hh === 0 && p.mm === 0 }
