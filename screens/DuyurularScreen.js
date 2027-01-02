import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { View, Text, FlatList, ScrollView, TextInput, TouchableOpacity, StyleSheet } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../lib/supabase'
import { t, tCount } from '../constants/i18n'
import { colors, category as CAT, type, radii, elevation, press } from '../constants/theme'
import {
  ScreenHeader, FilterBar, Dropdown, InfoBanner, ListCard, ErrorState, EmptyState, ListCardSkeleton, UpdatedLabel,
  ModuleScreen, OnPhotoLabel, InlineAlert,
} from '../components/ui'
import { CARD_BG } from '../components/ui/ModuleScreen'
import { useScrollMemory, forgetScroll } from '../utils/scrollMemory'
import { peekList, readList, saveList } from '../utils/listCache'
import { withTimeout } from '../utils/withTimeout'
import {
  DUY_CATEGORY, DUY_DISTRICTS, DUY_COLUMNS, DUY_PAGE, daysLeft, isClosingSoon, matchesQuery, matchesDistrict, formatDuyDate,
  visibleCategories, DUY_PHOTO_CREDIT,
  groupDuyurular,
} from '../constants/duyurular'
import DuyuruDetailScreen from './DuyuruDetailScreen'
import HeroCreditSheet from '../components/home/HeroCreditSheet'
import ShareSheet from '../components/duyurular/ShareSheet'
import { DUYURU_SHARE } from '../constants/redesign'

// ─── Duyurular: official announcements list ─────────────────────────────────
// Rows come from public.announcements; RLS returns only published, unexpired rows, so this
// screen never filters on is_published itself. Plan: vault 10-ada/2026-10-10_duyurular-plan.md.

export function deadlineMeta(item, lang) {
  if (!item.deadline_at || item.kind !== 'open') return null
  const d = daysLeft(item.deadline_at)
  if (d < 0) return null
  return {
    icon: 'time-outline',
    text: d === 0 ? t('duyLastDay', lang) : tCount('duyDaysLeft', d, lang),
    tone: d <= 3 ? 'warn' : undefined,
  }
}

function SearchField({ value, onChange, lang }) {
  return (
    <View style={s.search}>
      <Ionicons name="search-outline" size={18} color={colors.textSecondary} />
      <TextInput
        style={s.searchInput}
        value={value}
        onChangeText={onChange}
        placeholder={t('duySearch', lang)}
        placeholderTextColor={colors.textSecondary}
        returnKeyType="search"
        autoCorrect={false}
        accessibilityLabel={t('duySearch', lang)}
      />
      {!!value && (
        <TouchableOpacity onPress={() => onChange('')} hitSlop={12} accessibilityRole="button" accessibilityLabel={t('duyClearSearch', lang)}>
          <Ionicons name="close-circle" size={18} color={colors.textSecondary} />
        </TouchableOpacity>
      )}
    </View>
  )
}

function ClosingSoonCard({ item, lang, onPress }) {
  const meta = deadlineMeta(item, lang)
  return (
    <TouchableOpacity style={s.soonCard} onPress={onPress} activeOpacity={press.card} accessibilityRole="button"
      accessibilityLabel={[item.title, item.institution, meta?.text].filter(Boolean).join(', ')}>
      <View style={[s.soonPill, meta?.tone === 'warn' && s.soonPillWarn]}>
        <Ionicons name="time-outline" size={13} color={meta?.tone === 'warn' ? colors.dangerInk : CAT.city.ink} />
        <Text style={[s.soonPillText, meta?.tone === 'warn' && { color: colors.dangerInk }]} numberOfLines={1}>{meta?.text}</Text>
      </View>
      <Text style={s.soonTitle} numberOfLines={3}>{item.title}</Text>
      <Text style={s.soonInst} numberOfLines={1}>{item.institution}</Text>
    </TouchableOpacity>
  )
}

function DuyuruCard({ item, lang, onPress, onShare }) {
  const cat = DUY_CATEGORY[item.category]
  return (
    <ListCard
      title={item.title}
      subtitle={item.institution}
      leading={{ icon: cat?.icon || 'megaphone-outline', category: 'city' }}
      meta={[{ icon: 'calendar-outline', text: formatDuyDate(item.published_at, lang) }, deadlineMeta(item, lang)]}
      badge={item.kind === 'result' ? t('duyResultBadge', lang) : null}
      onPress={onPress}
      trailingAction={DUYURU_SHARE ? { icon: 'share-outline', onPress: () => onShare(item), accessibilityLabel: t('duyShareA11y', lang) } : undefined}
      lang={lang}
    />
  )
}

function ListHeader({ lang, closingSoon, onOpen, showIntro, gone }) {
  return (
    <View style={s.header}>
      {gone && <InlineAlert message={t('duyGone', lang)} />}
      {showIntro && (
        <InfoBanner icon="megaphone-outline" category="city" title={t('duyIntroTitle', lang)} message={t('duyIntroSub', lang)} />
      )}
      {closingSoon.length > 0 && (
        <View style={s.soonWrap}>
          <OnPhotoLabel accessibilityRole="header">{t('duyClosingSoon', lang)}</OnPhotoLabel>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.soonRow}>
            {closingSoon.map(it => <ClosingSoonCard key={it.id} item={it} lang={lang} onPress={() => onOpen(it)} />)}
          </ScrollView>
        </View>
      )}
    </View>
  )
}

const SAVED_KEY = 'duyurular'
const SAVED = { maxAgeMs: 7 * 864e5 }
const LOAD_TIMEOUT_MS = 20000

// RLS hides an expired row, so a saved copy has to drop it itself.
export function savedItems(rows, now = Date.now()) {
  return groupDuyurular(rows.filter(r => new Date(r.expires_at).getTime() > now))
}

async function fetchAll(signal) {
  const rows = []
  for (let from = 0; ; from += DUY_PAGE) {
    const { data, error, count } = await supabase.from('announcements')
      .select(DUY_COLUMNS, { count: 'exact' })
      .order('published_at', { ascending: false }).order('id', { ascending: false })
      .range(from, from + DUY_PAGE - 1).abortSignal(signal)
    if (error) throw error
    rows.push(...data)
    // The server's max-rows can cap a page below DUY_PAGE; compare against the exact count.
    if (!data.length || rows.length >= (count ?? rows.length)) return rows
  }
}

export default function DuyurularScreen({ lang, onBack, backRef = null, openId = null, onOpenIdConsumed = null }) {
  const [first]                 = useState(() => { const m = peekList(SAVED_KEY, SAVED); return m && { at: m.at, items: savedItems(m.data) } })
  const [items, setItems]       = useState(first?.items ?? [])
  const [loading, setLoading]   = useState(!first?.items.length)   // nothing to show yet: placeholders
  const [refresh, setRefresh]   = useState('updating')             // 'updating' | 'updated' | 'failed', with rows on screen
  const [updatedAt, setUpdatedAt] = useState(first?.at ?? null)
  const [error, setError]       = useState(false)
  const shownRef = useRef(!!first?.items.length)                   // rows are on screen: a failed or empty read keeps them
  const freshRef = useRef(false)
  const [category, setCategory] = useState(null)
  const [district, setDistrict] = useState(null)
  const [sort, setSort]         = useState('new')
  const [query, setQuery]       = useState('')
  const [opened, setOpened]     = useState(null)
  const [creditOpen, setCreditOpen] = useState(false)
  const [shareItem, setShareItem] = useState(null)
  const [gone, setGone]         = useState(false)
  const listMem = useScrollMemory('duy:list')
  useEffect(() => () => forgetScroll('duy:'), [])

  useEffect(() => {
    if (!backRef) return
    backRef.current = () => {
      if (opened) { setOpened(null); return true }
      return false
    }
    return () => { backRef.current = null }
  })

  const load = useCallback(async () => {
    if (!shownRef.current) setLoading(true)
    setError(false); setRefresh('updating')
    try {
      const rows = await withTimeout(fetchAll, LOAD_TIMEOUT_MS)
      // An empty read is never legitimate here (see ListEmptyComponent), so it never replaces saved rows.
      if (!rows.length && shownRef.current) throw new Error('empty read')
      freshRef.current = rows.length > 0
      const at = Date.now()
      setItems(groupDuyurular(rows)); setUpdatedAt(at); setRefresh('updated')
      if (rows.length) { shownRef.current = true; saveList(SAVED_KEY, rows, { at }) }
    } catch {
      setRefresh('failed')
      if (!shownRef.current) setError(true)
    }
    setLoading(false)
  }, [])
  useEffect(() => {
    let gone = false
    load()
    if (!shownRef.current) {
      readList(SAVED_KEY, SAVED).then(m => {
        const saved = m && !gone && !freshRef.current ? savedItems(m.data) : []
        if (!saved.length) return
        shownRef.current = true
        setItems(saved); setUpdatedAt(m.at); setLoading(false); setError(false)
        setRefresh(r => (r === 'updating' ? r : 'failed'))   // the read already ended without rows
      })
    }
    return () => { gone = true }
  }, [load])

  // An ada://duyuru/<id> link: open that card (a hidden older stage opens its newest stage), or say it is gone.
  // Waits for the load: a new announcement is not in the saved copy. After a failed one a saved card still opens; a missing
  // one is not called gone, and the link is kept for the retry.
  useEffect(() => {
    if (openId == null || loading || error || refresh === 'updating') return
    const id = String(openId)
    const card = items.find(it => String(it.id) === id || (it.earlier || []).some(e => String(e.id) === id))
    if (!card && refresh === 'failed') return
    setGone(!card)
    if (card) setOpened(card)
    onOpenIdConsumed?.()
  }, [openId, loading, error, refresh, items])
  useEffect(() => () => onOpenIdConsumed?.(), [])

  const categories = useMemo(() => visibleCategories(items), [items])
  // A category that drops under the threshold while selected falls back to "Tümü".
  const activeCategory = categories.some(c => c.key === category) ? category : null

  const filtered = useMemo(() => items.filter(it =>
    (!activeCategory || it.category === activeCategory) &&
    matchesDistrict(it, district) &&
    matchesQuery(it, query)
  ), [items, activeCategory, district, query])

  const sorted = useMemo(() => {
    if (sort !== 'deadline') return filtered
    const upcoming = it => it.kind === 'open' && it.deadline_at && daysLeft(it.deadline_at) >= 0
    return [...filtered].sort((a, b) => {
      const ua = upcoming(a), ub = upcoming(b)
      if (ua && ub) return new Date(a.deadline_at) - new Date(b.deadline_at)
      if (ua !== ub) return ua ? -1 : 1
      return new Date(b.published_at) - new Date(a.published_at)
    })
  }, [filtered, sort])

  const closingSoon = useMemo(() => query ? [] : filtered.filter(it => isClosingSoon(it))
    .sort((a, b) => new Date(a.deadline_at) - new Date(b.deadline_at)), [filtered, query])

  if (opened) {
    return <DuyuruDetailScreen item={opened} lang={lang} onBack={() => setOpened(null)} />
  }

  const filtersOn = !!(activeCategory || district || query)
  return (
    <ModuleScreen topic="duyurular">
      <SafeAreaView style={s.safe} edges={['top']}>
        {/* The ℹ︎ button is the photo's credit (CC BY): it is always there because the photo always is. */}
        <ScreenHeader onBack={onBack} title={t('menuDuyurular', lang)}
          subtitle={!loading && !error ? tCount('duyCount', filtered.length, lang) : undefined} lang={lang}
          actions={[{ icon: 'information-circle-outline', onPress: () => setCreditOpen(true), accessibilityLabel: t('heroCreditTitle', lang) }]} />
        <View style={s.searchRow}>
          <SearchField value={query} onChange={v => { setGone(false); setQuery(v) }} lang={lang} />
        </View>
        <FilterBar>
          <Dropdown
            label={t('ddCategory', lang)}
            options={categories.map(c => ({ value: c.key, label: t(c.labelKey, lang), count: c.count }))}
            value={activeCategory} onChange={v => { setGone(false); setCategory(v) }} lang={lang}
          />
          <Dropdown
            label={t('ddDistrict', lang)}
            options={DUY_DISTRICTS.map(d => ({ value: d.key, label: t(d.labelKey, lang) }))}
            value={district} onChange={v => { setGone(false); setDistrict(v) }} lang={lang}
          />
          <Dropdown
            label={t('duySort', lang)}
            options={[{ value: 'new', label: t('duySortNew', lang) }, { value: 'deadline', label: t('duySortDeadline', lang) }]}
            value={sort} onChange={v => { setGone(false); setSort(v || 'new') }} allowAll={false} lang={lang}
          />
        </FilterBar>
        {!error && (loading || items.length > 0) && (
          <UpdatedLabel state={refresh} at={updatedAt} lang={lang} onRetry={load} style={s.updated} />
        )}
        {loading ? (
          <View style={s.list} accessibilityState={{ busy: true }}>
            {[0, 1, 2, 3].map(i => <ListCardSkeleton key={i} />)}
          </View>
        ) : error ? (
          <ErrorState onRetry={load} lang={lang} />
        ) : (
          <FlatList
            {...listMem}
            data={sorted}
            keyExtractor={it => String(it.id)}
            contentContainerStyle={s.list}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            ListHeaderComponent={<ListHeader lang={lang} closingSoon={closingSoon} onOpen={setOpened} showIntro={!filtersOn} gone={gone} />}
            ListEmptyComponent={filtersOn ? (
              <EmptyState icon="megaphone-outline" category="city"
                title={t('duyEmptyTitle', lang)} message={t('duyEmptySub', lang)}
                action={{ label: t('duyClearFilters', lang), onPress: () => { setGone(false); setCategory(null); setDistrict(null); setQuery('') } }} />
            ) : (
              // Unfiltered and empty is never legitimate (160 live rows at go-live; daily-health
              // floor 50), so it renders as an ERROR with a retry, not as "nothing yet" (CLAUDE.md).
              <ErrorState message={t('duyLoadFailedEmpty', lang)} onRetry={load} lang={lang} />
            )}
            renderItem={({ item }) => <DuyuruCard item={item} lang={lang} onPress={() => setOpened(item)} onShare={setShareItem} />}
          />
        )}
      </SafeAreaView>
      {DUYURU_SHARE && <ShareSheet item={shareItem} lang={lang} onClose={() => setShareItem(null)} />}
      <HeroCreditSheet visible={creditOpen} credit={DUY_PHOTO_CREDIT} lang={lang} onClose={() => setCreditOpen(false)} />
    </ModuleScreen>
  )
}

const s = StyleSheet.create({
  safe:         { flex: 1, backgroundColor: 'transparent' },
  searchRow:    { paddingHorizontal: 16, paddingTop: 4, flexShrink: 0 },
  search:       { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, borderRadius: radii.pill,
                  backgroundColor: CARD_BG, paddingHorizontal: 14, ...elevation.card },
  searchInput:  { flex: 1, ...type.body, color: colors.textPrimary, paddingVertical: 8 },
  list:         { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 40, gap: 12 },
  updated:      { marginHorizontal: 16, marginBottom: 8 },
  header:       { gap: 12, marginBottom: 4 },
  soonWrap:     { gap: 8 },
  soonRow:      { gap: 10, paddingRight: 16 },
  soonCard:     { width: 236, minHeight: 132, backgroundColor: CARD_BG, borderRadius: radii.card, padding: 14, gap: 6, ...elevation.card },
  soonPill:     { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: radii.pill,
                  backgroundColor: CAT.city.bg, paddingHorizontal: 8, paddingVertical: 3 },
  soonPillWarn: { backgroundColor: CAT.health.bg },
  soonPillText: { ...type.caption, fontFamily: 'Inter_700Bold', color: CAT.city.ink },
  soonTitle:    { ...type.rowTitle, color: colors.textPrimary },
  soonInst:     { ...type.meta, color: colors.textSecondary },
})
