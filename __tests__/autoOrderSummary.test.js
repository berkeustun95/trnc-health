import {
  customerNameView, estimateUsd, formatAmount, isCurrentMonth, metaCost, moneyView, monthOptions, orderTime, outcomeKey, partnerTotals, peopleView,
} from '../utils/autoOrderSummary'
import { hasOwnTranslation } from '../constants/i18n'

const row = (day, partner_id, extra = {}) => ({
  day, partner_id, partner_name: `Diner ${partner_id}`, total: 0, delivered: 0, confirmed: 0, fell_back: 0, in_progress: 0,
  test_total: 0, test_delivered: 0, est_usd: 0, ...extra,
})
const TODAY = '2026-12-27'
const DAYS = [
  row(TODAY, 'b', { total: 3, delivered: 1, confirmed: 1, fell_back: 1, in_progress: 1, est_usd: 0.0009 }),
  row(TODAY, 'a', { test_total: 2, test_delivered: 2, est_usd: 0.0018 }),
  row('2026-12-26', 'b', { total: 4, delivered: 4, confirmed: 2, est_usd: 0.0036 }),
]

describe('month and today totals', () => {
  test('sums each restaurant over the month and keeps today apart, sorted by name', () => {
    const [a, b] = partnerTotals(DAYS, '2026-12-01', TODAY)
    expect(a.name).toBe('Diner a')
    expect(b.month).toEqual({ total: 7, delivered: 5, confirmed: 3, fell_back: 1, in_progress: 1, test_total: 0, test_delivered: 0 })
    expect(b.today).toEqual({ total: 3, delivered: 1, confirmed: 1, fell_back: 1, in_progress: 1, test_total: 0, test_delivered: 0 })
  })
  test('test orders are counted apart from real ones', () => {
    const [a] = partnerTotals(DAYS, '2026-12-01', TODAY)
    expect(a.month.total).toBe(0)
    expect(a.month.test_total).toBe(2)
    expect(a.today.test_delivered).toBe(2)
  })
  test('a restaurant with no order today shows zeros for today', () => {
    const [b] = partnerTotals([DAYS[2]], '2026-12-01', TODAY)
    expect(b.today.total).toBe(0)
    expect(b.month.total).toBe(4)
  })
  test('a past month has no today row', () => {
    expect(partnerTotals([row('2026-11-27', 'a')], '2026-11-01', TODAY)[0].today).toBeNull()
    expect(isCurrentMonth('2026-12-01', TODAY)).toBe(true)
    expect(isCurrentMonth('2025-12-01', TODAY)).toBe(false)
  })
  test('the current month is always offered, newest first, once', () => {
    expect(monthOptions(['2026-11-01', '2026-10-01'], TODAY)).toEqual(['2026-12-01', '2026-11-01', '2026-10-01'])
    expect(monthOptions(['2026-12-01'], TODAY)).toEqual(['2026-12-01'])
    expect(monthOptions([], TODAY)).toEqual(['2026-12-01'])
  })
})

describe('cost', () => {
  test('sums the estimate without float noise', () => {
    expect(estimateUsd(DAYS)).toBe(0.0063)
    expect(estimateUsd([])).toBe(0)
  })
  test('a day that sent something without an estimate makes the sum unknown; an idle day does not', () => {
    expect(estimateUsd([DAYS[0], row(TODAY, 'a', { delivered: 1, est_usd: null })])).toBeNull()
    expect(estimateUsd([DAYS[0], row(TODAY, 'a', { test_delivered: 1, est_usd: null })])).toBeNull()
    expect(estimateUsd([DAYS[0], row(TODAY, 'a', { total: 1, est_usd: null })])).toBe(0.0009)
  })
  test('Meta figures: Turkish utility summed, unknown stays unknown', () => {
    const body = { currency: 'USD', total_cost: 0.02, fetched_at: 'x', days: [{ tr_utility_cost: 0.0009 }, { tr_utility_cost: 0.0018 }] }
    expect(metaCost(body)).toEqual({ currency: 'USD', total: 0.02, trUtility: 0.0027, fetchedAt: 'x' })
    expect(metaCost({ currency: null, total_cost: null, days: [{ tr_utility_cost: null }] })).toEqual({ currency: null, total: null, trUtility: null, fetchedAt: null })
    expect(metaCost({ days: [] }).trUtility).toBe(0)
    expect(metaCost({ error: 'meta_unavailable' })).toBeNull()
    expect(metaCost(null)).toBeNull()
  })
  test('only USD is labelled with a dollar sign', () => {
    expect(moneyView(0.0009, 'USD')).toEqual({ key: null, amount: '$0.0009' })
    expect(moneyView(1.5, 'TRY')).toEqual({ key: null, amount: '1.50 TRY' })
    expect(moneyView(1.5, null)).toEqual({ key: 'adminAutoSummaryCurrencyUnknown', amount: '1.50' })
    expect(moneyView(null, 'USD')).toEqual({ key: 'adminAutoSummaryUnknown', amount: '' })
    expect(formatAmount(0)).toBe('0.00')
    expect(formatAmount(12)).toBe('12.00')
  })
})

describe('people rows', () => {
  test('the server answer is { total, rows }, and a cut list is flagged', () => {
    const rows = [{ code: 'A1' }, { code: 'A2' }]
    expect(peopleView({ total: 2, rows })).toEqual({ total: 2, rows, cut: false })
    expect(peopleView({ total: 250, rows })).toEqual({ total: 250, rows, cut: true })
    expect(peopleView({ total: 0, rows: [] })).toEqual({ total: 0, rows: [], cut: false })
    for (const bad of [null, undefined, 'x', 3, [], rows, {}, { rows }, { total: 2 }, { total: '2', rows }, { total: 2, rows: {} }]) {
      expect(peopleView(bad)).toBeNull()
    }
  })
  test('each outcome has its own label key, in every language', () => {
    const keys = ['confirmed', 'delivered', 'fell_back', 'in_progress'].map(outcomeKey)
    expect(keys).toEqual(['adminAutoSummaryConfirmed', 'adminAutoSummaryDelivered', 'adminAutoSummaryFellBack', 'adminAutoSummaryInProgress'])
    for (const lang of ['English', 'Turkish', 'Arabic', 'Russian', 'Greek', 'French', 'Spanish', 'German', 'Persian']) {
      for (const k of [...keys, 'adminAutoSummaryTab', 'adminAutoSummaryDeleted', 'adminAutoSummaryRate', 'adminAutoSummaryMetaTotal', 'adminAutoSummaryPeopleCapped', 'adminAutoSummaryTestOrdersIn', 'adminAutoSummaryLegendName', 'adminAutoSummaryLoading']) expect(hasOwnTranslation(k, lang)).toBe(true)
    }
    expect(outcomeKey('something_new')).toBe('adminAutoSummaryUnknown')
  })
  test('a live account with no name is not called deleted', () => {
    expect(customerNameView({ display_name: 'Test', email_masked: 't***@e***.com' })).toEqual({ key: null, name: 'Test' })
    expect(customerNameView({ display_name: null, email_masked: 't***@e***.com' })).toEqual({ key: 'adminAutoSummaryNoName', name: '' })
    expect(customerNameView({ display_name: null, email_masked: null })).toEqual({ key: 'adminAutoSummaryDeleted', name: '' })
  })
  test('times are Famagusta time', () => {
    const text = orderTime('2026-12-27T22:30:00Z', 'English')
    expect(/28 Dec/.test(text)).toBe(true)
    expect(/00:30/.test(text)).toBe(true)
    expect(orderTime(null, 'English')).toBe('')
  })
})
