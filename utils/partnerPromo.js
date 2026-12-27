// Partner promo rules, pure (no React Native imports) so __tests__/partnerPromo.test.js runs them as is.
// The server decides who is eligible (20261337); nothing here re-derives age or guest status.

export const WHEEL_KEY = 'crunchy-wheel'

// The Home card shows Monday to Wednesday by the calendar in North Cyprus, whatever the phone's own zone is.
const HOME_DAYS = ['Mon', 'Tue', 'Wed']
let dayFmt = null
export function isWheelHomeDay(date = new Date()) {
  try {
    dayFmt = dayFmt || new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Famagusta', weekday: 'short' })
    const day = dayFmt.formatToParts(date).find(p => p.type === 'weekday')?.value
    if (day) return HOME_DAYS.includes(day)
  } catch { /* an engine without the time zone: fixed UTC+3 below */ }
  return [1, 2, 3].includes(new Date(date.getTime() + 3 * 3600 * 1000).getUTCDay())
}

export const wheelVisible = promo => promo?.active === true && promo?.eligible === true && typeof promo.url === 'string' && promo.url.startsWith('https://')

export const shouldAskOptIn = offers => offers?.eligible === true && offers.asked !== true && offers.opted_in !== true
