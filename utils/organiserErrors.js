// What an organiser RPC error means for the person, never its raw message. 'closed' = the server switch is off (EVENTS_CLOSED),
// 'adult' = under 18 (ADULT_ONLY), 'banned', 'net' = no connection, 'other' = anything else (incl. AUTH_REQUIRED, which the screens
// never reach as a guest).
export function organiserErrorKind(error) {
  const m = String(error?.message ?? '')
  if (m.includes('EVENTS_CLOSED')) return 'closed'
  if (m.includes('ADULT_ONLY')) return 'adult'
  if (m.includes('BANNED')) return 'banned'
  if (/network|fetch|timeout|timed out|offline|connection/i.test(m)) return 'net'
  return 'other'
}
