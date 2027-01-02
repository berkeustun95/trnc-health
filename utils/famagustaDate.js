// Today's calendar date (YYYY-MM-DD) in North Cyprus, whatever the device's own time zone is.
let fmt = null
export function famagustaDate(now = new Date()) {
  try {
    fmt = fmt || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Famagusta', year: 'numeric', month: '2-digit', day: '2-digit' })
    const p = Object.fromEntries(fmt.formatToParts(now).map(x => [x.type, x.value]))
    const d = `${p.year}-${p.month}-${p.day}`
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d
  } catch { /* falls through to the fixed offset */ }
  return new Date(now.getTime() + 3 * 3600 * 1000).toISOString().slice(0, 10)
}
