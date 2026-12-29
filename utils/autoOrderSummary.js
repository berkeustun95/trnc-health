// Pure maths for the admin "Order summary" tab (20261333 + wa-cost). A figure the server did not send stays unknown (null),
// never 0.
import { dateLocale } from '../constants/i18n'
import { formatFamagusta } from './dataJobs'

export const COUNT_FIELDS = ['total', 'delivered', 'confirmed', 'fell_back', 'in_progress', 'test_total', 'test_delivered']

const emptyCounts = () => Object.fromEntries(COUNT_FIELDS.map(f => [f, 0]))
const addRow = (into, row) => { for (const f of COUNT_FIELDS) into[f] += Number(row?.[f]) || 0 }
const round6 = n => Math.round(n * 1e6) / 1e6

export const isCurrentMonth = (month, today) => !!month && !!today && month.slice(0, 7) === today.slice(0, 7)

// The current month is always offered, even before its first order.
export function monthOptions(months, today) {
  const current = today ? [`${today.slice(0, 7)}-01`] : []
  return [...new Set([...current, ...(months || [])])].sort().reverse()
}

// One entry per restaurant for the month. `today` is null unless the month is the current one.
export function partnerTotals(days, month, today) {
  const current = isCurrentMonth(month, today)
  const by = new Map()
  for (const row of days || []) {
    let p = by.get(row.partner_id)
    // days come newest first, so the first name seen is the latest one
    if (!p) by.set(row.partner_id, p = { partnerId: row.partner_id, name: row.partner_name, month: emptyCounts(), today: current ? emptyCounts() : null })
    addRow(p.month, row)
    if (current && row.day === today) addRow(p.today, row)
  }
  return [...by.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)))
}

// Month estimate in USD. A day that sent something but has no estimate makes the sum unknown.
export function estimateUsd(days) {
  let sum = 0
  for (const row of days || []) {
    if (typeof row.est_usd === 'number') sum += row.est_usd
    else if ((Number(row.delivered) || 0) + (Number(row.test_delivered) || 0) > 0) return null
  }
  return round6(sum)
}

// The wa-cost answer -> the two figures shown. null = not an answer we can read.
export function metaCost(body) {
  if (!body || !Array.isArray(body.days)) return null
  let trUtility = 0
  for (const d of body.days) {
    if (typeof d?.tr_utility_cost !== 'number') { trUtility = null; break }
    trUtility += d.tr_utility_cost
  }
  return {
    currency: typeof body.currency === 'string' && body.currency ? body.currency : null,
    total: typeof body.total_cost === 'number' ? body.total_cost : null,
    trUtility: trUtility === null ? null : round6(trUtility),
    fetchedAt: body.fetched_at ?? null,
  }
}

// At least two decimals, up to six: a single message costs $0.0009.
export function formatAmount(n) {
  const [int, frac] = round6(n).toFixed(6).split('.')
  return `${int}.${frac.replace(/0+$/, '').padEnd(2, '0')}`
}

// "$" only for USD. `key` is set when the figure needs a translated wrapper with {amount}.
export function moneyView(amount, currency) {
  if (typeof amount !== 'number') return { key: 'adminAutoSummaryUnknown', amount: '' }
  const text = formatAmount(amount)
  if (currency === 'USD') return { key: null, amount: `$${text}` }
  if (!currency) return { key: 'adminAutoSummaryCurrencyUnknown', amount: text }
  return { key: null, amount: `${text} ${currency}` }
}

const OUTCOME_KEY = {
  confirmed: 'adminAutoSummaryConfirmed', delivered: 'adminAutoSummaryDelivered',
  fell_back: 'adminAutoSummaryFellBack', in_progress: 'adminAutoSummaryInProgress',
}
export const outcomeKey = outcome => OUTCOME_KEY[outcome] ?? 'adminAutoSummaryUnknown'

// { total, rows } from admin_eatery_auto_order_people; null = not that shape. The server caps rows, total counts them all.
export function peopleView(data) {
  if (!Array.isArray(data?.rows) || typeof data.total !== 'number') return null
  return { total: data.total, rows: data.rows, cut: data.total > data.rows.length }
}

// display_name is nullable on a live account too, so only "no name AND no e-mail" means the account is gone.
export function customerNameView(person) {
  if (person?.display_name) return { key: null, name: person.display_name }
  return { key: person?.email_masked ? 'adminAutoSummaryNoName' : 'adminAutoSummaryDeleted', name: '' }
}

export const orderTime = (iso, lang) => formatFamagusta(iso, dateLocale(lang)) || ''

// Calendar dates ('YYYY-MM-DD'), not instants: formatted in UTC so no device zone can move them.
function calendar(date, lang, options) {
  const ms = Date.parse(`${date}T12:00:00Z`)
  if (Number.isNaN(ms)) return String(date ?? '')
  try {
    return new Intl.DateTimeFormat(dateLocale(lang), { timeZone: 'UTC', ...options }).format(new Date(ms))
  } catch {
    return String(date)
  }
}
export const monthLabel = (month, lang) => calendar(month, lang, { month: 'short', year: 'numeric' })
export const dayLabel = (day, lang) => calendar(day, lang, { day: 'numeric', month: 'short' })
export const dateLabel = (day, lang) => calendar(day, lang, { day: 'numeric', month: 'short', year: 'numeric' })
