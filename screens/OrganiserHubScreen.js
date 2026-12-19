import { useState, useEffect, useCallback } from 'react'
import { View, Text, ScrollView, TouchableOpacity, RefreshControl, StyleSheet } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Ionicons } from '@expo/vector-icons'
import { supabase } from '../lib/supabase'
import { ScreenHeader, PageCanvas, Button, BottomSheet, ConfirmDialog, CardSkeleton, ErrorState, RemoteImage } from '../components/ui'
import { colors, type, radii, font, elevation, press, TAP } from '../constants/theme'
import { t } from '../constants/i18n'
import { CATEGORY_LABEL_KEY } from '../constants/exploreCategories'
import { REGION_LABEL_KEY } from '../constants/regions'
import { organiserErrorKind } from '../utils/organiserErrors'
import OrganiserEventList, { AllowanceBar } from '../components/events/OrganiserEventList'
import OrganiserStatePreview from '../components/events/OrganiserStatePreview'
import { useOrgStatePreview, previewRows } from '../utils/orgStatePreview'

// ─── İşletmem (events organiser, slice 1) ───────────────────────────────────────────────────────────
// The hub of a place the account is linked to: the place card (Keşfet photo, name, category · region), the place's events (the same three
// lists as Etkinliklerim, filtered to this place), the monthly allowance and the add button, which opens the add form (slice 2, through App;
// a draft row opens it too). "Bağlantıyı kaldır" sits in the ••• menu behind a confirm.
// `place` is the my_places() entry the Profil card was built from ({ place_id, name }); the numbers are read again here.

const PLACE_COLS = 'id, name, category, region, cover_image_url, photos'

function categoryLine(row, lang) {
  if (!row) return ''
  const cat = CATEGORY_LABEL_KEY[row.category] ? t(CATEGORY_LABEL_KEY[row.category], lang) : row.category === 'venue' ? t('evOrgCatVenue', lang) : ''
  const reg = REGION_LABEL_KEY[row.region] ? t(REGION_LABEL_KEY[row.region], lang) : ''
  return [cat, reg].filter(Boolean).join(' · ')
}

function Chip({ icon, text, tone }) {
  return (
    <View style={[s.chip, tone === 'on' ? s.chipOn : s.chipOff]}>
      {!!icon && <Ionicons name={icon} size={13} color={colors.primaryDark} />}
      <Text style={[s.chipText, tone === 'on' ? s.chipTextOn : s.chipTextOff]} numberOfLines={1}>{text}</Text>
    </View>
  )
}

function PlaceCard({ name, row, lang, onSeePage, pageError }) {
  const photo = row?.cover_image_url || (Array.isArray(row?.photos) && row.photos.length ? row.photos[0] : null)
  const line = categoryLine(row, lang)
  return (
    <View style={s.placeCard}>
      <View style={s.photo}>
        {photo
          ? <RemoteImage source={{ uri: photo }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors />
          : <Ionicons name="storefront-outline" size={36} color={colors.textSecondary} />}
      </View>
      <View style={s.placeBody}>
        <View style={{ gap: 2 }}>
          <Text style={s.placeName} numberOfLines={2}>{name}</Text>
          {!!line && <Text style={s.placeMeta} numberOfLines={1}>{line}</Text>}
        </View>
        <View style={s.chips}>
          <Chip icon="checkmark" text={t('evOrgLinkedBadge', lang)} tone="on" />
          <Chip text={t('evOrgOnExplore', lang)} tone="off" />
        </View>
        <Text style={s.placeNote}>{t('evOrgPrefill', lang)}</Text>
        <TouchableOpacity onPress={onSeePage} style={s.seePage} activeOpacity={press.small} accessibilityRole="link">
          <Text style={s.seePageText}>{t('evOrgSeeExplore', lang)}</Text>
        </TouchableOpacity>
        {!!pageError && <Text style={s.err} accessibilityRole="alert">{t('evOrgPageErr', lang)}</Text>}
      </View>
    </View>
  )
}

export default function OrganiserHubScreen({ session, lang, place, onBack, onUnlinked, onOpenPlacePage, onAddEvent, onOpenDraft }) {
  const insets = useSafeAreaInsets()
  const placeId = place?.place_id
  const [info, setInfo] = useState(null)        // my_places() entry: { name, left, limit }
  const [gone, setGone] = useState(false)       // no longer linked
  const [row, setRow] = useState(null)          // the places row (photo, category, region); null = placeholder
  const [rows, setRows] = useState(null)
  const [failed, setFailed] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [now, setNow] = useState(() => new Date())
  const [sheet, setSheet] = useState(null)      // 'menu' | null
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [unlinkErr, setUnlinkErr] = useState(null)
  const [pageError, setPageError] = useState(false)
  const pv = useOrgStatePreview()
  const [pvRow, setPvRow] = useState(null)
  const closePv = useCallback(() => setPvRow(null), [])

  const load = useCallback(async () => {
    try {
      const [mine, pl, subs] = await Promise.all([
        supabase.rpc('my_places'),
        supabase.from('places').select(PLACE_COLS).eq('id', placeId).maybeSingle(),
        supabase.rpc('my_event_submissions'),
      ])
      if (mine.error) throw mine.error
      if (subs.error) throw subs.error
      const entry = Array.isArray(mine.data) ? mine.data.find(p => p?.place_id === placeId) : null
      setGone(!entry)
      setInfo(entry ?? null)
      // Best effort: no photo / category just draws the placeholder card.
      setRow(pl.error ? null : pl.data ?? null)
      setRows(Array.isArray(subs.data) ? subs.data.filter(r => r?.owner_place_id === placeId) : [])
      setNow(new Date())
      setFailed(false)
    } catch { setFailed(true) }
  }, [placeId])
  useEffect(() => { load() }, [load])

  async function refresh() { setRefreshing(true); await load(); setRefreshing(false) }

  async function seePage() {
    setPageError(false)
    const ok = await onOpenPlacePage?.(placeId)
    if (ok === false) setPageError(true)
  }

  async function unlink() {
    setBusy(true); setUnlinkErr(null)
    try {
      const { error } = await supabase.rpc('unlink_my_place', { p_place_id: placeId })
      if (error) throw error
      setBusy(false); setConfirm(false)
      onUnlinked?.()
    } catch (e) {
      setBusy(false)
      const kind = organiserErrorKind(e)
      setUnlinkErr(kind === 'closed' ? 'evOrgErrClosed' : kind === 'adult' ? 'evOrgAdultOnly' : kind === 'net' ? 'evOrgConnErr' : 'evOrgUnlinkErr')
    }
  }

  const name = info?.name || place?.name || ''
  const shortName = Array.from(name).length > 24 ? `${Array.from(name).slice(0, 24).join('').trimEnd()}…` : name
  const addLabel = t('evOrgAddFor', lang).replace('{place}', () => shortName)
  const ready = !!rows && !gone
  const shownRows = rows && (pv && pv !== 'zero' && pv !== 'brake') ? [...previewRows(pv, now), ...rows] : rows
  const left = pv === 'zero' ? 0 : info?.left
  const limit = pv === 'zero' ? 8 : info?.limit ?? null

  return (
    <PageCanvas>
      <SafeAreaView style={s.safe} edges={['top']}>
        <View style={s.headerWrap}>
          <ScreenHeader title={t('evOrgHubRow', lang)} onBack={onBack} lang={lang}
            actions={ready ? [{ icon: 'ellipsis-horizontal', onPress: () => setSheet('menu'), accessibilityLabel: t('evOrgMoreOptions', lang) }] : []} />
        </View>
        {failed && !rows ? (
          <ErrorState lang={lang} onRetry={() => { setFailed(false); load() }} style={{ marginTop: 40 }} />
        ) : !rows ? (
          <View style={s.content}>{[0, 1, 2].map(i => <CardSkeleton key={i} height={96} style={{ marginBottom: 12 }} />)}</View>
        ) : gone ? (
          <View style={s.content}>
            <Text style={s.goneText}>{t('evOrgNotLinked', lang)}</Text>
            <Button title={t('back', lang)} variant="secondary" onPress={onBack} fullWidth style={{ marginTop: 16 }} />
          </View>
        ) : (
          <ScrollView
            style={s.scroll}
            contentContainerStyle={[s.content, { paddingBottom: 20 }]}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} />}
            showsVerticalScrollIndicator={false}
          >
            <PlaceCard name={name} row={row} lang={lang} onSeePage={seePage} pageError={pageError} />
            {failed && <ErrorState lang={lang} compact onRetry={() => { setFailed(false); load() }} style={{ marginBottom: 12 }} />}
            <Text style={s.section} accessibilityRole="header">{t('evOrgEvents', lang)}</Text>
            <OrganiserEventList rows={shownRows} now={now} lang={lang} uid={session?.user?.id} hasLimit={(info?.limit ?? null) != null} onChanged={load} onPreview={setPvRow}
              onOpenDraft={onOpenDraft ? raw => onOpenDraft(raw, { place_id: placeId, name }) : undefined} />
          </ScrollView>
        )}
        {ready && (
          <AllowanceBar left={left} limit={limit} lang={lang} bottomInset={insets.bottom}>
            <Button title={addLabel} icon="add" size="lg" onPress={() => onAddEvent?.({ place_id: placeId, name })} fullWidth wrap />
          </AllowanceBar>
        )}
      </SafeAreaView>

      <OrganiserStatePreview row={pvRow} lang={lang} onClose={closePv} />
      <BottomSheet visible={sheet === 'menu'} onClose={() => setSheet(null)} title={t('evOrgMoreOptions', lang)} lang={lang}>
        <TouchableOpacity style={s.menuRow} activeOpacity={press.small} accessibilityRole="button"
          onPress={() => { setSheet(null); setUnlinkErr(null); setConfirm(true) }}>
          <Ionicons name="unlink-outline" size={20} color={colors.dangerInk} />
          <Text style={s.menuText}>{t('evOrgUnlink', lang)}</Text>
        </TouchableOpacity>
      </BottomSheet>

      <ConfirmDialog visible={confirm === true} lang={lang} loading={busy} destructive
        title={t('evOrgUnlinkTitle', lang).replace('{place}', name)} message={t('evOrgUnlinkBody', lang)}
        error={unlinkErr ? t(unlinkErr, lang) : undefined} confirmLabel={t('evOrgUnlink', lang)}
        onConfirm={unlink} onCancel={() => { if (!busy) setConfirm(false) }} />
    </PageCanvas>
  )
}

const s = StyleSheet.create({
  safe:        { flex: 1 },
  headerWrap:  { flexShrink: 0 },
  scroll:      { flex: 1 },
  content:     { paddingHorizontal: 16, paddingTop: 4 },

  placeCard:   { backgroundColor: colors.card, borderRadius: radii.widget, overflow: 'hidden', marginBottom: 16, ...elevation.card },
  photo:       { height: 132, backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  placeBody:   { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12, gap: 10 },
  placeName:   { ...type.sectionHeading, color: colors.textPrimary },
  placeMeta:   { ...type.small, color: colors.textSecondary },
  chips:       { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip:        { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28, paddingHorizontal: 10, borderRadius: 14, maxWidth: '100%' },
  chipOn:      { backgroundColor: colors.primaryLight },
  chipOff:     { backgroundColor: colors.canvas },
  chipText:    { ...type.meta, fontFamily: font.semibold, flexShrink: 1 },
  chipTextOn:  { color: colors.primaryDark },
  chipTextOff: { color: colors.tileInk },
  placeNote:   { ...type.small, color: colors.tileInk },
  seePage:     { minHeight: TAP, justifyContent: 'center', alignSelf: 'flex-start' },
  seePageText: { ...type.small, fontFamily: font.semibold, color: colors.primaryDark },
  err:         { ...type.small, color: colors.dangerInk },

  section:     { ...type.rowTitle, color: colors.textPrimary, marginLeft: 4, marginBottom: 10 },
  goneText:    { ...type.body, color: colors.textSecondaryOnPage, textAlign: 'center', marginTop: 32 },

  menuRow:     { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: TAP + 8 },
  menuText:    { ...type.rowTitle, color: colors.dangerInk },
})
