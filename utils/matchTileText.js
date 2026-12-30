// The words on Home's Canlı Skor tile. Pure: takes what utils/liveScoreTile.js returned, reads nothing.
// Extension-explicit so scripts/check-tile-labels.mjs can measure the real strings in plain Node.
import { t, dateLocale } from '../constants/i18n.js'
import { eateryCyprusNow } from '../constants/eatery.js'

const DAY_MS = 864e5
const fill = (key, lang, vars) => Object.entries(vars).reduce((s, [k, v]) => s.replace(`{${k}}`, String(v)), t(key, lang))

export const teamName = (match, side, lang) =>
  (lang === 'English' ? match?.[`${side}_team_en`] : null) || match?.[`${side}_team_tr`] || match?.[`${side}_team_en`] || ''

// `day` is a TRNC calendar day, so it is formatted at UTC noon: the phone's own zone cannot shift it.
function dayText(day, lang, options) {
  const [y, m, d] = day.split('-').map(Number)
  try { return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString(dateLocale(lang), { ...options, timeZone: 'UTC' }) }
  catch { return `${d}.${m}.` }
}
export const shortDate = (day, lang) => dayText(day, lang, { day: 'numeric', month: 'short' })

export function countdownText(ms, lang) {
  const min = Math.max(1, Math.ceil(ms / 60000))
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60
  if (d >= 7) return fill('htDays', lang, { d })   // hours say nothing a week out, and do not fit in Persian
  if (d) return h ? fill('htDaysHours', lang, { d, h }) : fill('htDays', lang, { d })
  return h ? fill('htHoursMins', lang, { h, m }) : fill('htMins', lang, { m })
}

export function matchStatus(tile, lang, now = new Date()) {
  switch (tile.state) {
    case 'countdown': return countdownText(tile.kickoffAt - now.getTime(), lang)
    case 'started':   return t('htStarted', lang)
    case 'waiting':   return shortDate(tile.day, lang)
    case 'live':      return fill('htLive', lang, { m: tile.minute ?? '' })
    case 'final':     return tile.showDate ? shortDate(tile.day, lang) : t('htFinal', lang)
    case 'day': {
      const ahead = Math.round((Date.parse(tile.day) - Date.parse(eateryCyprusNow(now).date)) / DAY_MS)
      if (ahead <= 0) return t('dateToday', lang)
      if (ahead === 1) return t('stripTomorrow', lang)
      return ahead < 7 ? dayText(tile.day, lang, { weekday: 'long' }) : shortDate(tile.day, lang)
    }
    default: return ''
  }
}
