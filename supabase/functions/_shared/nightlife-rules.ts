// The nightlife age gate as the edge functions need it. Pure (no network, no remote imports), so `deno test` runs it offline.
// Mirrors private.nightlife_gate_applies / private.can_see_nightlife (20261290) and private.is_adult_on (20261164, 18th birthday on or before
// today's Asia/Famagusta date). The database stays the authority; this is the push-side copy of the same rule.

export type Gate = 'off' | 'testers' | 'on'
export const ADULT_AGE = 18

export const toGate = (v: unknown): Gate => (v === 'on' || v === 'testers' ? v : 'off')

// Today's calendar date in Asia/Famagusta, 'YYYY-MM-DD'.
export function famagustaToday(now: Date): string {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Famagusta', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const get = (t: string) => p.find(x => x.type === t)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

// p_dob <= (p_today - interval '18 years')::date. Postgres clamps 29 Feb to 28 Feb when the target year is not a leap year.
export function isAdultOn(dob: string, today: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(today)
  if (!m || !/^\d{4}-\d{2}-\d{2}/.test(dob)) return false   // unknown = never adult (fail closed), as in SQL
  const y = Number(m[1]) - ADULT_AGE, mo = Number(m[2])
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  const cutoff = `${String(y).padStart(4, '0')}-${m[2]}-${String(Math.min(Number(m[3]), last)).padStart(2, '0')}`
  return dob.slice(0, 10) <= cutoff
}

// A known minor: a date of birth is set and the person is not adult today.
export const isKnownMinor = (dob: string | null | undefined, today: string): boolean => !!dob && !isAdultOn(dob, today)

// The gate applies to a person when it is 'on', or 'testers' and the person is an event tester.
export const gateApplies = (gate: Gate, userId: string, testers: ReadonlySet<string>): boolean =>
  gate === 'on' || (gate === 'testers' && testers.has(userId))
