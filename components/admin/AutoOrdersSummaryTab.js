import { useState, useEffect, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl, StyleSheet } from 'react-native'
import { supabase } from '../../lib/supabase'
import { colors, shadow, TAP } from '../../constants/theme'
import { t } from '../../constants/i18n'
import {
  customerNameView, dateLabel, dayLabel, estimateUsd, isCurrentMonth, metaCost, moneyView, monthLabel, monthOptions,
  orderTime, outcomeKey, partnerTotals, peopleView,
} from '../../utils/autoOrderSummary'
import { EmptyState, ErrorState } from '../ui'

// Admin "Order summary" (20261333): automatic WhatsApp orders per restaurant and day, what the messages cost, and who
// ordered in the last 30 days. Read only. The e-mail arrives already masked and is shown exactly as sent.

async function loadSummary(month) {
  const { data, error } = await supabase.rpc('admin_eatery_auto_order_summary', month ? { p_month: month } : {})
  if (error || !Array.isArray(data?.days)) throw error || new Error('admin_eatery_auto_order_summary returned no days')
  return data
}

async function loadPeople() {
  const { data, error } = await supabase.rpc('admin_eatery_auto_order_people')
  const view = peopleView(data)
  if (error || !view) throw error || new Error('admin_eatery_auto_order_people returned no list')
  return view
}

// Never throws: without Meta's figure the rest of the screen still stands.
async function loadCost(month) {
  try {
    const { data, error } = await supabase.functions.invoke('wa-cost', { body: { month: month.slice(0, 7) } })
    return (!error && metaCost(data)) || { failed: true }
  } catch {
    return { failed: true }
  }
}

const fill = (key, lang, values) => Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, () => String(v ?? '')), t(key, lang))

const money = (amount, currency, lang) => {
  const view = moneyView(amount, currency)
  return view.key ? fill(view.key, lang, { amount: view.amount }) : view.amount
}

const STATS = [
  { field: 'total', key: 'adminAutoSummarySent' },
  { field: 'delivered', key: 'adminAutoSummaryDelivered' },
  { field: 'confirmed', key: 'adminAutoSummaryConfirmed' },
  { field: 'fell_back', key: 'adminAutoSummaryFellBack' },
]
const IN_PROGRESS = { field: 'in_progress', key: 'adminAutoSummaryInProgress' }
const LEGEND = [
  ['adminAutoSummarySent', 'adminAutoSummaryLegendSent'],
  ['adminAutoSummaryDelivered', 'adminAutoSummaryLegendDelivered'],
  ['adminAutoSummaryConfirmed', 'adminAutoSummaryLegendConfirmed'],
  ['adminAutoSummaryFellBack', 'adminAutoSummaryLegendFellBack'],
  ['adminAutoSummaryInProgress', 'adminAutoSummaryLegendInProgress'],
]

function MonthPicker({ months, selected, lang, onPick }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.months} contentContainerStyle={s.monthsContent}>
      {months.map(m => {
        const on = m === selected
        const label = monthLabel(m, lang)
        return (
          <TouchableOpacity key={m} style={[s.chip, on && s.chipOn]} onPress={() => onPick(m)} activeOpacity={0.7}
            accessibilityRole="button" accessibilityState={{ selected: on }}
            accessibilityLabel={fill('adminAutoSummaryPickMonth', lang, { month: label })}>
            <Text style={[s.chipText, on && s.chipTextOn]}>{label}</Text>
          </TouchableOpacity>
        )
      })}
    </ScrollView>
  )
}

function PartnerCard({ partner, month, lang }) {
  const current = !!partner.today
  const monthHead = current ? t('adminAutoSummaryThisMonth', lang) : monthLabel(month, lang)
  const stats = current ? [...STATS, IN_PROGRESS] : STATS
  return (
    <View style={s.card}>
      <Text style={s.name} accessibilityRole="header">{partner.name}</Text>
      <View style={[s.statRow, s.headRow]}>
        <View style={s.statLabel} />
        {current && <Text style={s.colHead} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>{t('adminAutoSummaryToday', lang)}</Text>}
        <Text style={s.colHead}>{monthHead}</Text>
      </View>
      {stats.map(({ field, key }) => {
        const monthValue = partner.month[field]
        const label = t(key, lang)
        const spoken = [label, current && `${t('adminAutoSummaryToday', lang)} ${partner.today[field]}`,
          `${monthHead} ${monthValue}`].filter(Boolean).join(', ')
        return (
          <View key={field} style={[s.statRow, s.statLine]} accessible accessibilityLabel={spoken}>
            <Text style={s.statLabel}>{label}</Text>
            {current && <Text style={s.statValue}>{partner.today[field]}</Text>}
            <Text style={s.statValue}>{monthValue}</Text>
          </View>
        )
      })}
      {current && partner.today.test_total > 0 && (
        <Text style={s.tests}>{fill('adminAutoSummaryTestOrdersIn', lang, { period: t('adminAutoSummaryToday', lang), n: partner.today.test_total })}</Text>
      )}
      {partner.month.test_total > 0 && (
        <Text style={s.tests}>{fill('adminAutoSummaryTestOrdersIn', lang, { period: monthHead, n: partner.month.test_total })}</Text>
      )}
    </View>
  )
}

function Legend({ lang }) {
  return (
    <View style={s.legend}>
      <Text style={s.legendTitle} accessibilityRole="header">{t('adminAutoSummaryLegendTitle', lang)}</Text>
      {LEGEND.map(([name, text]) => (
        <Text key={name} style={s.legendText}><Text style={s.legendName}>{fill('adminAutoSummaryLegendName', lang, { name: t(name, lang) })}</Text>{t(text, lang)}</Text>
      ))}
    </View>
  )
}

function CostCard({ days, month, current, rate, cost, lang }) {
  const meta = cost && !cost.failed ? cost : null
  const title = t('adminAutoSummaryCostTitle', lang)
  return (
    <View style={s.card}>
      <Text style={s.name} accessibilityRole="header">{current ? title : `${title} · ${monthLabel(month, lang)}`}</Text>
      <View style={s.costRow}>
        <View style={s.costBox}>
          <Text style={s.costLabel}>{t('adminAutoSummaryEstimated', lang)}</Text>
          <Text style={s.costValue}>{money(estimateUsd(days), 'USD', lang)}</Text>
        </View>
        {!!meta && (
          <View style={s.costBox}>
            <Text style={s.costLabel}>{t('adminAutoSummaryMetaTrUtility', lang)}</Text>
            <Text style={s.costValue}>{money(meta.trUtility, meta.currency, lang)}</Text>
          </View>
        )}
      </View>
      {cost === null && <Text style={s.sub}>{t('adminAutoSummaryMetaLoading', lang)}</Text>}
      {!!cost?.failed && <Text style={s.sub}>{t('adminAutoSummaryMetaUnavailable', lang)}</Text>}
      {!!meta && (
        <>
          <Text style={s.body}>{fill('adminAutoSummaryMetaTotal', lang, { month: monthLabel(month, lang), amount: money(meta.total, meta.currency, lang) })}</Text>
          {!!meta.fetchedAt && <Text style={s.sub}>{fill('adminAutoSummaryMetaRead', lang, { time: orderTime(meta.fetchedAt, lang) })}</Text>}
        </>
      )}
      <Text style={s.sub}>
        {rate
          ? fill('adminAutoSummaryRate', lang, { rate: rate.usd_per_message, country: rate.country_code, from: dateLabel(rate.effective_from, lang), checked: dateLabel(rate.checked_on, lang) })
          : t('adminAutoSummaryNoRate', lang)}
      </Text>
      <Text style={s.sub}>{t('adminAutoSummaryNote', lang)}</Text>
    </View>
  )
}

function DayRow({ row, lang }) {
  const stats = row.in_progress > 0 ? [...STATS, IN_PROGRESS] : STATS
  return (
    <View style={s.line} accessible>
      <View style={s.lineHead}>
        <Text style={s.lineTitle}>{`${dayLabel(row.day, lang)} · ${row.partner_name}`}</Text>
        <Text style={s.lineSide}>{fill('adminAutoSummaryEstCost', lang, { amount: money(row.est_usd, 'USD', lang) })}</Text>
      </View>
      <Text style={s.sub}>{stats.map(x => `${t(x.key, lang)}\u00a0${row[x.field]}`).join(' · ')}</Text>
      {row.test_total > 0 && <Text style={s.tests}>{fill('adminAutoSummaryTestOrders', lang, { n: row.test_total })}</Text>}
    </View>
  )
}

function PersonRow({ person, lang }) {
  const who = customerNameView(person)
  return (
    <View style={s.line} accessible>
      <View style={s.lineHead}>
        <Text style={s.lineTitle}>{who.key ? t(who.key, lang) : who.name}</Text>
        {person.is_test === true && <Text style={s.testTag}>{t('adminAutoSummaryTestTag', lang)}</Text>}
      </View>
      <Text style={s.sub}>{`${orderTime(person.created_at, lang)} · ${person.partner_name} · ${person.code}`}</Text>
      <Text style={s.sub}>{t(outcomeKey(person.outcome), lang)}</Text>
      {!!person.email_masked && <Text style={[s.sub, s.ltr]}>{person.email_masked}</Text>}
    </View>
  )
}

function PeopleList({ people, lang }) {
  return (
    <>
      <Text style={s.section} accessibilityRole="header">{t('adminAutoSummaryPeopleTitle', lang)}</Text>
      <Text style={s.peopleNote}>{t('adminAutoSummaryPeopleNote', lang)}</Text>
      {people.cut && <Text style={s.peopleNote}>{fill('adminAutoSummaryPeopleCapped', lang, { shown: people.rows.length, total: people.total })}</Text>}
      {people.rows.length === 0
        ? <Text style={[s.sub, s.none]}>{t('adminAutoSummaryPeopleEmpty', lang)}</Text>
        : (
          <View style={s.list}>
            {people.rows.map((p, i) => <PersonRow key={`${p.code}-${i}`} person={p} lang={lang} />)}
          </View>
        )}
    </>
  )
}

// peopleFirst: opened for a waiting order, so the list of orders comes first. The months pick the totals
// only, so they sit under it.
export default function AutoOrdersSummaryTab({ lang, peopleFirst = false }) {
  const [month, setMonth] = useState(null)      // null = the server's current month
  const [data, setData] = useState(null)        // { summary, people }
  const [cost, setCost] = useState(null)        // null = still reading
  const [loadError, setLoadError] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const latest = useRef(0)

  // Only the newest request may write: a slow earlier month must not overwrite the one now selected.
  const load = async wanted => {
    const seq = ++latest.current
    setLoadError(false); setCost(null)
    try {
      const [summary, people] = await Promise.all([loadSummary(wanted), loadPeople()])
      if (seq !== latest.current) return
      setData({ summary, people })
      loadCost(summary.month).then(c => { if (seq === latest.current) setCost(c) })
    } catch {
      if (seq !== latest.current) return
      setLoadError(true); setCost({ failed: true })
    }
  }
  useEffect(() => {
    load(null)
    return () => { latest.current++ }
  }, [])

  const pick = next => {
    if (next === (month ?? data?.summary.month)) return
    setMonth(next); load(next)
  }
  const refresh = async () => {
    setRefreshing(true)
    await load(month)
    setRefreshing(false)
  }

  const summary = data?.summary
  const selected = month ?? summary?.month
  const shown = summary && summary.month === selected ? summary : null
  const nothing = !!shown && shown.days.length === 0 && (shown.months?.length ?? 0) === 0 && data.people.total === 0

  return (
    <ScrollView contentContainerStyle={s.content} showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} />}>
      {peopleFirst && !!summary && !nothing && <PeopleList people={data.people} lang={lang} />}
      {!!summary && !nothing && <MonthPicker months={monthOptions(summary.months, summary.today)} selected={selected} lang={lang} onPick={pick} />}
      {loadError && <ErrorState lang={lang} onRetry={() => load(month)} />}
      {!shown && !loadError && <ActivityIndicator color={colors.primary} style={s.spinner} accessibilityLabel={t('adminAutoSummaryLoading', lang)} />}
      {nothing && <EmptyState icon="receipt-outline" title={t('adminAutoSummaryEmpty', lang)} />}
      {!!shown && !nothing && (
        <>
          {shown.days.length === 0
            ? <Text style={[s.sub, s.none]}>{t(isCurrentMonth(shown.month, shown.today) ? 'adminAutoSummaryNoneThisMonth' : 'adminAutoSummaryNoneMonth', lang)}</Text>
            : partnerTotals(shown.days, shown.month, shown.today).map(p => <PartnerCard key={p.partnerId} partner={p} month={shown.month} lang={lang} />)}
          <CostCard days={shown.days} month={shown.month} current={isCurrentMonth(shown.month, shown.today)} rate={shown.rate} cost={cost} lang={lang} />
          {shown.days.length > 0 && (
            <>
              <Text style={s.section} accessibilityRole="header">{t('adminAutoSummaryDaysTitle', lang)}</Text>
              <View style={s.list}>
                {shown.days.map(row => <DayRow key={`${row.day}-${row.partner_id}`} row={row} lang={lang} />)}
              </View>
            </>
          )}
          {!peopleFirst && <PeopleList people={data.people} lang={lang} />}
          <Legend lang={lang} />
        </>
      )}
    </ScrollView>
  )
}

const s = StyleSheet.create({
  content:       { paddingBottom: 40 },
  spinner:       { paddingVertical: 24 },
  none:          { marginBottom: 12 },
  months:        { marginBottom: 12 },
  monthsContent: { gap: 8 },
  chip:          { minHeight: TAP, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 999, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.border },
  chipOn:        { backgroundColor: colors.primaryLight, borderColor: colors.primaryDark },
  chipText:      { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary },
  chipTextOn:    { color: colors.primaryDark, fontFamily: 'Inter_700Bold' },
  card:          { backgroundColor: colors.cardBg, borderRadius: 16, padding: 14, marginBottom: 10, ...shadow },
  name:          { fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginBottom: 8 },
  statRow:       { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headRow:       { alignItems: 'flex-end' },
  statLine:      { paddingVertical: 6, borderTopWidth: 1, borderTopColor: colors.divider },
  statLabel:     { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  colHead:       { width: 56, textAlign: 'right', fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textSecondary, paddingBottom: 4 },
  statValue:     { width: 56, textAlign: 'right', fontSize: 15, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  tests:         { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary, marginTop: 6 },
  legend:        { backgroundColor: colors.soft, borderRadius: 12, padding: 12, marginBottom: 10, gap: 4 },
  legendTitle:   { fontSize: 12, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  legendName:    { fontFamily: 'Inter_700Bold' },
  legendText:    { fontSize: 12, lineHeight: 17, fontFamily: 'Inter_400Regular', color: colors.textSecondary },
  costRow:       { flexDirection: 'row', gap: 10, marginBottom: 6 },
  costBox:       { flex: 1, backgroundColor: colors.soft, borderRadius: 12, padding: 10, justifyContent: 'space-between', gap: 4 },
  costLabel:     { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary },
  costValue:     { fontSize: 17, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  section:       { fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textPrimary, marginTop: 10, marginBottom: 8 },
  list:          { backgroundColor: colors.cardBg, borderRadius: 16, paddingHorizontal: 14, marginBottom: 10, ...shadow },
  line:          { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.divider },
  lineHead:      { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  lineTitle:     { flex: 1, fontSize: 13, fontFamily: 'Inter_700Bold', color: colors.textPrimary },
  lineSide:      { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: colors.textSecondary },
  testTag:       { fontSize: 11, fontFamily: 'Inter_700Bold', color: colors.textSecondary, backgroundColor: colors.soft, borderRadius: 8, overflow: 'hidden', paddingHorizontal: 8, paddingVertical: 2 },
  sub:           { fontSize: 12, lineHeight: 17, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginTop: 2 },
  body:          { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_400Regular', color: colors.textPrimary, marginTop: 4 },
  peopleNote:    { fontSize: 12, lineHeight: 17, fontFamily: 'Inter_400Regular', color: colors.textSecondary, marginBottom: 8 },
  ltr:           { writingDirection: 'ltr' },
})
